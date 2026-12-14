import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import type { PlanId, TariffPlan } from './tariffs';
import { tariffPlan, YEAR_PERIODS } from './tariffs';
import {
	AMAZON_BONUS_KIND,
	AMAZON_BONUS_MODELS,
	amazonBonusEnabled,
	amazonBonusMicros,
	purchaseEffect,
	rollEffect,
	TARIFF_PERIOD_KIND,
	windowLimits,
} from './tariffPeriod';

const OPEN_ENDED = new Date('2099-01-01T00:00:00.000Z');

/** Opens or extends a plan. Month credit is `monthMicros` at the rate of this payment, never the whole year. */
export async function applyTariffPurchase(
	tx: Prisma.TransactionClient,
	userId: string,
	plan: TariffPlan,
	term: 'month' | 'year',
	invoiceId: string,
	monthMicros: number,
	now = new Date(),
) {
	const current = await tx.accountBudget.findUnique({ where: { userId } });
	const effect = purchaseEffect({
		planId: (current?.planId as PlanId | null) ?? null,
		paidUntil: current?.paidUntil ?? null,
		periodEndsAt: current?.periodEndsAt ?? null,
		periodInvoiceId: current?.periodInvoiceId ?? null,
	}, plan, term, invoiceId, now);
	const windows = effect.grantPeriod ? windowLimits(monthMicros) : null;
	await tx.accountBudget.upsert({
		where: { userId },
		create: {
			userId, enabled: true, balanceMicros: 0, validUntil: OPEN_ENDED,
			planId: effect.planId, paidUntil: effect.paidUntil, periodEndsAt: effect.periodEndsAt, periodInvoiceId: effect.periodInvoiceId,
			...(windows ? { ...windows, fiveHourRequestLimit: 1_000_000, weeklyRequestLimit: 1_000_000 } : {}),
		},
		update: {
			enabled: true, validUntil: OPEN_ENDED,
			planId: effect.planId, paidUntil: effect.paidUntil, periodEndsAt: effect.periodEndsAt, periodInvoiceId: effect.periodInvoiceId,
			...(windows ? { ...windows, fiveHourRequestLimit: 1_000_000, weeklyRequestLimit: 1_000_000 } : {}),
		},
	});
	if (!effect.grantPeriod) { return effect; }
	const limits = { fiveHourLimitMicros: monthMicros, weeklyLimitMicros: monthMicros };
	await tx.budgetWallet.upsert({
		where: { userId_kind: { userId, kind: TARIFF_PERIOD_KIND } },
		create: {
			userId, kind: TARIFF_PERIOD_KIND, models: [...plan.models],
			grantedMicros: monthMicros, balanceMicros: monthMicros, expiresAt: effect.periodEndsAt ?? now, ...limits,
		},
		update: {
			models: [...plan.models], grantedMicros: monthMicros, balanceMicros: monthMicros,
			expiresAt: effect.periodEndsAt ?? now, ...limits,
			fiveHourStartedAt: null, weeklyStartedAt: null, fiveHourUsedMicros: 0, weeklyUsedMicros: 0,
		},
	});
	await tx.budgetEntry.create({ data: {
		userId, key: `tariff:${invoiceId}`, kind: 'grant', amountMicros: monthMicros, externalId: invoiceId,
		note: `Тариф ${plan.id} · ${term}`,
	} });
	await grantAmazonBonus(tx, userId, monthMicros, plan.monthKopecks, effect.periodEndsAt ?? now);
	return effect;
}

export async function grantAmazonBonus(
	tx: Prisma.TransactionClient,
	userId: string,
	monthMicros: number,
	monthKopecks: number,
	expiresAt: Date,
) {
	if (!amazonBonusEnabled()) { return; }
	const amount = amazonBonusMicros(monthMicros, monthKopecks);
	if (amount <= 0) { return; }
	const limits = { fiveHourLimitMicros: amount, weeklyLimitMicros: amount };
	await tx.budgetWallet.upsert({
		where: { userId_kind: { userId, kind: AMAZON_BONUS_KIND } },
		create: {
			userId, kind: AMAZON_BONUS_KIND, models: [...AMAZON_BONUS_MODELS],
			grantedMicros: amount, balanceMicros: amount, expiresAt, ...limits,
		},
		update: {
			models: [...AMAZON_BONUS_MODELS], grantedMicros: amount, balanceMicros: amount, expiresAt, ...limits,
			fiveHourStartedAt: null, weeklyStartedAt: null, fiveHourUsedMicros: 0, weeklyUsedMicros: 0,
		},
	});
	await tx.budgetEntry.create({ data: {
		userId, key: `amazon-bonus:${userId}:${expiresAt.toISOString()}`, kind: 'grant', amountMicros: amount,
		note: 'Бонус Amazon',
	} });
}

/** Advances elapsed periods. Safe to call on the next request: one visit catches up a whole year. */
export async function rollTariffAccount(userId: string, now = new Date()) {
	await prisma.$transaction(async tx => {
		await tx.$queryRaw`SELECT "userId" FROM "AccountBudget" WHERE "userId" = ${userId} FOR UPDATE`;
		for (let step = 0; step < YEAR_PERIODS; step += 1) {
			const current = await tx.accountBudget.findUnique({ where: { userId } });
			if (!current?.planId || !current.periodEndsAt) { return; }
			const effect = rollEffect({
				planId: current.planId as PlanId,
				paidUntil: current.paidUntil,
				periodEndsAt: current.periodEndsAt,
				periodInvoiceId: current.periodInvoiceId,
			}, now);
			if (!effect) { return; }
			const plan = tariffPlan(current.planId);
			const wallet = await tx.budgetWallet.findUnique({ where: { userId_kind: { userId, kind: TARIFF_PERIOD_KIND } } });
			const monthMicros = wallet?.grantedMicros ?? 0;
			if (effect.burnSlider && wallet) {
				await tx.budgetWallet.update({ where: { id: wallet.id }, data: { balanceMicros: 0 } });
			}
			await tx.accountBudget.update({
				where: { userId },
				data: { periodEndsAt: effect.periodEndsAt, periodInvoiceId: effect.periodInvoiceId },
			});
			if (!effect.grantPeriod || !plan || !wallet || monthMicros <= 0 || !effect.periodEndsAt) { return; }
			await tx.budgetWallet.update({
				where: { id: wallet.id },
				data: {
					models: [...plan.models], grantedMicros: monthMicros, balanceMicros: monthMicros, expiresAt: effect.periodEndsAt,
					fiveHourLimitMicros: monthMicros, weeklyLimitMicros: monthMicros,
					fiveHourStartedAt: null, weeklyStartedAt: null, fiveHourUsedMicros: 0, weeklyUsedMicros: 0,
				},
			});
			await tx.budgetEntry.create({ data: {
				userId, key: `tariff-roll:${userId}:${effect.periodEndsAt.toISOString()}`, kind: 'grant', amountMicros: monthMicros,
				note: `Тариф ${plan.id} · следующий период`,
			} });
			await grantAmazonBonus(tx, userId, monthMicros, plan.monthKopecks, effect.periodEndsAt);
		}
	});
}
