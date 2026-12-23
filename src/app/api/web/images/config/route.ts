import { NextRequest } from 'next/server';
import { BudgetError } from '@/lib/budget';
import { applyMarkup, markupPercentFor } from '@/lib/billingMarkup';
import { freeImagesLeft, imageAccess, imageCatalogPublic, offeredImageModels, type PublicImageModel } from '@/lib/imageGeneration';
import { BACKGROUND_REMOVAL } from '@/lib/imageModels';
import { LAUNCH_MARKUP_PERCENT } from '@/lib/tariffs';
import { webJson, webOptions } from '@/lib/webCors';
import { webUser } from '@/lib/webSession';

export function OPTIONS(req: NextRequest) {
	return webOptions(req);
}

/** Browser-facing catalog mirror of GET /api/images/generations (CORS for chat.arnion.kz). */
export async function GET(req: NextRequest) {
	try {
		const { user } = await webUser(req);
		const access = await imageAccess(user.id);
		const catalog = imageCatalogPublic();
		const models = await Promise.all(offeredImageModels(access).map(model => markImageModel(model, Boolean(access.plan))));
		const defaultModel = models.find(model => model.id === catalog.default_model) ?? models[0];
		const { id, name, costMicros } = BACKGROUND_REMOVAL;
		const editPercent = await markupPercentFor({ source: 'bedrock', model: id, operation: 'image' });
		const backgroundRemoval = { name, costMicros: applyMarkup(costMicros, editPercent) };
		return webJson(req, { enabled: access.enabled, ...catalog, costMicros: defaultModel?.costMicros ?? catalog.costMicros, models, backgroundRemoval, freeImages: await freeImagesLeft(user.id, access) });
	} catch (error) {
		const known = error instanceof BudgetError;
		return webJson(
			req,
			{ error: { code: known ? error.code : 'internal_error', message: known ? error.message : 'Не удалось загрузить настройки.' } },
			known ? error.status : 500,
		);
	}
}

async function markImageModel(model: PublicImageModel, hasPlan: boolean): Promise<PublicImageModel> {
	const percent = hasPlan && model.provider === 'openai'
		? LAUNCH_MARKUP_PERCENT
		: await markupPercentFor({ source: model.provider, model: model.id, operation: 'image' });
	return {
		...model,
		costMicros: applyMarkup(model.costMicros, percent),
		qualities: model.qualities?.map(quality => ({ ...quality, costMicros: applyMarkup(quality.costMicros, percent) })),
	};
}
