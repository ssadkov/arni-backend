import { rewrapResponse } from './rewrapResponse';

/**
 * NEAR AI Cloud: open models served from attested TEE hosts, OpenAI-compatible.
 * Arni's server sends plain requests, so this is not end-to-end encryption: never call it that in the UI.
 * Off until NEAR_AI_API_KEY is set and NEAR_AI_ACCESS names accounts (comma-separated emails) or is `*`.
 * Only accounts with a budget can use it; every plan covers them from its period credit.
 */
const API = 'https://cloud-api.near.ai/v1';
const PREFIX = 'near/';

type NearModel = { id: string; upstream: string; name: string; maxOutputTokens: number };

/** Our ids carry the `near/` prefix, otherwise an id with a slash would be routed to OpenRouter. */
export const NEAR_MODELS: readonly NearModel[] = [
	{ id: 'near/deepseek-v4.1-flash-1214-uncensored', upstream: 'deepseek-ai/DeepSeek-V4.1-Flash-1214-abliterated',
		name: 'DeepSeek V4.1 Flash без цензуры', maxOutputTokens: 64_000 },
	{ id: 'near/qwen3.8-27b-uncensored', upstream: 'Qwen/Qwen3.8-27B-abliterated',
		name: 'Qwen 3.8 27B без цензуры', maxOutputTokens: 32_000 },
];

export type NearRow = NearModel & { inputPerMillion: number; outputPerMillion: number; cacheReadPerMillion: number; contextWindow: number; vision: boolean };

export function isNearId(id: unknown): id is string {
	return typeof id === 'string' && id.startsWith(PREFIX);
}

export function nearModel(id: string): NearModel | undefined {
	return NEAR_MODELS.find(model => model.id === id);
}

export function nearAllowed(email: string): boolean {
	if (!process.env.NEAR_AI_API_KEY) { return false; }
	const access = (process.env.NEAR_AI_ACCESS || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
	return access.includes('*') || access.includes(email.toLowerCase());
}

function positive(value: unknown): number | null {
	const parsed = Number(value);
	return value != null && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Offered models with NEAR's live price. A model without a usable price or context is left out, never guessed. */
export function parseNearCatalog(data: unknown): NearRow[] {
	const rows = Array.isArray(data) ? data as Array<Record<string, unknown>> : [];
	return NEAR_MODELS.flatMap(model => {
		const row = rows.find(item => item?.id === model.upstream);
		const pricing = row?.pricing as Record<string, unknown> | undefined;
		const input = positive(pricing?.prompt);
		const output = positive(pricing?.completion);
		const contextWindow = positive(row?.context_length);
		if (!row || !input || !output || !contextWindow || Number(pricing?.request || 0) !== 0) { return []; }
		const perMillion = (price: number) => Number((price * 1_000_000).toPrecision(15));
		return [{ ...model, inputPerMillion: perMillion(input), outputPerMillion: perMillion(output),
			cacheReadPerMillion: perMillion(positive(pricing?.input_cache_read) ?? input), contextWindow,
			vision: Array.isArray(row.input_modalities) && row.input_modalities.includes('image') }];
	});
}

let cached: { until: number; rows: NearRow[] } | undefined;

/** Public price list, cached for a minute. Empty when NEAR is unreachable, so nothing is sold at an unknown price. */
export async function nearCatalog(): Promise<NearRow[]> {
	if (cached && cached.until > Date.now()) { return cached.rows; }
	try {
		const response = await fetch(`${API}/models`, { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
		if (!response.ok) { throw new Error(`HTTP ${response.status}`); }
		const rows = parseNearCatalog((await response.json())?.data);
		cached = { until: Date.now() + 60_000, rows };
		return rows;
	} catch (error) {
		console.error('NEAR AI catalog is unavailable:', error instanceof Error ? error.name : 'unknown');
		return [];
	}
}

/** Picker row; `percent` is the markup the account is billed at. */
export function nearPickerRow(row: NearRow, percent: number) {
	const price = (perMillion: number) => String(perMillion * (100 + percent) / 100 / 1_000_000);
	return {
		id: row.id, name: row.name, arni_provider: 'near', arni_free: false, arni_default: false, arni_recommended: false,
		context_length: row.contextWindow, supported_parameters: ['tools'],
		architecture: { input_modalities: row.vision ? ['text', 'image'] : ['text'] },
		top_provider: { context_length: row.contextWindow, max_completion_tokens: row.maxOutputTokens },
		pricing: { prompt: price(row.inputPerMillion), completion: price(row.outputPerMillion) },
	};
}

type Message = { role?: unknown; content?: unknown };

function messageText(content: unknown): string {
	return Array.isArray(content) ? content.map(part => part?.text ?? '').join('\n') : typeof content === 'string' ? content : '';
}

/** Qwen refuses a second system message ("System message must be at the beginning"), so all of them become the first one. */
export function singleSystemMessage(messages: unknown): unknown {
	if (!Array.isArray(messages)) { return messages; }
	const isSystem = (message: Message) => message?.role === 'system' || message?.role === 'developer';
	const system = (messages as Message[]).filter(isSystem).map(message => messageText(message.content)).filter(Boolean).join('\n\n');
	const rest = (messages as Message[]).filter(message => !isSystem(message));
	return system ? [{ role: 'system', content: system }, ...rest] : rest;
}

export async function completeWithNear(body: Record<string, unknown>): Promise<Response> {
	const model = nearModel(String(body.model));
	const key = process.env.NEAR_AI_API_KEY;
	if (!model || !key) { return unavailable(); }
	const response = await fetch(`${API}/chat/completions`, {
		method: 'POST',
		// Without x-no-aliasing NEAR may answer with a newer snapshot than the one asked for.
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'x-no-aliasing': 'true' },
		body: JSON.stringify({ ...body, messages: singleSystemMessage(body.messages), model: model.upstream }),
	});
	if ([401, 402, 403].includes(response.status)) {
		// Our key or credit, not the user's session: a client would read a 401 as "sign in again".
		console.error('NEAR AI refused the key', response.status);
		await response.body?.cancel().catch(() => undefined);
		return unavailable();
	}
	const headers = new Headers(response.headers);
	headers.set('X-Llm-Provider', 'near');
	headers.set('X-Llm-Model', model.id);
	return rewrapResponse(response, headers);
}

function unavailable(): Response {
	return Response.json({ error: { code: 'near_unavailable', message: 'NEAR AI сейчас недоступен. Выберите другую модель.' } }, { status: 503 });
}
