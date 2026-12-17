export const AMAZON_BONUS_KEY_PREFIX = 'amazon-bonus:';

/** Stability image models covered by the Amazon bonus unless explicitly turned off in admin. */
export const AMAZON_IMAGE_BONUS_MODELS = [
	'stability.stable-image-core-v1:1',
	'stability.sd3-5-large-v1:0',
] as const;

export const DEFAULT_AMAZON_BONUS_MODELS: readonly string[] = [
	...AMAZON_IMAGE_BONUS_MODELS,
	'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
];

/**
 * Resolves which Bedrock/image model IDs are covered by the Amazon bonus:
 * every enabled Bedrock model + default bonus models, adjusted by explicit admin overrides.
 */
export function resolveAmazonBonusModels(
	bedrockModels: ReadonlyArray<{ id: string; enabled: boolean }>,
	overrides: ReadonlyMap<string, boolean>,
	defaultIds: readonly string[] = DEFAULT_AMAZON_BONUS_MODELS,
): Set<string> {
	const result = new Set<string>();
	for (const id of defaultIds) {
		if (overrides.get(id) !== false) {
			result.add(id);
		}
	}
	for (const model of bedrockModels) {
		const override = overrides.get(model.id);
		if (override === true) {
			result.add(model.id);
		} else if (override === false) {
			result.delete(model.id);
		} else if (model.enabled) {
			result.add(model.id);
		}
	}
	for (const [id, enabled] of overrides) {
		if (enabled) {
			result.add(id);
		} else {
			result.delete(id);
		}
	}
	return result;
}
