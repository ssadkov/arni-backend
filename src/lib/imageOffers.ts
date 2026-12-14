import { planAllowsImageQuality, type ImageQuality, type TariffPlan } from './tariffs';

/** GPT Image 2.5 Sunburst. Text stays on OpenRouter; this id is image generation only. */
export const SUNBURST_MODEL = 'gpt-image-2.5-sunburst';

/**
 * Fixed 1024×1024 output estimates at $30 per million image tokens.
 * Medium 439, high 1 756, max 7 024. The price shown before the call is this amount;
 * prompt tokens are not added on top.
 */
export const SUNBURST_COST_MICROS: Record<ImageQuality, number> = {
	medium: 13_170,
	high: 52_680,
	max: 210_720,
};

export const FREE_CORE_WEEKLY_LIMIT = 3;
export const FREE_IMAGE_PROMO_MS = 90 * 24 * 60 * 60 * 1000;
export const FREE_IMAGE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export type ImageFunding = 'free' | 'bonus' | 'period' | 'balance';

export function imageQuality(value: unknown): ImageQuality {
	if (value == null || value === '') { return 'medium'; }
	if (value === 'medium' || value === 'high' || value === 'max') { return value; }
	throw new Error('invalid_quality');
}

/** Null when this plan may request the quality. Omitted quality is already medium. */
export function imageQualityProblem(plan: TariffPlan | null, quality: ImageQuality): string | null {
	if (plan ? planAllowsImageQuality(plan, quality) : quality === 'medium') { return null; }
	return 'Это качество не входит в тариф. Среднее доступно на входе, высокое и максимальное — на основном.';
}

export function sunburstCostMicros(quality: ImageQuality): number {
	return SUNBURST_COST_MICROS[quality];
}

/** Square is the priced size. Other ratios use a portrait or landscape frame and the same price. */
export function sunburstSize(aspectRatio: string): string {
	const [width, height] = aspectRatio.split(':').map(part => Number(part));
	if (!width || !height || width === height) { return '1024x1024'; }
	return height > width ? '1024x1536' : '1536x1024';
}

export function freeImagePromoOpen(createdAt: Date, now: Date): boolean {
	return now.getTime() < createdAt.getTime() + FREE_IMAGE_PROMO_MS;
}

export function freeImageWeekStart(now: Date): Date {
	return new Date(now.getTime() - FREE_IMAGE_WEEK_MS);
}

/**
 * Who pays. A plan spends Sunburst from the period slider, then top-up.
 * Stability on a plan spends the Amazon bonus only. Without a plan, Stability
 * still charges the top-up, and a new account can take the free Core quota.
 */
export function imageFunding(input: {
	model: string;
	amazonModel: boolean;
	freeCoreModel: boolean;
	paidAccess: boolean;
	hasPlan: boolean;
	promoOpen: boolean;
}): ImageFunding {
	if (input.model === SUNBURST_MODEL) { return input.hasPlan ? 'period' : 'balance'; }
	if (input.amazonModel && input.hasPlan) { return 'bonus'; }
	if (input.freeCoreModel && !input.paidAccess && !input.hasPlan && input.promoOpen) { return 'free'; }
	return 'balance';
}
