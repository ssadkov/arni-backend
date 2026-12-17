import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAmazonBonusModels } from './amazonBonusLogic.ts';

test('resolveAmazonBonusModels includes enabled Bedrock models and defaults, respecting admin overrides', () => {
	const models = [
		{ id: 'zai.glm-5', enabled: true },
		{ id: 'minimax.minimax-m2.5', enabled: true },
		{ id: 'anthropic.claude-opus-4-6-v1', enabled: false },
	];
	const overrides = new Map<string, boolean>([
		['minimax.minimax-m2.5', false],
		['anthropic.claude-opus-4-6-v1', true],
		['stability.sd3-5-large-v1:0', false],
	]);
	const resolved = resolveAmazonBonusModels(models, overrides);
	assert.deepEqual(
		[...resolved].sort(),
		[
			'anthropic.claude-opus-4-6-v1',
			'stability.stable-image-core-v1:1',
			'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
			'zai.glm-5',
		],
	);
});
