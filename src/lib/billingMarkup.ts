import { isFreeRouterId } from './llm/freeModels.js';
import { currentModelId, RETIRED_DEEPSEEK_MODELS } from './tariffs';

const AMAZON_BONUS_KEY_PREFIX = 'amazon-bonus:';

/** 100 means the user is charged twice the provider price. */
export const DEFAULT_MARKUP_PERCENT = 100;
export const MARKUP_PROVIDERS = ['bedrock', 'openrouter', 'near', 'image'] as const;

export function applyMarkup(micros: number, percent: number): number {
	if (percent <= 0 || micros <= 0) { return micros; }
	return Math.round(micros * (100 + percent) / 100);
}

export function markedPerMillion(value: number, percent: number): number {
	if (percent <= 0) { return value; }
	return value * (100 + percent) / 100;
}

/** Most specific row wins. A free model and a missing table both stay predictable. */
export function percentFromTable(table: Map<string, number>, input: { source: string; model: string; operation?: string }): number {
	if (isFreeRouterId(input.model)) { return 0; }
	const provider = input.operation === 'image' ? 'image' : input.source;
	// A markup set for a retired DeepSeek id stays in force until the current id gets its own.
	const model = [input.model, ...RETIRED_DEEPSEEK_MODELS.filter(id => currentModelId(id) === input.model)]
		.map(id => table.get(`model:${id}`)).find(percent => percent !== undefined);
	if (model !== undefined) { return model; }
	const scoped = table.get(`provider:${provider}`);
	if (scoped !== undefined) { return scoped; }
	const global = table.get('global');
	return global !== undefined ? global : DEFAULT_MARKUP_PERCENT;
}

export async function markupTable(): Promise<Map<string, number>> {
	try {
		const { default: prisma } = await import('@/lib/prisma');
		const rows = await prisma.billingMarkup.findMany({
			where: { NOT: { id: { startsWith: AMAZON_BONUS_KEY_PREFIX } } },
			select: { id: true, percent: true },
		});
		return new Map(rows.map(row => [row.id, row.percent]));
	} catch (error) {
		console.error('Markup table is unavailable:', error instanceof Error ? error.name : 'unknown');
		return new Map();
	}
}

export async function markupPercentFor(input: { source: string; model: string; operation?: string }): Promise<number> {
	return percentFromTable(await markupTable(), input);
}
