/**
 * The short model list the editor picker shows. The full catalogs stay available to
 * `/chat/completions`; this only decides what `/api/models` offers.
 */

import { PROMO_FREE_MODELS } from './llm/freeModels.js';

/** Upper bound per category (free / paid) in the picker. */
export const PICKER_LIMIT_PER_CATEGORY = 8;

/** When fewer curated free models are live, other free models fill the list up to this count. */
const MIN_FREE_MODELS = 2;

/**
 * Free OpenRouter models, best first; the first one that is not red is where a new chat
 * starts. Verified with Arni tool calls: Nemotron 3.5 Super VL with a real screenshot
 * (2026-10-16) and with the 312-tool Tilda MCP server (2026-12-14), North Mini as an agent
 * default. Flint 1.1 is text only; in the week to 2026-12-23 it gave most of the substitute answers for busy models.
 * Muse Ember 1.1 is a normal :free coding model (2026-12-09). It stays behind Nemotron and
 * North Mini, so a new chat does not start on it. Promotional $0 models stay last.
 */
export const PICKER_FREE_MODELS: readonly string[] = [
	'nvidia/nemotron-3.5-super-vl:free',
	'cohere/north-mini-code:free',
	'meta/muse-ember-1.1:free',
	'recursive/flint-v1.1:free',
	...PROMO_FREE_MODELS,
];

/**
 * Free models kept out of the picker. Nemotron Ultra is one family with 3.5 Super VL (2026-12-14). Gemma 4 and
 * INTELLECT-4 read green at OpenRouter but refuse almost every request as rate-limited: Gemma 4 31B gave 2 of the
 * 357 answers in chats that picked it in the week to 2026-12-23. Existing chats on these ids still get an answer.
 */
const PICKER_HIDDEN_FREE_MODELS: readonly string[] = [
	'nvidia/nemotron-3-ultra-550b-a55b:free',
	'google/gemma-4-31b-it:free',
	'google/gemma-4-26b-a4b-it:free',
	'prime-intellect/intellect-4:free',
];

/**
 * Paid Bedrock models, best first, by foundation model id (without `us.`/`global.`).
 * Ranked by the 2026-11-09 ffmpeg agent benchmark; Kimi K2.5 is the cheap vision option.
 */
export const PICKER_BEDROCK_MODELS: readonly string[] = [
	'anthropic.claude-sonnet-4-6',
	'anthropic.claude-opus-4-6-v1',
	'anthropic.claude-haiku-4-5-20251001-v1:0',
	'zai.glm-5',
	'minimax.minimax-m2.5',
	'qwen.qwen3-next-80b-a3b',
	'deepseek.v3.2',
	'moonshotai.kimi-k2.5',
];

/** Strips the cross-region inference profile prefix: `global.anthropic.x` → `anthropic.x`. */
function foundationModelId(id: string): string {
	return id.replace(/^(?:us|eu|apac|global)\./, '');
}

/** Whether the picker should lead with this model: it is on one of the curated lists. */
export function isRecommendedModel(id: string): boolean {
	return PICKER_FREE_MODELS.includes(id) || PICKER_BEDROCK_MODELS.includes(foundationModelId(id));
}

/** Curated free models in their order, topped up from the rest when too few are live. */
export function pickFreeModels<T extends { id: string }>(freeModels: readonly T[]): T[] {
	const curated = PICKER_FREE_MODELS.map(id => freeModels.find(model => model.id === id)).filter((model): model is T => !!model);
	// `~vendor/name-latest` is OpenRouter's alias of a model that is listed under its own id.
	const fill = freeModels.filter(model => !curated.includes(model) && !model.id.startsWith('~') && !PICKER_HIDDEN_FREE_MODELS.includes(model.id)).slice(0, Math.max(0, MIN_FREE_MODELS - curated.length));
	return [...curated, ...fill].slice(0, PICKER_LIMIT_PER_CATEGORY);
}

/**
 * The model a new chat starts on: the first listed free model whose light is not red, else the
 * first free one. Never a paid model, even the account's Bedrock model: starting a chat must not
 * spend money the user did not choose to spend (2026-11-16: accounts without an explicit Bedrock
 * model defaulted to MiniMax M2.5 in Arni Code and the web chat).
 */
export function defaultFreeModelId(freeModels: readonly { id: string; light?: string }[]): string | undefined {
	return (freeModels.find(model => model.light !== 'red') ?? freeModels[0])?.id;
}

/**
 * Curated Bedrock models among those the account may use, one profile per foundation
 * model (the selected one, else `global.`), plus the selected model if it is not curated.
 */
export function pickBedrockModels<T extends { id: string }>(allowed: readonly T[], selectedId: string | null | undefined): T[] {
	const picked: T[] = [];
	for (const base of PICKER_BEDROCK_MODELS) {
		const variants = allowed.filter(model => foundationModelId(model.id) === base);
		const chosen = variants.find(model => model.id === selectedId) ?? variants.find(model => model.id.startsWith('global.')) ?? variants[0];
		if (chosen) {
			picked.push(chosen);
		}
	}
	const result = picked.slice(0, PICKER_LIMIT_PER_CATEGORY);
	const selected = allowed.find(model => model.id === selectedId);
	if (selected && !result.includes(selected)) {
		result.push(selected);
	}
	return result;
}
