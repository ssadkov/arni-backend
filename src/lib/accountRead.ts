import type { AccountBudget, BudgetWallet, User } from '@prisma/client';
import prisma from '@/lib/prisma';
import { DEEPSEEK_BONUS_KIND, deepSeekBonusEnabled } from '@/lib/deepSeekBonus';

/*
 * The desktop app reads /api/account every 30 seconds per open window, so this
 * read is the bulk of the database load. Prisma Postgres bills every SQL
 * statement, and Prisma 5 runs one statement per `include`. The same read
 * through the ORM was four statements (user, identities, budget, bonus
 * wallet); this is one.
 *
 * Rows come back whole as JSON, so a column added to User, AccountBudget or
 * BudgetWallet reaches the callers without touching this query.
 */

// Prisma stores DateTime as `timestamp(3)` without a zone, in UTC; to_jsonb drops the zone.
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})?$/;

function reviveRow<T>(row: Record<string, unknown> | null): T | null {
	if (!row) { return null; }
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(row)) {
		const match = typeof value === 'string' ? TIMESTAMP.exec(value) : null;
		out[key] = match ? new Date(match[2] ? value as string : value + 'Z') : value;
	}
	return out as T;
}

type AccountRow = {
	user: Record<string, unknown>;
	providers: string[] | null;
	budget: Record<string, unknown> | null;
	wallet: Record<string, unknown> | null;
};

export async function readAccount(userId: string) {
	// NULL kind matches no wallet, which is what readDeepSeekBonus returns when the bonus is off.
	const walletKind = deepSeekBonusEnabled() ? DEEPSEEK_BONUS_KIND : null;
	const [row] = await prisma.$queryRaw<AccountRow[]>`
		SELECT to_jsonb(u) AS "user",
			(SELECT array_agg(DISTINCT i."provider") FROM "Identity" i
				WHERE i."userId" = u."id" AND i."provider" IN ('yandex', 'google', 'vk')) AS "providers",
			to_jsonb(b) AS "budget",
			to_jsonb(w) AS "wallet"
		FROM "User" u
		LEFT JOIN "AccountBudget" b ON b."userId" = u."id"
		LEFT JOIN "BudgetWallet" w ON w."userId" = u."id" AND w."kind" = ${walletKind}::text
		WHERE u."id" = ${userId}`;
	if (!row) { return null; }
	return {
		user: reviveRow<User>(row.user)!,
		providers: row.providers ?? [],
		budget: reviveRow<AccountBudget>(row.budget),
		wallet: reviveRow<BudgetWallet>(row.wallet),
	};
}

/** Cost total for the desktop status bar: ban check and aggregate in one statement instead of two. */
export async function readUsageSummary(userId: string, chatId: string | null) {
	const [row] = await prisma.$queryRaw<Array<{ isBanned: boolean; total: bigint | null; count: bigint; priced: bigint }>>`
		SELECT u."isBanned", SUM(l."costMicros")::int8 AS "total", COUNT(l."id") AS "count", COUNT(l."costMicros") AS "priced"
		FROM "User" u
		LEFT JOIN "UsageLog" l ON l."userId" = u."id" AND (${chatId}::text IS NULL OR l."chatId" = ${chatId}::text)
		WHERE u."id" = ${userId}
		GROUP BY u."isBanned"`;
	if (!row) { return null; }
	return {
		isBanned: row.isBanned,
		totalMicros: row.total === null ? null : Number(row.total),
		requestCount: Number(row.count),
		pricedRequests: Number(row.priced),
	};
}
