import { Prisma } from '@prisma/client';
import prisma from './prisma';
import { staleReservationCutoff } from './budgetPolicy';
import { FREE_BEDROCK_PICKER_ID, freeBedrockConfig } from './freeBedrock';
import { utcDayKey } from './freeSteps';

const DAY_MS = 24 * 60 * 60 * 1000;
export const REVIEW_PAYMENT_STATUSES = ['AMOUNT_MISMATCH', 'PLAN_HIDDEN', 'PLAN_NOT_FOR_SALE'];
/** Columns hold UTC without a zone, so a bare date parameter would shift by the zone of the database session. */
function utc(date: Date): Prisma.Sql {
	return Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;
}

/** Refusals that stop a person who pays or has paid: the admin can lift them. */
const STOPPED = ['access_expired', 'insufficient_budget', 'weekly_limit', 'five_hour_limit'];

export function countPaymentsToReview(): Promise<number> {
	return prisma.paymentNotice.count({ where: { testMode: false, status: { in: REVIEW_PAYMENT_STATUSES } } }).catch(() => 0);
}

type Person = { userId: string; email: string };

/** Named people and payments behind the dashboard numbers. Each part fails on its own, so one bad query hides one list. */
export async function loadAttention(now = new Date()) {
	const failed: string[] = [];
	const part = <T,>(name: string, promise: Promise<T[]>): Promise<T[]> => promise.catch(() => { failed.push(name); return []; });
	const [stopped, expired, expiring, review, stale, payments, signups] = await Promise.all([
		// The latest refusal per person in a day, with how many times it happened. Money added since then settles it.
		part('отказы', prisma.$queryRaw<Array<Person & { reason: string; times: number; last: Date }>>`
			SELECT * FROM (
				SELECT DISTINCT ON (r."userId") r."userId", u."email", r."error" AS "reason", r."createdAt" AS "last",
					COUNT(*) OVER (PARTITION BY r."userId", r."error")::int AS "times"
				FROM "ModelRequest" r JOIN "User" u ON u."id" = r."userId"
				WHERE r."createdAt" >= ${utc(new Date(now.getTime() - DAY_MS))} AND r."error" IN (${Prisma.join(STOPPED)}) AND NOT u."isBanned"
					AND NOT EXISTS (SELECT 1 FROM "BudgetEntry" e WHERE e."userId" = r."userId" AND e."amountMicros" > 0 AND e."createdAt" > r."createdAt")
				ORDER BY r."userId", r."createdAt" DESC
			) latest ORDER BY "last" DESC LIMIT 12`),
		part('истёкший срок', prisma.$queryRaw<Array<Person & { balanceMicros: number; since: Date }>>`
			SELECT b."userId", u."email", b."balanceMicros", b."validUntil" AS "since"
			FROM "AccountBudget" b JOIN "User" u ON u."id" = b."userId"
			WHERE b."enabled" AND NOT u."isBanned" AND b."balanceMicros" >= 100000 AND b."validUntil" <= ${utc(now)} AND b."validUntil" > ${utc(new Date(now.getTime() - 14 * DAY_MS))}
				AND (b."paidUntil" IS NULL OR b."paidUntil" <= ${utc(now)})
			ORDER BY b."validUntil" DESC LIMIT 12`),
		part('тарифы', prisma.$queryRaw<Array<Person & { planId: string; until: Date }>>`
			SELECT b."userId", u."email", b."planId", b."paidUntil" AS "until"
			FROM "AccountBudget" b JOIN "User" u ON u."id" = b."userId"
			WHERE b."planId" IS NOT NULL AND b."paidUntil" > ${utc(now)} AND b."paidUntil" <= ${utc(new Date(now.getTime() + 7 * DAY_MS))}
			ORDER BY b."paidUntil" LIMIT 12`),
		part('платежи', paymentsWithEmail(Prisma.sql`p."status" IN (${Prisma.join(REVIEW_PAYMENT_STATUSES)}) AND NOT p."testMode"`, 12)),
		part('резервы', prisma.$queryRaw<Array<Person & { count: number }>>`
			SELECT r."userId", u."email", COUNT(*)::int AS "count"
			FROM "BudgetReservation" r JOIN "User" u ON u."id" = r."userId"
			WHERE r."status" = 'pending' AND r."createdAt" < ${utc(staleReservationCutoff(now))}
			GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 12`),
		part('последние платежи', paymentsWithEmail(Prisma.sql`p."status" IN ('PAID', 'REFUNDED') AND NOT p."testMode"`, 6)),
		part('новые пользователи', prisma.$queryRaw<Array<Person & { createdAt: Date; provider: string | null; requests: number }>>`
			SELECT u."id" AS "userId", u."email", u."createdAt", (SELECT i."provider" FROM "Identity" i WHERE i."userId" = u."id" ORDER BY i."createdAt" LIMIT 1) AS "provider",
				(SELECT COUNT(*)::int FROM "ModelRequest" r WHERE r."userId" = u."id") AS "requests"
			FROM (SELECT * FROM "User" ORDER BY "createdAt" DESC LIMIT 6) u ORDER BY u."createdAt" DESC`),
	]);
	return { failed, stopped, expired, expiring, review, stale, payments, signups };
}

export type PaymentRow = Person & { idAccount: string; accountNumber: string | null; idRate: string; status: string; amountKopecks: number; creditedMicros: number; testMode: boolean; at: Date };

export function paymentsWithEmail(where: Prisma.Sql, limit: number): Promise<PaymentRow[]> {
	return prisma.$queryRaw<PaymentRow[]>`
		SELECT p."userId", COALESCE(u."email", p."email", p."userId") AS "email", p."idAccount", p."accountNumber", p."idRate", p."status", p."amountKopecks",
			p."creditedMicros", p."testMode", COALESCE(p."dateOfPayment", p."createdAt") AS "at"
		FROM "PaymentNotice" p LEFT JOIN "User" u ON u."id" = p."userId" WHERE ${where} ORDER BY "at" DESC LIMIT ${limit}`;
}

export function topSpenders(since: Date) {
	return prisma.$queryRaw<Array<Person & { requests: number; providerMicros: number; chargedMicros: number }>>`
		SELECT l."userId", u."email", COUNT(*)::int AS "requests", COALESCE(SUM(l."providerCostMicros"), 0)::float8 AS "providerMicros", COALESCE(SUM(l."costMicros"), 0)::float8 AS "chargedMicros"
		FROM "UsageLog" l JOIN "User" u ON u."id" = l."userId" WHERE l."createdAt" >= ${utc(since)}
		GROUP BY 1, 2 HAVING SUM(l."providerCostMicros") > 0 ORDER BY 4 DESC LIMIT 6`.catch(() => []);
}

/** How much of the AWS credit giveaway is gone, against its caps. Null while it is off. */
export async function freeBedrockReport(now = new Date()) {
	const config = freeBedrockConfig();
	if (!config) { return null; }
	const [row] = await prisma.$queryRaw<Array<{ total: number; today: number; users: number }>>`
		SELECT COALESCE(SUM("providerCostMicros"), 0)::float8 AS "total",
			COALESCE(SUM("providerCostMicros") FILTER (WHERE "createdAt" >= ${utc(new Date(`${utcDayKey(now)}T00:00:00.000Z`))}), 0)::float8 AS "today",
			COUNT(DISTINCT "userId")::int AS "users"
		FROM "UsageLog" WHERE "requestedModel" = ${FREE_BEDROCK_PICKER_ID} AND "source" = 'bedrock'`.catch(() => [{ total: 0, today: 0, users: 0 }]);
	return { ...row, model: config.model, limits: config.limits };
}

export const USER_FILTERS = ['all', 'plan', 'balance', 'expired', 'free', 'banned'] as const;
export const USER_SORTS = ['new', 'active', 'spend', 'balance'] as const;
export type UserFilter = (typeof USER_FILTERS)[number];
export type UserSort = (typeof USER_SORTS)[number];
export const USERS_PER_PAGE = 50;

export type UserRow = {
	id: string; email: string; createdAt: Date; isBanned: boolean; providers: string | null; freeStepsToday: number; freeStepsDay: string | null; freeStepsTotal: number;
	proWaitlistAt: Date | null; planId: string | null; paidUntil: Date | null; balanceMicros: number | null; validUntil: Date | null; enabled: boolean | null;
	lastAt: Date | null; requests: number; providerMicros: number; chargedMicros: number;
};

/** One page of users. Everything is filtered and sorted in the database, so the list stays quick as accounts grow. */
export async function listUsers(input: { q: string; filter: UserFilter; sort: UserSort; page: number }, now = new Date()) {
	const plan = Prisma.sql`(b."planId" IS NOT NULL AND b."paidUntil" > ${utc(now)})`;
	const balance = Prisma.sql`(b."enabled" AND b."balanceMicros" > 0 AND b."validUntil" > ${utc(now)})`;
	const expired = Prisma.sql`(b."balanceMicros" > 0 AND b."validUntil" <= ${utc(now)} AND NOT COALESCE(${plan}, false))`;
	const conditions: Record<UserFilter, Prisma.Sql> = {
		all: Prisma.sql`true`, plan, balance, expired,
		free: Prisma.sql`NOT COALESCE(${plan}, false) AND NOT COALESCE(${balance}, false)`, banned: Prisma.sql`u."isBanned"`,
	};
	const orders: Record<UserSort, Prisma.Sql> = {
		new: Prisma.sql`u."createdAt" DESC`, active: Prisma.sql`last."at" DESC NULLS LAST`,
		spend: Prisma.sql`"providerMicros" DESC`, balance: Prisma.sql`b."balanceMicros" DESC NULLS LAST`,
	};
	const pattern = `%${input.q.trim().replace(/[\\%_]/g, char => `\\${char}`)}%`;
	const search = input.q.trim() ? Prisma.sql`(u."email" ILIKE ${pattern} OR u."id" ILIKE ${pattern} OR u."proWaitlistContact" ILIKE ${pattern})` : Prisma.sql`true`;
	const [rows, [counts]] = await Promise.all([
		prisma.$queryRaw<UserRow[]>`
			SELECT u."id", u."email", u."createdAt", u."isBanned", u."freeStepsToday", u."freeStepsDay", u."freeStepsTotal", u."proWaitlistAt",
				(SELECT string_agg(DISTINCT i."provider", ', ') FROM "Identity" i WHERE i."userId" = u."id") AS "providers",
				b."planId", b."paidUntil", b."balanceMicros", b."validUntil", b."enabled", last."at" AS "lastAt",
				COALESCE(s."requests", 0)::int AS "requests", COALESCE(s."provider", 0)::float8 AS "providerMicros", COALESCE(s."charged", 0)::float8 AS "chargedMicros"
			FROM "User" u
			LEFT JOIN "AccountBudget" b ON b."userId" = u."id"
			LEFT JOIN (SELECT "userId", COUNT(*) AS "requests", SUM("providerCostMicros") AS "provider", SUM("costMicros") AS "charged"
				FROM "UsageLog" WHERE "createdAt" >= ${utc(new Date(now.getTime() - 30 * DAY_MS))} GROUP BY 1) s ON s."userId" = u."id"
			LEFT JOIN LATERAL (SELECT r."createdAt" AS "at" FROM "ModelRequest" r WHERE r."userId" = u."id" ORDER BY r."createdAt" DESC LIMIT 1) last ON true
			WHERE ${search} AND ${conditions[input.filter]}
			ORDER BY ${orders[input.sort]}, u."createdAt" DESC, u."id"
			LIMIT ${USERS_PER_PAGE} OFFSET ${(input.page - 1) * USERS_PER_PAGE}`,
		prisma.$queryRaw<Array<Record<UserFilter, number>>>`
			SELECT ${Prisma.join(USER_FILTERS.map(name => Prisma.sql`COUNT(*) FILTER (WHERE ${conditions[name]})::int AS ${Prisma.raw(`"${name}"`)}`))}
			FROM "User" u LEFT JOIN "AccountBudget" b ON b."userId" = u."id" WHERE ${search}`,
	]);
	return { rows, counts };
}
