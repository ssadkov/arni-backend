import { NextRequest, NextResponse } from 'next/server';
import { BudgetError } from '@/lib/budget';
import { chatIdHeader } from '@/lib/chatIdHeader';
import { generateImage, imageAccess, imageCatalogPublic, IMAGE_REQUEST_MAX_BYTES, offeredImageModels } from '@/lib/imageGeneration';
import { mediaUser } from '@/lib/mediaAuth';

export const maxDuration = 300;

export async function GET(req: NextRequest) {
	try {
		const user = await mediaUser(req);
		const access = await imageAccess(user.id);
		const catalog = imageCatalogPublic();
		const models = offeredImageModels(access);
		return NextResponse.json({
			enabled: access.enabled,
			...catalog,
			models,
			costMicros: models[0]?.costMicros ?? catalog.costMicros,
		}, {
			headers: { 'Cache-Control': 'private, no-store' },
		});
	} catch (error) {
		return failure(error);
	}
}

export async function POST(req: NextRequest) {
	try {
		const user = await mediaUser(req);
		const raw = await req.text();
		const byteLength = Buffer.byteLength(raw);
		if (byteLength > IMAGE_REQUEST_MAX_BYTES) {
			throw new BudgetError('request_too_large', 'Уменьшите размер картинки или описания.', 413);
		}
		let body;
		try {
			body = JSON.parse(raw);
		} catch {
			throw new BudgetError('invalid_json', 'Некорректный JSON.', 400);
		}
		if (byteLength > 50_000 && typeof body?.reference_image !== 'string') {
			throw new BudgetError('request_too_large', 'Описание слишком длинное.', 413);
		}
		return NextResponse.json(await generateImage(user.id, req.headers.get('idempotency-key') || '', body, chatIdHeader(req.headers), req.headers.get('x-arni-client')), {
			headers: { 'Cache-Control': 'private, no-store' },
		});
	} catch (error) {
		return failure(error);
	}
}

function failure(error: unknown) {
	const known = error instanceof BudgetError;
	return NextResponse.json(
		{ error: { code: known ? error.code : 'internal_error', message: known ? error.message : 'Не удалось выполнить запрос.' } },
		{ status: known ? error.status : 500 },
	);
}
