import { NextRequest, NextResponse } from 'next/server';
import { BudgetError } from '@/lib/budget';
import { mediaUser } from '@/lib/mediaAuth';
import { confirmTelegramLink } from '@/lib/telegramDelivery';
import { telegramHeaders, telegramOptions } from '@/lib/telegramHttp';

export const dynamic = 'force-dynamic';

export function OPTIONS(req: NextRequest) {
	return telegramOptions(req);
}

export async function POST(req: NextRequest) {
	try {
		const user = await mediaUser(req);
		const body = await req.json().catch(() => undefined);
		const linkId = body && typeof body === 'object' && typeof body.linkId === 'string' ? body.linkId : '';
		return NextResponse.json(await confirmTelegramLink(user.id, linkId), { headers: telegramHeaders(req) });
	} catch (error) {
		const known = error instanceof BudgetError;
		return NextResponse.json(
			{ error: { code: known ? error.code : 'internal_error', message: known ? error.message : 'Telegram request failed.' } },
			{ status: known ? error.status : 500, headers: telegramHeaders(req) },
		);
	}
}
