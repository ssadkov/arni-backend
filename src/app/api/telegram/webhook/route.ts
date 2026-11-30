import { NextRequest, NextResponse } from 'next/server';
import { BudgetError } from '@/lib/budget';
import { acceptTelegramUpdate } from '@/lib/telegramDelivery';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
	try {
		const update = await req.json().catch(() => undefined);
		await acceptTelegramUpdate(req.headers.get('x-telegram-bot-api-secret-token'), update || {});
		return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (error) {
		const known = error instanceof BudgetError;
		return NextResponse.json(
			{ error: { code: known ? error.code : 'internal_error', message: known ? error.message : 'Telegram webhook failed.' } },
			{ status: known ? error.status : 500, headers: { 'Cache-Control': 'no-store' } },
		);
	}
}
