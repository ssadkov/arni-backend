import { NextRequest, NextResponse } from 'next/server';
import { BudgetError } from '@/lib/budget';
import { mediaUser } from '@/lib/mediaAuth';
import { startTelegramLink } from '@/lib/telegramDelivery';
import { telegramHeaders, telegramOptions } from '@/lib/telegramHttp';

export const dynamic = 'force-dynamic';

export function OPTIONS(req: NextRequest) {
	return telegramOptions(req);
}

export async function POST(req: NextRequest) {
	try {
		const user = await mediaUser(req);
		return NextResponse.json(await startTelegramLink(user.id), { headers: telegramHeaders(req) });
	} catch (error) {
		return telegramError(req, error);
	}
}

function telegramError(req: NextRequest, error: unknown) {
	const known = error instanceof BudgetError;
	return NextResponse.json(
		{ error: { code: known ? error.code : 'internal_error', message: known ? error.message : 'Telegram request failed.' } },
		{ status: known ? error.status : 500, headers: telegramHeaders(req) },
	);
}
