import prisma from '@/lib/prisma';
import { BudgetError } from './budget';
import { costMicros } from './budgetPolicy';
import { screenshotCount, supportsScreenshots, conservativeInputTokenBound } from './llm/vision';
import { FREE_MAX_OUTPUT_TOKENS, managedOutputLimit, modelCapabilities } from './llm/modelCapabilities';
import { countBedrockInput, toConverse } from './llm/bedrock';
import { isFreeRouterId } from './llm/freeModels.js';
import { routerModel, routerCacheMode, type RouterModel } from './llm/openRouterCatalog';
import { isDeepSeekPick, PAID_DEEPSEEK_MODEL, TRIAL_MAX_OUTPUT_TOKENS, trialProvider } from './llm/trialModel';
import { nearCatalog, nearModel } from './llm/near';
import { pruneScreenshots } from './llm/screenshotHistory';

export type BudgetBody = {
	model: string; messages: Array<Record<string, unknown>>; tools?: Array<Record<string, unknown>>;
	stream?: boolean; max_tokens?: number; max_completion_tokens?: number;
	temperature?: number; tool_choice?: unknown; stream_options?: { include_usage: boolean };
	provider?: { max_price: { prompt: number; completion: number; request?: number }; require_parameters: boolean; order?: string[]; allow_fallbacks?: boolean };
	/** OpenRouter usage accounting: reports `cost` with the usage. */
	usage?: { include: boolean };
};

/** Far above any real conversation; each empty call grows about fifty times when it is converted for Bedrock. */
const MAX_TOOL_CALLS = 5000;
/**
 * Agents resend the whole history, two or more messages a step, so a long session passes 2000 well inside a 1M context.
 * MAX_CHAT_BYTES already bounds the body; this only stops floods of tiny messages.
 */
const MAX_MESSAGES = 10_000;

/** Allow embedded screenshots for Bedrock; strip unsupported billable request options. */
export function managedBody(body: BudgetBody, allowImages = false): BudgetBody {
	const textContent = (content: unknown) => content == null || typeof content === 'string' || (Array.isArray(content)
		&& content.every(part => part && typeof part === 'object' && (part.type === 'text' && typeof part.text === 'string' || allowImages && part.type === 'image_url')));
	if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || !body.messages.length
		|| body.messages.some(message => !message || !textContent(message.content))
		|| (body.tools && (!Array.isArray(body.tools) || body.tools.some(tool => tool.type !== 'function')))) {
		throw new BudgetError('unsupported_request', allowImages
			? 'Поддерживаются текст, PNG/JPEG и инструменты агента. Другие форматы и платные серверные инструменты недоступны.'
			: 'Для этого провайдера поддерживаются текст и инструменты агента. Для скриншотов выберите Claude через Bedrock.', 400);
	}
	if (body.messages.length > MAX_MESSAGES) {
		throw new BudgetError('history_too_long', 'В чате слишком много сообщений. Начните новый чат: файлы проекта сохранятся.', 400);
	}
	let toolCalls = 0;
	for (const { tool_calls: calls } of body.messages) {
		if (calls == null) { continue; }
		if (!Array.isArray(calls) || calls.some(call => !call || typeof call !== 'object') || (toolCalls += calls.length) > MAX_TOOL_CALLS) {
			throw new BudgetError('unsupported_request', 'Некорректная история вызовов инструментов. Сожмите историю или начните новый чат.', 400);
		}
	}
	// The client resends every screenshot each step; keep the newest instead of refusing the request.
	if (allowImages) { body = { ...body, messages: pruneScreenshots(body.messages) }; }
	// Free models cost nothing per token, and long reasoning must not end before the tool call.
	const model = typeof body.model === 'string' ? body.model : '';
	// DeepSeek thinks before it acts; 16K ran out before the tool call (2026-11-20).
	const near = nearModel(model);
	const outputLimit = near ? near.maxOutputTokens : isDeepSeekPick(model) ? TRIAL_MAX_OUTPUT_TOKENS : isFreeRouterId(model) ? FREE_MAX_OUTPUT_TOKENS : managedOutputLimit(model);
	// DeepSeek ignores the client's limit: Arni Lite always asks for 4096, and reasoning alone can use that up.
	const requested = near || isDeepSeekPick(model) ? outputLimit : body.max_completion_tokens ?? body.max_tokens ?? outputLimit;
	if (allowImages) { screenshotCount(body.messages); }
	if (!Number.isFinite(requested) || requested < 1) { throw new BudgetError('invalid_output_limit', 'Некорректный лимит ответа.', 400); }
	const messages = body.messages.map(message => ({ role: message.role, content: Array.isArray(message.content) ? message.content.map(part => part.type === 'image_url' ? { type: 'image_url', image_url: { url: part.image_url.url } } : { type: 'text', text: part.text }) : message.content,
		tool_call_id: message.tool_call_id, tool_calls: message.tool_calls }));
	const tools = body.tools?.map(tool => ({ type: 'function', function: tool.function }));
	return { model: body.model, messages, tools, stream: body.stream === true,
		max_tokens: Math.min(Math.floor(requested), outputLimit), temperature: body.temperature,
		tool_choice: body.tool_choice, stream_options: { include_usage: true } };
}

export async function budgetPrice(body: BudgetBody, source: string, model: string) {
	let input = 0;
	let output = 0;
	let routerWriteRate = 0;
	let routerReadRate: number | undefined;
	// Bedrock limits are kept in modelCapabilities; OpenRouter publishes its own per model.
	let contextWindow = modelCapabilities(model).contextWindow;
	if (source === 'bedrock') {
		const row = await prisma.bedrockModel.findUnique({ where: { id: model } });
		if (row?.inputPerMillion == null || row.outputPerMillion == null) {
			throw new BudgetError('pricing_unavailable', 'Для модели не задана цена API. Администратору нужно обновить каталог Bedrock.', 503);
		}
		input = row.inputPerMillion;
		output = row.outputPerMillion;
	} else if (source === 'near') {
		const row = (await nearCatalog()).find(item => item.id === model);
		if (!row) { throw new BudgetError('pricing_unavailable', 'NEAR AI сейчас недоступен. Выберите другую модель.', 503); }
		input = row.inputPerMillion;
		output = row.outputPerMillion;
		routerReadRate = row.cacheReadPerMillion;
		contextWindow = row.contextWindow;
		if (!row.vision && screenshotCount(body.messages)) { throw new BudgetError('vision_unavailable', 'Выберите модель с поддержкой изображений.', 400); }
	} else if (!isFreeRouterId(model)) {
		const row = await routerModel(model);
		contextWindow = routerContextWindow(row) ?? contextWindow;
		// GPT-6 and Claude 5.5 take no temperature, and require_parameters would then refuse every provider.
		if (!row.supported_parameters?.includes('temperature')) { body.temperature = undefined; }
		const price = row.pricing;
		if (!price || price.prompt == null || price.completion == null || Number(price.request || 0) !== 0) {
			throw new BudgetError('pricing_unavailable', 'Модель не имеет поддерживаемого тарифа за токены.', 503);
		}
		// Reserve the highest published tier and image-token rate. The provider's
		// reported USD cost remains authoritative when settling the reservation.
		input = routerPricePerMillion(Math.max(Number(price.prompt), Number(price.image || 0), ...(price.overrides || []).map(tier => Number(tier.prompt || price.prompt))));
		output = routerPricePerMillion(Math.max(Number(price.completion), ...(price.overrides || []).map(tier => Number(tier.completion || price.completion))));
		routerWriteRate = Math.max(Number(price.input_cache_write || 0), ...(price.overrides || []).map(tier => Number(tier.input_cache_write || 0))) * 1_000_000;
		if (price.input_cache_read != null) { routerReadRate = Math.max(Number(price.input_cache_read), ...(price.overrides || []).map(tier => Number(tier.input_cache_read || price.input_cache_read))) * 1_000_000; }
		if (model === PAID_DEEPSEEK_MODEL) {
			const route = trialProvider();
			input = route.max_price.prompt;
			output = route.max_price.completion;
			body.provider = { ...route, max_price: { ...route.max_price, request: 0 } };
		} else {
			body.provider = { max_price: { prompt: input, completion: output, request: 0 }, require_parameters: true };
		}
	}
	if (![input, output].every(value => Number.isFinite(value) && value >= 0)) {
		throw new BudgetError('pricing_unavailable', 'Некорректная цена API в каталоге.', 503);
	}
	// One token per UTF-8 byte plus protocol overhead: deliberately conservative reservation.
	const images = screenshotCount(body.messages);
	if (images) {
		if (source === 'bedrock' && !supportsScreenshots(model)) { throw new BudgetError('vision_unavailable', 'Выберите модель с поддержкой изображений.', 400); }
		if (source === 'openrouter') { await routerModel(model, true); }
	}
	const counted = images && model.includes('anthropic.') ? await countBedrockInput(body, model)
		// Screenshots need the count; for text a failed count only means the larger byte-based reservation.
		: source === 'bedrock' && modelCapabilities(model).countsInputTokens ? await countBedrockInput(body, model).catch(() => undefined)
		: undefined;
	const promptUpperBound = counted ?? conservativeInputTokenBound(body.messages, body.tools, source === 'bedrock' ? toConverse(body as Parameters<typeof toConverse>[0], model) : undefined);
	if (counted !== undefined && modelCapabilities(model).countsInputTokens && counted > contextWindow) {
		throw new BudgetError('context_too_large', 'Запрос превышает предел размера для выбранной модели. Сожмите историю или выберите модель с большим контекстом.', 400);
	}
	if (promptUpperBound > contextByteLimit(contextWindow)) {
		throw new BudgetError('context_too_large', 'Запрос превышает предел размера для выбранной модели. Сожмите историю или выберите модель с большим контекстом.', 400);
	}
	// The byte bound overstates tokens; no request can be billed for more input than the model accepts.
	const reservedInputTokens = Math.min(promptUpperBound, contextWindow);
	const cache = source === 'bedrock' ? modelCapabilities(model).cache
		: routerCacheMode(model) === 'explicit' ? { readMultiplier: 0.1, writeMultiplier: 1.25 } : undefined;
	const cacheReadPerMillion = routerReadRate ?? input * (cache?.readMultiplier ?? 1);
	const cacheWritePerMillion = Math.max(routerWriteRate, input * (cache?.writeMultiplier ?? 1));
	return { input, output, cacheReadPerMillion, cacheWritePerMillion,
		reservedMicros: costMicros(reservedInputTokens, body.max_tokens || 4096, Math.max(input, cacheWritePerMillion, routerWriteRate), output),
		// Charged when an answer ends without usage: the prompt was sent, the output limit was never generated.
		promptMicros: costMicros(reservedInputTokens, 0, input, output) };
}

/** Avoid sending a cap such as 0.19999999999999998 for a $0.20 endpoint. */
function routerPricePerMillion(price: number): number {
	return Number((price * 1_000_000).toPrecision(15));
}

/** The context OpenRouter publishes for a model, or undefined when the catalog has none. */
export function routerContextWindow(row: RouterModel): number | undefined {
	const value = row.top_provider?.context_length ?? row.context_length;
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Largest request accepted before it reaches the provider. The input bound is
 * counted in UTF-8 bytes, not tokens (Cyrillic is two bytes a character), so a
 * byte limit of 4x the token window only stops requests that cannot fit; the
 * provider still validates the exact token count. Never below 200 000 bytes.
 */
export function contextByteLimit(contextWindow: number): number {
	return Math.max(200_000, contextWindow * 4);
}
