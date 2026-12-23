import { createHash } from 'node:crypto';
import { InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import prisma from '@/lib/prisma';
import { BudgetError, reserveBudget, settleBudget } from './budget';
import { applyMarkup, markupPercentFor } from './billingMarkup';
import {
	freeImagePromoOpen,
	freeImageWeekStart,
	FREE_CORE_WEEKLY_LIMIT,
	imageFunding,
	imageQuality,
	imageQualityProblem,
	SUNBURST_COST_MICROS,
	SUNBURST_MODEL,
	sunburstCostMicros,
	sunburstSize,
	type ImageFunding as OfferFunding,
} from './imageOffers';
import { englishImagePrompt, TRANSLATED_PROMPT_LIMIT, TRANSLATION_FAILURES_PER_DAY } from './imagePrompt';
import { openAiImagePng, type OpenAiImageReference } from './imageOpenai';
import {
	BACKGROUND_REMOVAL,
	backgroundRemovalProblem,
	IMAGE_MODEL,
	IMAGE_MODELS,
	IMAGE_MAX_BYTES,
	IMAGE_PRICE_MICROS,
	IMAGE_RATIOS,
	IMAGE_REGION,
	imageCatalogPublic,
	imageModelCard,
	promptHasUnsupportedScript,
	type ImageModelCard,
} from './imageModels';
import { fitImagePng, isPng } from './imagePng';
import { client } from './llm/bedrock';
import { decodeScreenshot } from './llm/vision';
import { recordModelRequest } from './modelRequests';
import { readAmazonBonusModelIds } from './amazonBonusModels';
import { requestClient } from './requestClient';
import { LAUNCH_MARKUP_PERCENT, tariffPlan, type ImageQuality, type TariffPlan } from './tariffs';

export {
	IMAGE_MODEL,
	IMAGE_PRICE_MICROS,
	IMAGE_RATIOS,
	IMAGE_REGION,
	imageCatalogPublic,
} from './imageModels';

export type ImageRequestInput = {
	model: string;
	prompt: string;
	aspect_ratio: string;
	output_format: 'png';
	quality: ImageQuality | null;
	reference?: OpenAiImageReference;
};

export const IMAGE_REQUEST_MAX_BYTES = Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 50_000;

export type PublicImageModel = {
	id: string;
	name: string;
	modelName: string;
	description: string;
	purpose: 'simple' | 'text';
	provider: 'bedrock' | 'openai';
	costMicros: number;
	supportsReference?: boolean;
	qualities?: Array<{ id: ImageQuality; costMicros: number }>;
};

/** Bedrock list, plus Sunburst once OpenAI is configured. Free accounts see Core only. */
export function offeredImageModels(input: { paid: boolean; plan: TariffPlan | null; openai: boolean }): PublicImageModel[] {
	const bedrock = (input.paid ? IMAGE_MODELS : IMAGE_MODELS.filter(row => row.id === IMAGE_MODEL)).map(row => ({
		id: row.id,
		name: row.name,
		modelName: row.modelName,
		description: row.description,
		purpose: row.purpose,
		provider: 'bedrock' as const,
		costMicros: row.costMicros,
	}));
	if (!input.openai || !input.paid) { return bedrock; }
	const allowed = input.plan?.imageQualities ?? (['medium'] as const);
	const qualities = (['medium', 'high', 'max'] as const)
		.filter(quality => allowed.includes(quality))
		.map(quality => ({ id: quality, costMicros: SUNBURST_COST_MICROS[quality] }));
	return [...bedrock, {
		id: SUNBURST_MODEL,
		name: 'Точные картинки',
		modelName: 'GPT Image Sunburst',
		description: 'Лучше пишет текст, в том числе на русском. Если качество не передано, сервер ставит среднее.',
		purpose: 'text',
		provider: 'openai',
		costMicros: SUNBURST_COST_MICROS.medium,
		supportsReference: true,
		qualities,
	}];
}

export async function imageAccess(userId: string) {
	const [budget, user] = await Promise.all([
		prisma.accountBudget.findUnique({ where: { userId } }),
		prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } }),
	]);
	const now = new Date();
	const plan = budget?.planId ? tariffPlan(budget.planId) : null;
	const paid = !!budget?.enabled && budget.validUntil > now;
	const promoOpen = !!user && freeImagePromoOpen(user.createdAt, now);
	const aws = process.env.ARNI_IMAGE_GENERATION_ENABLED === 'true' && !!process.env.AWS_BEARER_TOKEN_BEDROCK_IMAGES;
	const openai = process.env.ARNI_IMAGE_GENERATION_ENABLED === 'true' && !!process.env.OPENAI_API_KEY?.trim();
	return {
		enabled: (paid && (aws || openai)) || (!paid && !plan && promoOpen && aws),
		paid,
		plan,
		promoOpen,
		aws,
		openai,
		createdAt: user?.createdAt ?? null,
	};
}

/** Pictures that take a place in the free weekly quota; failed ones do not. */
function usedFreeImages(userId: string, since: Date) {
	return { userId, model: IMAGE_MODEL, status: { in: ['pending', 'succeeded'] }, createdAt: { gte: since } };
}

/** What is left of the free weekly quota, or null for an account that pays for pictures or has no free offer. */
export async function freeImagesLeft(userId: string, access: { enabled: boolean; paid: boolean; plan: TariffPlan | null }) {
	if (!access.enabled || access.paid || access.plan) { return null; }
	const used = await prisma.mediaGeneration.count({ where: usedFreeImages(userId, freeImageWeekStart(new Date())) });
	return { remaining: Math.max(0, FREE_CORE_WEEKLY_LIMIT - used), limit: FREE_CORE_WEEKLY_LIMIT };
}

export function imageRequest(body: unknown): ImageRequestInput {
	const input = body as Record<string, unknown>;
	if (!input || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 10_000
		|| input.n != null && input.n !== 1
		|| input.aspect_ratio != null && !(IMAGE_RATIOS as readonly string[]).includes(String(input.aspect_ratio))) {
		throw new BudgetError('invalid_image_request', 'Укажите описание до 10 000 символов, одну картинку и допустимые пропорции.', 400);
	}
	const requested = typeof input.model === 'string' ? input.model : '';
	if (requested === SUNBURST_MODEL) {
		let quality: ImageQuality;
		try {
			quality = imageQuality(input.quality);
		} catch {
			throw new BudgetError('invalid_image_request', 'Качество картинки: medium, high или max.', 400);
		}
		return {
			model: SUNBURST_MODEL,
			prompt: input.prompt.trim(),
			aspect_ratio: String(input.aspect_ratio || '1:1'),
			output_format: 'png',
			quality,
			...(input.reference_image != null ? { reference: decodeScreenshot(input.reference_image, IMAGE_MAX_BYTES) } : {}),
		};
	}
	if (input.reference_image != null) {
		throw new BudgetError('image_reference_unsupported', 'Для картинки-референса выберите GPT Image Sunburst.', 400);
	}
	let card: ImageModelCard;
	try {
		card = imageModelCard(requested || undefined);
	} catch {
		throw new BudgetError('invalid_image_request', 'Выберите модель из списка простых картинок или картинок с текстом.', 400);
	}
	return {
		model: card.id,
		prompt: input.prompt.trim(),
		aspect_ratio: String(input.aspect_ratio || '16:9'),
		output_format: 'png',
		quality: null,
	};
}

function invokePayload(card: ImageModelCard, input: ImageRequestInput) {
	const payload: Record<string, string> = {
		prompt: input.prompt,
		aspect_ratio: input.aspect_ratio,
		output_format: input.output_format,
	};
	if (card.includeMode) {
		payload.mode = 'text-to-image';
	}
	return payload;
}

async function result(row: { id: string; model: string; status: string; errorCode: string | null }) {
	if (row.status === 'pending') { throw new BudgetError('image_in_progress', 'Генерация уже запущена. Проверьте результат по тому же ключу; новая оплата не списывается.', 409); }
	if (row.status !== 'succeeded') { throw new BudgetError(row.errorCode || 'image_failed', 'Этот запрос завершился без изображения. Не запускайте его автоматически повторно; проверьте доступ и журнал расходов.', 409); }
	const usage = await prisma.usageLog.findUnique({ where: { requestId: row.id }, select: { costMicros: true } });
	return { id: row.id, model: row.model, costMicros: usage?.costMicros ?? null, data: [{ url: `/api/images/${row.id}`, mime_type: 'image/png' }] };
}

/** One paid InvokeModel call that returns one PNG: a generation or an edit. */
type ImageJob = {
	model: string;
	modelName: string;
	source: 'bedrock' | 'openai';
	region: string;
	costMicros: number;
	payloadHash: string;
	payload: Record<string, string>;
	funding: OfferFunding;
	quality?: ImageQuality;
	reference?: OpenAiImageReference;
	freeQuota?: { since: Date; limit: number };
	/** The description must be turned into English first. Done after the quota or money is reserved. */
	translatePrompt?: boolean;
};

/** `chatId` attributes the charge to the desktop chat, so its cost shows in "Последний чат". */
export async function generateImage(userId: string, requestKey: string, body: unknown, chatId?: string, reportedClient?: string | null) {
	assertRequestKey(requestKey);
	const input = imageRequest(body);
	const access = await imageAccess(userId);
	const { reference, ...parameters } = input;
	const payloadHash = createHash('sha256').update(JSON.stringify(parameters));
	if (reference) { payloadHash.update(reference.format).update(reference.bytes); }
	const hash = payloadHash.digest('hex');
	if (input.model === SUNBURST_MODEL) {
		const quality = input.quality ?? 'medium';
		const problem = imageQualityProblem(access.plan, quality);
		if (problem) { throw new BudgetError('image_quality_not_in_plan', problem, 403); }
		const funding = imageFunding({
			model: SUNBURST_MODEL, amazonModel: false, freeCoreModel: false,
			paidAccess: access.paid, hasPlan: !!access.plan, promoOpen: access.promoOpen,
		});
		if (!access.paid) {
			throw new BudgetError('image_budget_required', 'Точные картинки доступны после оплаты. На бесплатном доступе можно сделать 3 простые картинки в неделю.', 403);
		}
		return runImageJob(userId, requestKey, {
			model: SUNBURST_MODEL,
			modelName: 'GPT Image Sunburst',
			source: 'openai',
			region: 'openai',
			costMicros: sunburstCostMicros(quality),
			payloadHash: hash,
			payload: { prompt: input.prompt, size: sunburstSize(input.aspect_ratio) },
			funding,
			quality,
			reference,
		}, chatId, reportedClient);
	}
	const card = imageModelCard(input.model);
	const amazonBonusIds = await readAmazonBonusModelIds();
	const funding = imageFunding({
		model: card.id,
		amazonModel: amazonBonusIds.has(card.id),
		freeCoreModel: card.id === IMAGE_MODEL,
		paidAccess: access.paid,
		hasPlan: !!access.plan,
		promoOpen: access.promoOpen,
	});
	if (!access.paid && funding !== 'free') {
		throw new BudgetError('image_budget_required', 'Эта картинка платная. На бесплатном доступе можно сделать 3 простые картинки в неделю.', 403);
	}
	const translatePrompt = promptHasUnsupportedScript(input.prompt);
	if (translatePrompt && input.prompt.length > TRANSLATED_PROMPT_LIMIT) {
		throw new BudgetError('image_prompt_too_long', `Описание на русском должно быть не длиннее ${TRANSLATED_PROMPT_LIMIT} символов.`, 400);
	}
	return runImageJob(userId, requestKey, {
		model: card.id,
		modelName: card.modelName,
		source: 'bedrock',
		region: IMAGE_REGION,
		costMicros: card.costMicros,
		payloadHash: hash,
		payload: invokePayload(card, input),
		funding,
		freeQuota: funding === 'free' ? { since: freeImageWeekStart(new Date()), limit: FREE_CORE_WEEKLY_LIMIT } : undefined,
		translatePrompt,
	}, chatId, reportedClient);
}

/** Returns the picture as a PNG with a transparent background, billed like a generation. */
export async function removeBackground(
	userId: string,
	requestKey: string,
	source: { bytes: Uint8Array; width: number; height: number },
	chatId?: string,
	reportedClient?: string | null,
) {
	assertRequestKey(requestKey);
	const problem = backgroundRemovalProblem(source.width, source.height);
	if (problem) { throw new BudgetError('invalid_image_size', problem, 400); }
	const { id, modelName, costMicros } = BACKGROUND_REMOVAL;
	return runImageJob(userId, requestKey, {
		model: id,
		modelName,
		source: 'bedrock',
		region: IMAGE_REGION,
		costMicros,
		funding: 'balance',
		payloadHash: createHash('sha256').update(id).update(source.bytes).digest('hex'),
		payload: { image: Buffer.from(source.bytes).toString('base64'), output_format: 'png' },
	}, chatId, reportedClient);
}

function assertRequestKey(requestKey: string) {
	if (!/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey)) { throw new BudgetError('idempotency_key_required', 'Нужен Idempotency-Key длиной 16–100 символов.', 400); }
}

async function runImageJob(userId: string, requestKey: string, job: ImageJob, chatId?: string, reportedClient?: string | null) {
	const app = requestClient(reportedClient);
	const { payloadHash } = job;
	const previous = await prisma.mediaGeneration.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
	if (previous) {
		if (previous.payloadHash !== payloadHash) { throw new BudgetError('idempotency_conflict', 'Ключ уже использован с другим описанием.', 409); }
		return result(previous);
	}
	const imagesOn = process.env.ARNI_IMAGE_GENERATION_ENABLED === 'true';
	const providerReady = job.source === 'openai' ? !!process.env.OPENAI_API_KEY?.trim() : !!process.env.AWS_BEARER_TOKEN_BEDROCK_IMAGES;
	if (!imagesOn || !providerReady) {
		throw new BudgetError('image_generation_disabled', 'Генерация изображений пока не включена. Администратору нужно активировать модели и настроить backend.', 503);
	}
	// Paid pictures need a budget row. The free Core quota does not.
	if (job.funding !== 'free' && !await prisma.accountBudget.findUnique({ where: { userId } })) {
		throw new BudgetError('image_budget_required', 'Для работы с изображениями пополните баланс в аккаунте.', 403);
	}
	let row;
	try {
		row = await prisma.$transaction(async tx => {
			if (job.freeQuota || job.translatePrompt) { await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`; }
			if (job.translatePrompt) {
				const wasted = await tx.mediaGeneration.count({
					where: { userId, status: { in: ['pending', 'failed'] }, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
				});
				if (wasted >= TRANSLATION_FAILURES_PER_DAY) {
					throw new BudgetError('image_translation_limit', 'Слишком много неудачных картинок за сутки. Напишите описание на английском или попробуйте завтра.', 429);
				}
			}
			if (job.freeQuota) {
				const used = await tx.mediaGeneration.count({
					where: usedFreeImages(userId, job.freeQuota.since),
				});
				if (used >= job.freeQuota.limit) {
					throw new BudgetError('free_image_quota', 'Бесплатные картинки на эту неделю закончились: 3 простые картинки за 7 дней.', 429);
				}
			}
			return tx.mediaGeneration.create({
				data: { userId, requestKey, payloadHash, model: job.model, region: job.region },
			});
		});
	} catch (error) {
		if ((error as { code?: string }).code !== 'P2002') { throw error; }
		const existing = await prisma.mediaGeneration.findUniqueOrThrow({ where: { userId_requestKey: { userId, requestKey } } });
		if (existing.payloadHash !== payloadHash) { throw new BudgetError('idempotency_conflict', 'Ключ уже использован с другим описанием.', 409); }
		return result(existing);
	}
	const startedAt = Date.now();
	let reservationId: string | undefined;
	let dispatched = false;
	try {
		let raw: Buffer;
		let seed: string | undefined;
		if (job.funding !== 'free') {
			// Images paid from a plan period are billed at the plan markup, like the plan's chat models.
			const markupPercent = job.funding === 'period' ? LAUNCH_MARKUP_PERCENT : await markupPercentFor({ source: job.source, model: job.model, operation: 'image' });
			const reservation = await reserveBudget(userId, job.model, job.source, applyMarkup(job.costMicros, markupPercent), 0, 0, {
				requestId: row.id,
				requestedModel: job.model,
				chatId,
				operation: 'image',
				region: job.region,
				unitPriceMicros: job.costMicros,
				imageCount: 1,
				client: app,
				markupPercent,
				imageFunding: job.funding,
			});
			reservationId = reservation.id;
			await prisma.mediaGeneration.update({ where: { id: row.id }, data: { reservationId } });
		}
		if (job.source === 'openai') {
			dispatched = true;
			raw = await openAiImagePng({ prompt: job.payload.prompt, quality: job.quality ?? 'medium', size: job.payload.size, reference: job.reference });
		} else {
			// A failed translation is not a dispatched picture: the reserve and the free place are returned.
			const payload = job.translatePrompt ? { ...job.payload, prompt: await englishImagePrompt(job.payload.prompt) } : job.payload;
			// No SDK retries: an ambiguous timeout can still be a billed invocation.
			const runtime = client(IMAGE_REGION, 1, process.env.AWS_BEARER_TOKEN_BEDROCK_IMAGES);
			dispatched = true;
			const output = await runtime.send(new InvokeModelCommand({
				modelId: job.model,
				contentType: 'application/json',
				accept: 'application/json',
				body: JSON.stringify(payload),
			}), { abortSignal: AbortSignal.timeout(180_000) }).finally(() => runtime.destroy());
			const data = JSON.parse(new TextDecoder().decode(output.body)) as {
				images?: string[];
				seeds?: number[];
				finish_reasons?: Array<string | null>;
			};
			const blocked = data.finish_reasons?.find(reason => reason != null) || null;
			if (blocked != null || data.images?.length !== 1 || typeof data.images[0] !== 'string') {
				const filter = typeof blocked === 'string' ? blocked : '';
				const languageHint = /prompt/i.test(filter) ? ' Измените описание.' : '';
				throw new BudgetError(
					'image_filtered',
					`Модель ${job.modelName} не вернула изображение${filter ? ` (${filter})` : ''}. Запрос не повторяется автоматически.${languageHint}`,
					422,
				);
			}
			raw = Buffer.from(data.images[0], 'base64');
			seed = data.seeds?.[0]?.toString();
		}
		if (!isPng(raw)) {
			throw new BudgetError('invalid_image_response', 'Модель вернула неподдерживаемый файл.', 502);
		}
		let image: Buffer;
		try {
			image = await fitImagePng(raw);
		} catch {
			throw new BudgetError('invalid_image_response', 'Модель вернула слишком большой файл, который не удалось сжать.', 502);
		}
		// Store the artifact before settlement so a lost HTTP response can be recovered safely.
		await prisma.mediaGeneration.update({
			where: { id: row.id },
			data: { image, mimeType: 'image/png', seed },
		});
		if (reservationId) { await settleBudget(reservationId, { prompt_tokens: 0, completion_tokens: 0 }); }
		const saved = await prisma.mediaGeneration.update({ where: { id: row.id }, data: { status: 'succeeded' } });
		await recordModelRequest({
			userId,
			model: job.model,
			requestId: row.id,
			requestedModel: job.model,
			source: job.source,
			region: job.region,
			operation: 'image',
			statusCode: 200,
			durationMs: Date.now() - startedAt,
			client: app,
		});
		return result(saved);
	} catch (error) {
		const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
		const rejected = !dispatched || status != null && status >= 400 && status < 500 && status !== 408;
		if (reservationId) { await settleBudget(reservationId, null, rejected); }
		const code = error instanceof BudgetError ? error.code : status === 403 ? 'image_access_denied' : status === 429 ? 'image_busy' : 'image_upstream_failed';
		await prisma.mediaGeneration.update({ where: { id: row.id }, data: { status: 'failed', errorCode: code } });
		await recordModelRequest({
			userId,
			model: job.model,
			requestId: row.id,
			requestedModel: job.model,
			source: job.source,
			region: job.region,
			operation: 'image',
			statusCode: status || (error instanceof BudgetError ? error.status : 502),
			durationMs: Date.now() - startedAt,
			error: code,
			client: app,
		});
		if (error instanceof BudgetError) { throw error; }
		// AWS allows only a few image requests a minute for the whole account; a 4xx returns the reserve.
		if (status === 429) { throw new BudgetError(code, 'Сервис картинок сейчас занят. Деньги не списаны, повторите через минуту.', 429); }
		throw new BudgetError(
			code,
			status !== 403 ? 'Генерация не завершилась. Проверьте журнал расходов перед новым запросом.'
				: job.source === 'openai' ? 'OpenAI отклонил доступ к модели изображений.'
					: 'AWS не открыл доступ к модели изображений. Активируйте модель в регионе us-west-2.',
			status === 403 ? 403 : 502,
		);
	}
}
