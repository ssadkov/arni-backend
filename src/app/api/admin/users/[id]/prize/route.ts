import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import prisma from '@/lib/prisma';
import { CONTEST_PRIZE_MAX_DAYS, contestPrizeState, grantContestPrize } from '@/lib/contestPrize';

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
	const denied = requireAdmin(req);
	if (denied) { return denied; }
	const { id } = await context.params;
	let body: { key?: unknown; usd?: unknown; days?: unknown; note?: unknown };
	try {
		body = await req.json();
	} catch {
		return NextResponse.json({ error: 'Некорректный запрос.' }, { status: 400 });
	}
	const { key, usd, days, note } = body ?? {};
	if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(key)
		|| typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0 || usd > 1000
		|| typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > CONTEST_PRIZE_MAX_DAYS
		|| typeof note !== 'string' || !note.trim() || note.length > 300) {
		return NextResponse.json({ error: 'Проверьте сумму (до $1000), срок (1–366 дней) и основание.' }, { status: 400 });
	}
	const amountMicros = Math.round(usd * 1_000_000);
	try {
		const wallet = await prisma.$transaction(async tx => {
			const user = await tx.user.findUnique({ where: { id }, select: { id: true } });
			if (!user) { return null; }
			return grantContestPrize(tx, id, amountMicros, days, key, note.trim());
		});
		if (!wallet) { return NextResponse.json({ error: 'Пользователь не найден.' }, { status: 404 }); }
		return NextResponse.json({ ok: true, prize: contestPrizeState(wallet) });
	} catch (error) {
		const code = error instanceof Error ? error.message : '';
		const message = code === 'idempotency_conflict' ? 'Ключ начисления уже использован для другой операции.'
			: code === 'balance_limit' ? 'Слишком большой призовой баланс.'
			: 'Начисление не выполнено. Повторите с тем же ключом.';
		return NextResponse.json({ error: message }, { status: 409 });
	}
}
