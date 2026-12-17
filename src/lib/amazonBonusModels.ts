import prisma from '@/lib/prisma';
import { modelsAllowedForUser } from '@/lib/llm/bedrockAccess';
import { pickBedrockModels } from '@/lib/modelPicker';
import {
	AMAZON_BONUS_KEY_PREFIX,
	AMAZON_IMAGE_BONUS_MODELS,
	DEFAULT_AMAZON_BONUS_MODELS,
	resolveAmazonBonusModels,
} from './amazonBonusLogic';

export {
	AMAZON_BONUS_KEY_PREFIX,
	AMAZON_IMAGE_BONUS_MODELS,
	DEFAULT_AMAZON_BONUS_MODELS,
	resolveAmazonBonusModels,
};

export async function readAmazonBonusOverrides(): Promise<Map<string, boolean>> {
	try {
		const rows = await prisma.billingMarkup.findMany({
			where: { id: { startsWith: AMAZON_BONUS_KEY_PREFIX } },
			select: { id: true, percent: true },
		});
		return new Map(rows.map(row => [row.id.slice(AMAZON_BONUS_KEY_PREFIX.length), row.percent > 0]));
	} catch (error) {
		console.error('Amazon bonus overrides are unavailable:', error instanceof Error ? error.name : 'unknown');
		return new Map();
	}
}

export async function readAmazonBonusModelIds(): Promise<Set<string>> {
	const [models, overrides] = await Promise.all([
		prisma.bedrockModel.findMany({ select: { id: true, enabled: true } }).catch(() => []),
		readAmazonBonusOverrides(),
	]);
	return resolveAmazonBonusModels(models, overrides);
}

export async function setAmazonBonusModel(modelId: string, enabled: boolean): Promise<void> {
	const id = `${AMAZON_BONUS_KEY_PREFIX}${modelId}`;
	await prisma.billingMarkup.upsert({
		where: { id },
		create: { id, percent: enabled ? 1 : 0 },
		update: { percent: enabled ? 1 : 0 },
	});
}

export async function readAmazonBonusModelLabels(userId: string): Promise<string[]> {
	const [bonusIds, allowedBedrock] = await Promise.all([
		readAmazonBonusModelIds(),
		modelsAllowedForUser(userId),
	]);
	const picked = pickBedrockModels(allowedBedrock.filter(model => bonusIds.has(model.id)), null);
	const names = picked.map(model => model.name);
	if (AMAZON_IMAGE_BONUS_MODELS.some(id => bonusIds.has(id))) {
		names.push('картинки Stability');
	}
	return names;
}
