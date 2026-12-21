import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { CONTEST_PRIZE_KIND, CONTEST_PRIZE_MAX_MICROS, prizeGrant } from './contestPrizeLogic';
import { readAmazonBonusModelIds } from './amazonBonusModels';

export * from './contestPrizeLogic';

export function readContestPrize(userId: string) {
	return prisma.budgetWallet.findUnique({ where: { userId_kind: { userId, kind: CONTEST_PRIZE_KIND } } });
}

/** What the account payload shows: only a live prize with money left. */
export function contestPrizeState(wallet: { balanceMicros: number; grantedMicros: number; expiresAt: Date } | null, now = new Date()) {
	if (!wallet || wallet.balanceMicros <= 0 || now >= wallet.expiresAt) { return null; }
	return { leftMicros: wallet.balanceMicros, grantedMicros: wallet.grantedMicros, expiresAt: wallet.expiresAt.toISOString() };
}

/**
 * Credits a prize in one transaction. The ledger key makes a retried request a no-op.
 * An account without a budget gets one with no top-up money, so only the prize is spendable.
 */
export async function grantContestPrize(
	tx: Prisma.TransactionClient,
	userId: string,
	amountMicros: number,
	days: number,
	key: string,
	note: string,
	now = new Date(),
) {
	const entryKey = `prize:${key}`;
	const payloadHash = `${amountMicros}:${days}`;
	const existing = await tx.budgetEntry.findUnique({ where: { key: entryKey } });
	if (existing) {
		if (existing.userId !== userId || existing.payloadHash !== payloadHash) { throw new Error('idempotency_conflict'); }
		return tx.budgetWallet.findUniqueOrThrow({ where: { userId_kind: { userId, kind: CONTEST_PRIZE_KIND } } });
	}
	await tx.accountBudget.upsert({
		where: { userId },
		create: { userId, enabled: true, balanceMicros: 0, validUntil: now },
		update: {},
	});
	await tx.$queryRaw`SELECT "userId" FROM "AccountBudget" WHERE "userId" = ${userId} FOR UPDATE`;
	const current = await tx.budgetWallet.findUnique({ where: { userId_kind: { userId, kind: CONTEST_PRIZE_KIND } } });
	const next = prizeGrant(current, amountMicros, days, now);
	if (next.grantedMicros > CONTEST_PRIZE_MAX_MICROS) { throw new Error('balance_limit'); }
	const models = [...await readAmazonBonusModelIds()];
	// The prize has no 5-hour or weekly cap: the whole amount is usable at once.
	const limits = { fiveHourLimitMicros: CONTEST_PRIZE_MAX_MICROS, weeklyLimitMicros: CONTEST_PRIZE_MAX_MICROS };
	// A fresh prize (no wallet, or an expired one) starts its own usage record.
	const restart = !current || next.grantedMicros === amountMicros;
	const wallet = await tx.budgetWallet.upsert({
		where: { userId_kind: { userId, kind: CONTEST_PRIZE_KIND } },
		create: { userId, kind: CONTEST_PRIZE_KIND, models, ...next, ...limits },
		update: {
			models, ...next, ...limits,
			...(restart ? { fiveHourStartedAt: null, weeklyStartedAt: null, fiveHourUsedMicros: 0, weeklyUsedMicros: 0 } : {}),
		},
	});
	await tx.budgetEntry.create({ data: {
		userId, key: entryKey, kind: 'grant', amountMicros, payloadHash,
		note: `Приз конкурса · ${note} · до ${next.expiresAt.toISOString().slice(0, 10)}`,
	} });
	return wallet;
}
