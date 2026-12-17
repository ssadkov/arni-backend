import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { billingRates } from '@/lib/billingCurrency';
import prisma from '@/lib/prisma';
import { applyTariffPurchase, clearTariffPlan } from '@/lib/tariffAccount';
import { tariffPlan } from '@/lib/tariffs';

const FALLBACK_RUB_PER_USD = 83;

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
	const denied = requireAdmin(req);
	if (denied) { return denied; }
	const { id } = await context.params;
	let body: { key?: unknown; planId?: unknown; term?: unknown; limitsEnabled?: unknown; note?: unknown };
	try {
		body = await req.json();
	} catch {
		return NextResponse.json({ error: 'Некорректный запрос.' }, { status: 400 });
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return NextResponse.json({ error: 'Некорректный запрос.' }, { status: 400 });
	}
	const { key, planId, term, limitsEnabled, note } = body;
	if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(key)
		|| (planId !== null && planId !== 'entry' && planId !== 'main' && planId !== 'programmer')
		|| (planId !== null && term !== 'month' && term !== 'year')
		|| (limitsEnabled !== undefined && typeof limitsEnabled !== 'boolean')
		|| typeof note !== 'string' || !note.trim() || note.length > 300) {
		return NextResponse.json({ error: 'Проверьте тариф, срок и основание.' }, { status: 400 });
	}

	const trimmedNote = note.trim();
	if (planId === null) {
		const clearKey = `admin-plan-clear:${key}`;
		const result = await prisma.$transaction(async tx => {
			const user = await tx.user.findUnique({ where: { id }, select: { id: true } });
			if (!user) { return null; }
			const existing = await tx.budgetEntry.findUnique({ where: { key: clearKey } });
			if (existing) { return { ok: true as const, planId: null, title: null }; }
			const budget = await tx.accountBudget.findUnique({ where: { userId: id }, select: { userId: true } });
			if (budget) {
				await clearTariffPlan(tx, id, `${trimmedNote} · Тариф снят`, clearKey);
			}
			return { ok: true as const, planId: null, title: null };
		});
		if (!result) { return NextResponse.json({ error: 'Пользователь не найден.' }, { status: 404 }); }
		return NextResponse.json(result);
	}

	const plan = tariffPlan(planId);
	if (!plan) {
		return NextResponse.json({ error: 'Неизвестный тариф.' }, { status: 400 });
	}
	const rates = await billingRates();
	const rubRate = rates.RUB && rates.RUB > 0 ? rates.RUB : FALLBACK_RUB_PER_USD;
	const monthMicros = Math.round((plan.monthKopecks / 100) / rubRate * 1_000_000);
	const invoiceId = `admin-${key}`;
	const entryKey = `tariff:${invoiceId}`;

	const result = await prisma.$transaction(async tx => {
		const user = await tx.user.findUnique({ where: { id }, select: { id: true } });
		if (!user) { return null; }
		const existing = await tx.budgetEntry.findUnique({ where: { key: entryKey } });
		if (existing) {
			return { ok: true as const, planId: plan.id, title: plan.title };
		}
		await applyTariffPurchase(tx, id, plan, term as 'month' | 'year', invoiceId, monthMicros);
		if (typeof limitsEnabled === 'boolean') {
			await tx.accountBudget.update({ where: { userId: id }, data: { limitsEnabled } });
		}
		await tx.budgetEntry.update({
			where: { key: entryKey },
			data: { note: `${trimmedNote} · Тариф «${plan.title}» (${term === 'year' ? 'год' : '30 дней'})` },
		});
		return { ok: true as const, planId: plan.id, title: plan.title };
	});
	if (!result) {
		return NextResponse.json({ error: 'Пользователь не найден.' }, { status: 404 });
	}
	return NextResponse.json(result);
}
