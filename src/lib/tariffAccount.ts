import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { readAmazonBonusModelIds } from './amazonBonusModels';
import type { PlanId, TariffPlan } from './tariffs';
import { PLAN_MODEL_LABELS, tariffPlan, YEAR_PERIODS } from './tariffs';
import {
	AMAZON_BONUS_KIND,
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
	// A new period gets fresh windows: spending before the purchase must not use up the plan's week.
	const windows = effect.grantPeriod ? {
		...windowLimits(monthMicros),
		fiveHourStartedAt: null, weeklyStartedAt: null, fiveHourUsedMicros: 0, weeklyUsedMicros: 0, fiveHourRequests: 0, weeklyRequests: 0,
	} : null;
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
	const bonusModels = [...await readAmazonBonusModelIds()];
	const limits = { fiveHourLimitMicros: amount, weeklyLimitMicros: amount };
	await tx.budgetWallet.upsert({
		where: { userId_kind: { userId, kind: AMAZON_BONUS_KIND } },
		create: {
			userId, kind: AMAZON_BONUS_KIND, models: bonusModels,
			grantedMicros: amount, balanceMicros: amount, expiresAt, ...limits,
		},
		update: {
			models: bonusModels, grantedMicros: amount, balanceMicros: amount, expiresAt, ...limits,
			fiveHourStartedAt: null, weeklyStartedAt: null, fiveHourUsedMicros: 0, weeklyUsedMicros: 0,
		},
	});
	await tx.budgetEntry.create({ data: {
		userId, key: `amazon-bonus:${userId}:${expiresAt.toISOString()}`, kind: 'grant', amountMicros: amount,
		note: 'Бонус Amazon',
	} });
}

export async function clearTariffPlan(
	tx: Prisma.TransactionClient,
	userId: string,
	note: string,
	key: string,
	now = new Date(),
) {
	await tx.budgetWallet.updateMany({
		where: { userId, kind: { in: [TARIFF_PERIOD_KIND, AMAZON_BONUS_KIND] } },
		data: { balanceMicros: 0 },
	});
	await tx.accountBudget.update({
		where: { userId },
		data: { planId: null, paidUntil: now, periodEndsAt: now, periodInvoiceId: null },
	});
	await tx.budgetEntry.create({
		data: { userId, key, kind: 'adjustment', amountMicros: 0, note },
	});
}

export type PlanWalletSnapshot = { kind: string; balanceMicros: number; grantedMicros: number; expiresAt: Date };

export type CurrentPlanState = {
	id: PlanId;
	title: string;
	active: boolean;
	models: string[];
	paidUntil: string | null;
	periodEndsAt: string | null;
	periodLeftMicros: number;
	periodGrantedMicros: number;
	amazonLeftMicros: number;
	amazonGrantedMicros: number;
	amazonModels?: string[];
};

/** What the buyer needs: which plan, whether it is active, until when it is paid, and what is left in this 30-day period. */
export function planState(
	plan: TariffPlan,
	budget: { paidUntil: Date | null; periodEndsAt: Date | null },
	wallets: PlanWalletSnapshot[],
	now = new Date(),
	amazonModels?: string[],
): CurrentPlanState {
	const live = (kind: string) => wallets.find(item => item.kind === kind && now < item.expiresAt) ?? null;
	const period = live(TARIFF_PERIOD_KIND);
	const amazon = live(AMAZON_BONUS_KIND);
	return {
		id: plan.id,
		title: plan.title,
		active: Boolean(budget.paidUntil && now < budget.paidUntil),
		models: plan.models.map(id => PLAN_MODEL_LABELS[id] || id),
		paidUntil: budget.paidUntil?.toISOString() ?? null,
		periodEndsAt: budget.periodEndsAt?.toISOString() ?? null,
		periodLeftMicros: period?.balanceMicros ?? 0,
		periodGrantedMicros: period?.grantedMicros ?? 0,
		amazonLeftMicros: amazon?.balanceMicros ?? 0,
		amazonGrantedMicros: amazon?.grantedMicros ?? 0,
		...(amazonModels?.length ? { amazonModels } : {}),
	};
}

/** Advances elapsed tariff periods only when the current period end has already passed. */
export async function rollTariffIfElapsed(
	userId: string,
	budget: { planId: string | null; periodEndsAt: Date | null } | null,
	now = new Date(),
): Promise<boolean> {
	if (!budget?.planId || !budget.periodEndsAt || budget.periodEndsAt > now) {
		return false;
	}
	await rollTariffAccount(userId, now);
	return true;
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
