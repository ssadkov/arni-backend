import prisma from './prisma';
import { billingRates } from './billingCurrency';
import { staleReservationCutoff } from './budgetPolicy';
import { deepSeekBonusReport } from './deepSeekBonus';
import { freeDailyStepLimit, utcDayKey } from './freeSteps';
import { AMAZON_BONUS_KIND, TARIFF_PERIOD_KIND } from './tariffPeriod';
import { TARIFF_PLANS, type PlanId } from './tariffs';
import {
	bucketPlanUtilization,
	buildDayKeys,
	classifyPaymentProduct,
	computeCacheHitRate,
	computeDeltaPercent,
	computeEffectiveMarkup,
	DASHBOARD_TIME_ZONE,
	formatShortDay,
	localDayKey,
	shortModelLabel,
	type DashboardDays,
	type PlanUtilizationSummary,
} from './adminDashboardLogic';

export {
	DASHBOARD_RANGE_OPTIONS,
	DASHBOARD_TIME_ZONE,
	parseDashboardDays,
	type DashboardDays,
	type PlanUtilizationSummary,
} from './adminDashboardLogic';

const DAY_MS = 24 * 60 * 60 * 1000;
const REVIEW_PAYMENT_STATUSES = ['AMOUNT_MISMATCH', 'PLAN_HIDDEN', 'PLAN_NOT_FOR_SALE'] as const;

export interface DailyFinancePoint {
	day: string;
	label: string;
	revenueRub: number;
	chargedRub: number;
	providerRub: number;
	openRouterRub: number;
	bedrockRub: number;
	/** NEAR, OpenAI and any later provider, so the stack adds up to providerRub. */
	otherRub: number;
}

export interface DailyActivityPoint {
	day: string;
	label: string;
	dauPaid: number;
	dauFree: number;
	dauWeb: number;
	dauArni: number;
	dauArniCode: number;
	dauOtherClient: number;
	signups: number;
}

export interface DailyReliabilityPoint {
	day: string;
	label: string;
	okDirect: number;
	okRouted: number;
	err4xx: number;
	err5xx: number;
	p95Ms: number;
}

export interface TopModelPoint {
	model: string;
	label: string;
	source: string;
	operation: string;
	requests: number;
	providerRub: number;
	chargedRub: number;
	providerMicros: number;
	chargedMicros: number;
	cacheHitRate: number | null;
	images: number;
}

export interface AdminDashboardData {
	days: DashboardDays;
	dbError: boolean;
	rubPerUsd: number | null;
	alerts: {
		paymentsNeedingReview: number;
		staleReservations: number;
		unpricedPaid7d: number;
		telegramErrors24h: number;
		errorRate24h: number | null;
		requests24h: number;
	};
	revenue: {
		netKopecks: number;
		grossKopecks: number;
		refundedKopecks: number;
		prevNetKopecks: number;
		deltaPercent: number | null;
		paidCount: number;
		refundCount: number;
		planKopecks: number;
		topupKopecks: number;
	};
	economics: {
		chargedMicros: number;
		bonusMicros: number;
		paidOutOfPocketMicros: number;
		providerMicros: number;
		prevProviderMicros: number;
		providerDeltaPercent: number | null;
		openRouterProviderMicros: number;
		bedrockProviderMicros: number;
		otherProviderMicros: number;
		effectiveMarkup: number | null;
		imageCount: number;
		requestCount: number;
	};
	users: {
		total: number;
		newInRange: number;
		prevNewInRange: number;
		newDeltaPercent: number | null;
		waitlistTotal: number;
		dau: number;
		wau: number;
		mau: number;
		activeInRange: number;
	};
	plans: {
		activeTotal: number;
		byPlan: Array<{ id: PlanId; title: string; count: number }>;
		expiringIn7d: number;
		topupHolders: number;
		totalTopupBalanceMicros: number;
		activePeriodBalanceMicros: number;
		utilization: PlanUtilizationSummary;
	};
	reliability: {
		requests7d: number;
		successRate7d: number | null;
		routedFallback7d: number;
		err5xx7d: number;
		p50Ms7d: number | null;
		p95Ms7d: number | null;
		cacheHitRate: number | null;
		promptTokens: number;
		completionTokens: number;
	};
	bonuses: {
		amazon: {
			accounts: number;
			grantedMicros: number;
			spentMicros: number;
			activeRemainingMicros: number;
			burnedMicros: number;
			awsProviderMicros: number;
			spendingAccounts: number;
		};
		deepSeek: {
			grantedMicros: number;
			spentMicros: number;
			remainingMicros: number;
			providerMicros: number;
			accounts: number;
			spendingAccounts: number;
		} | null;
		freeStepsToday: number;
		freeStepsTotal: number;
		freeDailyLimit: number;
	};
	series: {
		finance: DailyFinancePoint[];
		activity: DailyActivityPoint[];
		reliability: DailyReliabilityPoint[];
		topModels: TopModelPoint[];
	};
}

function microsToRub(micros: number, rubRate: number | null): number {
	const value = (micros / 1_000_000) * (rubRate ?? 1);
	return Math.round(value * 100) / 100;
}

type UsageSummaryRow = {
	chargedMicros: number;
	bonusMicros: number;
	providerMicros: number;
	openRouterProviderMicros: number;
	bedrockProviderMicros: number;
	otherProviderMicros: number;
	pricedChargedMicros: number;
	pricedProviderMicros: number;
	promptTokens: number;
	completionTokens: number;
	cacheReadTokens: number;
	cachePromptTokens: number;
	imageCount: number;
	requestCount: number;
};

type ActiveUsersRow = {
	dau: number;
	wau: number;
	mau: number;
	activeInRange: number;
};

type DailyUsageRow = {
	day: string;
	dauPaid: number;
	dauFree: number;
	dauWeb: number;
	dauArni: number;
	dauArniCode: number;
	dauOtherClient: number;
	chargedMicros: number;
	providerMicros: number;
	openRouterProviderMicros: number;
	bedrockProviderMicros: number;
};

type DailySignupRow = {
	day: string;
	signups: number;
};

type TopModelRow = {
	model: string;
	source: string;
	operation: string;
	requests: number;
	chargedMicros: number;
	providerMicros: number;
	promptTokens: number;
	cacheReadTokens: number;
	images: number;
};

type ReliabilitySummaryRow = {
	total: number;
	ok2xx: number;
	routedFallback: number;
	err4xx: number;
	err5xx: number;
	p50Ms: number | null;
	p95Ms: number | null;
};

type DailyReliabilityRow = {
	day: string;
	okDirect: number;
	okRouted: number;
	err4xx: number;
	err5xx: number;
	p95Ms: number;
};

type AmazonSpendRow = {
	spentMicros: number;
	spendingAccounts: number;
	providerMicros: number;
};

const EMPTY_USAGE_SUMMARY: UsageSummaryRow = {
	chargedMicros: 0,
	bonusMicros: 0,
	providerMicros: 0,
	openRouterProviderMicros: 0,
	bedrockProviderMicros: 0,
	otherProviderMicros: 0,
	pricedChargedMicros: 0,
	pricedProviderMicros: 0,
	promptTokens: 0,
	completionTokens: 0,
	cacheReadTokens: 0,
	cachePromptTokens: 0,
	imageCount: 0,
	requestCount: 0,
};

const EMPTY_RELIABILITY_SUMMARY: ReliabilitySummaryRow = {
	total: 0,
	ok2xx: 0,
	routedFallback: 0,
	err4xx: 0,
	err5xx: 0,
	p50Ms: null,
	p95Ms: null,
};

export async function loadAdminDashboard(days: DashboardDays, now = new Date()): Promise<AdminDashboardData> {
	const since = new Date(now.getTime() - days * DAY_MS);
	const prevSince = new Date(now.getTime() - days * 2 * DAY_MS);
	const since24h = new Date(now.getTime() - DAY_MS);
	const since7d = new Date(now.getTime() - 7 * DAY_MS);
	const since30d = new Date(now.getTime() - 30 * DAY_MS);
	const next7d = new Date(now.getTime() + 7 * DAY_MS);
	const staleCutoff = staleReservationCutoff(now);

	const ratesPromise = billingRates(now);
	const deepSeekPromise = deepSeekBonusReport().catch(() => null);
	let dbError = false;

	const safe = <T,>(promise: Promise<T>, fallback: T, markError = true): Promise<T> =>
		promise.catch(() => {
			if (markError) { dbError = true; }
			return fallback;
		});

	const [
		totalUsers,
		newInRange,
		prevNewInRange,
		waitlistUsers,
		waitlistEntries,
		freeTodayAgg,
		freeTotalAgg,
		paymentsNeedingReview,
		staleReservations,
		unpricedPaid7d,
		telegramErrors24h,
		payments,
		usageCurrentRows,
		usagePrevRows,
		activeUsersRows,
		dailyUsageRows,
		dailySignupRows,
		topModelRows,
		reliability24hRows,
		reliability7dRows,
		dailyReliabilityRows,
		activePlanRows,
		topupBalanceAgg,
		topupHolders,
		activePeriodWallets,
		amazonWalletAll,
		amazonWalletActive,
		amazonGrantedEntries,
		amazonSpendRows,
	] = await Promise.all([
		safe(prisma.user.count(), 0),
		safe(prisma.user.count({ where: { createdAt: { gte: since } } }), 0),
		safe(prisma.user.count({ where: { createdAt: { gte: prevSince, lt: since } } }), 0),
		safe(prisma.user.count({ where: { proWaitlistAt: { not: null } } }), 0),
		safe(prisma.waitlistEntry.count(), 0, false),
		safe(prisma.user.aggregate({ where: { freeStepsDay: utcDayKey(now) }, _sum: { freeStepsToday: true } }), { _sum: { freeStepsToday: 0 } }),
		safe(prisma.user.aggregate({ _sum: { freeStepsTotal: true } }), { _sum: { freeStepsTotal: 0 } }),
		safe(prisma.paymentNotice.count({
			where: { testMode: false, status: { in: [...REVIEW_PAYMENT_STATUSES] } },
		}), 0, false),
		safe(prisma.budgetReservation.count({
			where: { status: 'pending', createdAt: { lt: staleCutoff } },
		}), 0, false),
		safe(prisma.usageLog.count({
			where: {
				createdAt: { gte: since7d },
				costMicros: null,
				NOT: [{ model: { endsWith: ':free' } }, { accounting: 'legacy' }],
			},
		}), 0, false),
		safe(prisma.telegramDelivery.count({
			where: { createdAt: { gte: since24h }, errorCode: { not: null } },
		}), 0, false),
		safe(prisma.paymentNotice.findMany({
			where: {
				testMode: false,
				status: { in: ['PAID', 'REFUNDED'] },
				OR: [
					{ dateOfPayment: { gte: prevSince } },
					{ dateOfPayment: null, createdAt: { gte: prevSince } },
				],
			},
			select: { amountKopecks: true, status: true, idRate: true, dateOfPayment: true, createdAt: true },
		}), [], false),
		safe(prisma.$queryRaw<UsageSummaryRow[]>`
			SELECT
				COALESCE(SUM("costMicros"), 0)::float8 AS "chargedMicros",
				COALESCE(SUM("walletMicros"), 0)::float8 AS "bonusMicros",
				COALESCE(SUM("providerCostMicros"), 0)::float8 AS "providerMicros",
				COALESCE(SUM(CASE WHEN "source" = 'openrouter' OR ("source" IS NULL AND "model" LIKE '%/%') THEN COALESCE("providerCostMicros", 0) ELSE 0 END), 0)::float8 AS "openRouterProviderMicros",
				COALESCE(SUM(CASE WHEN "source" = 'bedrock' OR ("source" IS NULL AND "model" NOT LIKE '%/%') THEN COALESCE("providerCostMicros", 0) ELSE 0 END), 0)::float8 AS "bedrockProviderMicros",
				COALESCE(SUM(CASE WHEN "source" IS NOT NULL AND "source" NOT IN ('openrouter', 'bedrock') THEN COALESCE("providerCostMicros", 0) ELSE 0 END), 0)::float8 AS "otherProviderMicros",
				COALESCE(SUM(CASE WHEN "providerCostMicros" > 0 AND "costMicros" IS NOT NULL THEN "costMicros" ELSE 0 END), 0)::float8 AS "pricedChargedMicros",
				COALESCE(SUM(CASE WHEN "providerCostMicros" > 0 AND "costMicros" IS NOT NULL THEN "providerCostMicros" ELSE 0 END), 0)::float8 AS "pricedProviderMicros",
				COALESCE(SUM("promptTokens"), 0)::float8 AS "promptTokens",
				COALESCE(SUM("completionTokens"), 0)::float8 AS "completionTokens",
				COALESCE(SUM(CASE WHEN "operation" = 'chat' AND "promptTokens" > 0 THEN "cacheReadTokens" ELSE 0 END), 0)::float8 AS "cacheReadTokens",
				COALESCE(SUM(CASE WHEN "operation" = 'chat' AND "promptTokens" > 0 THEN "promptTokens" ELSE 0 END), 0)::float8 AS "cachePromptTokens",
				COALESCE(SUM("imageCount"), 0)::int AS "imageCount",
				COUNT(*)::int AS "requestCount"
			FROM "UsageLog"
			WHERE "createdAt" >= ${since}
		`, [EMPTY_USAGE_SUMMARY]),
		safe(prisma.$queryRaw<Array<{ providerMicros: number }>>`
			SELECT COALESCE(SUM("providerCostMicros"), 0)::float8 AS "providerMicros"
			FROM "UsageLog"
			WHERE "createdAt" >= ${prevSince} AND "createdAt" < ${since}
		`, [{ providerMicros: 0 }]),
		safe(prisma.$queryRaw<ActiveUsersRow[]>`
			SELECT
				COUNT(DISTINCT "userId") FILTER (WHERE "createdAt" >= ${since24h})::int AS "dau",
				COUNT(DISTINCT "userId") FILTER (WHERE "createdAt" >= ${since7d})::int AS "wau",
				COUNT(DISTINCT "userId") FILTER (WHERE "createdAt" >= ${since30d})::int AS "mau",
				COUNT(DISTINCT "userId") FILTER (WHERE "createdAt" >= ${since})::int AS "activeInRange"
			FROM "UsageLog"
			WHERE "createdAt" >= ${since < since30d ? since : since30d}
		`, [{ dau: 0, wau: 0, mau: 0, activeInRange: 0 }]),
		safe(prisma.$queryRaw<DailyUsageRow[]>`
			WITH per_user_day AS (
				SELECT
					to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${DASHBOARD_TIME_ZONE}, 'YYYY-MM-DD') AS day,
					"userId",
					BOOL_OR(COALESCE("costMicros", 0) > 0) AS is_paid,
					BOOL_OR("client" = 'web') AS used_web,
					BOOL_OR("client" = 'arni') AS used_arni,
					BOOL_OR("client" = 'arni-code') AS used_arni_code,
					BOOL_OR("client" IS NULL OR "client" NOT IN ('web', 'arni', 'arni-code')) AS used_other,
					COALESCE(SUM("costMicros"), 0)::float8 AS charged_micros,
					COALESCE(SUM("providerCostMicros"), 0)::float8 AS provider_micros,
					COALESCE(SUM(CASE WHEN "source" = 'openrouter' OR ("source" IS NULL AND "model" LIKE '%/%') THEN COALESCE("providerCostMicros", 0) ELSE 0 END), 0)::float8 AS or_micros,
					COALESCE(SUM(CASE WHEN "source" = 'bedrock' OR ("source" IS NULL AND "model" NOT LIKE '%/%') THEN COALESCE("providerCostMicros", 0) ELSE 0 END), 0)::float8 AS br_micros
				FROM "UsageLog"
				WHERE "createdAt" >= ${since}
				GROUP BY 1, 2
			)
			SELECT
				day,
				COUNT(*) FILTER (WHERE is_paid)::int AS "dauPaid",
				COUNT(*) FILTER (WHERE NOT is_paid)::int AS "dauFree",
				COUNT(*) FILTER (WHERE used_web)::int AS "dauWeb",
				COUNT(*) FILTER (WHERE used_arni)::int AS "dauArni",
				COUNT(*) FILTER (WHERE used_arni_code)::int AS "dauArniCode",
				COUNT(*) FILTER (WHERE used_other AND NOT used_web AND NOT used_arni AND NOT used_arni_code)::int AS "dauOtherClient",
				COALESCE(SUM(charged_micros), 0)::float8 AS "chargedMicros",
				COALESCE(SUM(provider_micros), 0)::float8 AS "providerMicros",
				COALESCE(SUM(or_micros), 0)::float8 AS "openRouterProviderMicros",
				COALESCE(SUM(br_micros), 0)::float8 AS "bedrockProviderMicros"
			FROM per_user_day
			GROUP BY 1
			ORDER BY 1 ASC
		`, []),
		safe(prisma.$queryRaw<DailySignupRow[]>`
			SELECT
				to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${DASHBOARD_TIME_ZONE}, 'YYYY-MM-DD') AS day,
				COUNT(*)::int AS "signups"
			FROM "User"
			WHERE "createdAt" >= ${since}
			GROUP BY 1
			ORDER BY 1 ASC
		`, []),
		safe(prisma.$queryRaw<TopModelRow[]>`
			SELECT
				"model",
				COALESCE(MAX("source"), CASE WHEN "model" LIKE '%/%' THEN 'openrouter' ELSE 'bedrock' END) AS "source",
				MAX("operation") AS "operation",
				COUNT(*)::int AS "requests",
				COALESCE(SUM("costMicros"), 0)::float8 AS "chargedMicros",
				COALESCE(SUM("providerCostMicros"), 0)::float8 AS "providerMicros",
				COALESCE(SUM("promptTokens"), 0)::float8 AS "promptTokens",
				COALESCE(SUM("cacheReadTokens"), 0)::float8 AS "cacheReadTokens",
				COALESCE(SUM("imageCount"), 0)::int AS "images"
			FROM "UsageLog"
			WHERE "createdAt" >= ${since}
			GROUP BY "model"
			ORDER BY COALESCE(SUM("providerCostMicros"), 0) DESC, COUNT(*) DESC
			LIMIT 8
		`, []),
		safe(prisma.$queryRaw<ReliabilitySummaryRow[]>`
			SELECT
				COUNT(*)::int AS "total",
				COUNT(*) FILTER (WHERE "statusCode" >= 200 AND "statusCode" < 300)::int AS "ok2xx",
				COUNT(*) FILTER (WHERE "statusCode" >= 200 AND "statusCode" < 300 AND "routedFrom" IS NOT NULL)::int AS "routedFallback",
				COUNT(*) FILTER (WHERE "statusCode" >= 400 AND "statusCode" < 500)::int AS "err4xx",
				COUNT(*) FILTER (WHERE "statusCode" >= 500)::int AS "err5xx",
				PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY "durationMs")::float8 AS "p50Ms",
				PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "durationMs")::float8 AS "p95Ms"
			FROM "ModelRequest"
			WHERE "createdAt" >= ${since24h}
		`, [EMPTY_RELIABILITY_SUMMARY], false),
		safe(prisma.$queryRaw<ReliabilitySummaryRow[]>`
			SELECT
				COUNT(*)::int AS "total",
				COUNT(*) FILTER (WHERE "statusCode" >= 200 AND "statusCode" < 300)::int AS "ok2xx",
				COUNT(*) FILTER (WHERE "statusCode" >= 200 AND "statusCode" < 300 AND "routedFrom" IS NOT NULL)::int AS "routedFallback",
				COUNT(*) FILTER (WHERE "statusCode" >= 400 AND "statusCode" < 500)::int AS "err4xx",
				COUNT(*) FILTER (WHERE "statusCode" >= 500)::int AS "err5xx",
				PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY "durationMs")::float8 AS "p50Ms",
				PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "durationMs")::float8 AS "p95Ms"
			FROM "ModelRequest"
			WHERE "createdAt" >= ${since7d}
		`, [EMPTY_RELIABILITY_SUMMARY], false),
		safe(prisma.$queryRaw<DailyReliabilityRow[]>`
			SELECT
				to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${DASHBOARD_TIME_ZONE}, 'YYYY-MM-DD') AS day,
				COUNT(*) FILTER (WHERE "statusCode" >= 200 AND "statusCode" < 300 AND "routedFrom" IS NULL)::int AS "okDirect",
				COUNT(*) FILTER (WHERE "statusCode" >= 200 AND "statusCode" < 300 AND "routedFrom" IS NOT NULL)::int AS "okRouted",
				COUNT(*) FILTER (WHERE "statusCode" >= 400 AND "statusCode" < 500)::int AS "err4xx",
				COUNT(*) FILTER (WHERE "statusCode" >= 500)::int AS "err5xx",
				COALESCE(ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "durationMs")), 0)::int AS "p95Ms"
			FROM "ModelRequest"
			WHERE "createdAt" >= ${since}
			GROUP BY 1
			ORDER BY 1 ASC
		`, [], false),
		safe(prisma.accountBudget.findMany({
			where: { planId: { not: null }, paidUntil: { gt: now } },
			select: { planId: true, paidUntil: true },
		}), [], false),
		safe(prisma.accountBudget.aggregate({
			where: { enabled: true, balanceMicros: { gt: 0 } },
			_sum: { balanceMicros: true },
		}), { _sum: { balanceMicros: 0 } }, false),
		safe(prisma.accountBudget.count({
			where: { enabled: true, balanceMicros: { gt: 0 } },
		}), 0, false),
		safe(prisma.budgetWallet.findMany({
			where: { kind: TARIFF_PERIOD_KIND, expiresAt: { gt: now }, grantedMicros: { gt: 0 } },
			select: { grantedMicros: true, balanceMicros: true },
		}), [], false),
		safe(prisma.budgetWallet.aggregate({
			where: { kind: AMAZON_BONUS_KIND },
			_count: true,
			_sum: { grantedMicros: true },
		}), { _count: 0, _sum: { grantedMicros: 0 } }, false),
		safe(prisma.budgetWallet.aggregate({
			where: { kind: AMAZON_BONUS_KIND, expiresAt: { gt: now } },
			_sum: { balanceMicros: true },
		}), { _sum: { balanceMicros: 0 } }, false),
		safe(prisma.budgetEntry.aggregate({
			where: { kind: 'grant', key: { startsWith: 'amazon-bonus:' } },
			_sum: { amountMicros: true },
		}), { _sum: { amountMicros: 0 } }, false),
		safe(prisma.$queryRaw<AmazonSpendRow[]>`
			SELECT
				COALESCE(SUM(l."walletMicros"), 0)::float8 AS "spentMicros",
				COUNT(DISTINCT l."userId")::int AS "spendingAccounts",
				COALESCE(SUM(ROUND(l."providerCostMicros"::numeric * l."walletMicros" / NULLIF(l."costMicros", 0))), 0)::float8 AS "providerMicros"
			FROM "UsageLog" l
			JOIN "BudgetReservation" r ON r."requestId" = l."requestId"
			JOIN "BudgetWallet" w ON w."id" = r."walletId"
			WHERE w."kind" = ${AMAZON_BONUS_KIND} AND l."walletMicros" > 0
		`, [{ spentMicros: 0, spendingAccounts: 0, providerMicros: 0 }], false),
	]);

	const [rates, deepSeek] = await Promise.all([ratesPromise, deepSeekPromise]);
	const rubPerUsd = rates.RUB;

	// Payments aggregation & daily revenue series
	let grossKopecks = 0;
	let refundedKopecks = 0;
	let prevGrossKopecks = 0;
	let prevRefundedKopecks = 0;
	let paidCount = 0;
	let refundCount = 0;
	let planKopecks = 0;
	let topupKopecks = 0;
	const revenueByDay = new Map<string, number>();

	for (const payment of payments) {
		const when = payment.dateOfPayment ?? payment.createdAt;
		const inCurrent = when >= since;
		const inPrev = when >= prevSince && when < since;
		if (!inCurrent && !inPrev) { continue; }
		if (payment.status === 'PAID') {
			if (inCurrent) {
				grossKopecks += payment.amountKopecks;
				paidCount += 1;
				const kind = classifyPaymentProduct(payment.idRate);
				if (kind === 'plan') { planKopecks += payment.amountKopecks; }
				else if (kind === 'topup') { topupKopecks += payment.amountKopecks; }
				const day = localDayKey(when);
				revenueByDay.set(day, (revenueByDay.get(day) ?? 0) + payment.amountKopecks);
			} else {
				prevGrossKopecks += payment.amountKopecks;
			}
		} else if (payment.status === 'REFUNDED') {
			if (inCurrent) {
				refundedKopecks += payment.amountKopecks;
				refundCount += 1;
			} else {
				prevRefundedKopecks += payment.amountKopecks;
			}
		}
	}

	const netKopecks = Math.max(0, grossKopecks - refundedKopecks);
	const prevNetKopecks = Math.max(0, prevGrossKopecks - prevRefundedKopecks);

	const usage = usageCurrentRows[0] ?? EMPTY_USAGE_SUMMARY;
	const prevProviderMicros = usagePrevRows[0]?.providerMicros ?? 0;
	const activeUsers = activeUsersRows[0] ?? { dau: 0, wau: 0, mau: 0, activeInRange: 0 };
	const rel24h = reliability24hRows[0] ?? EMPTY_RELIABILITY_SUMMARY;
	const rel7d = reliability7dRows[0] ?? EMPTY_RELIABILITY_SUMMARY;

	// Plan counts & expiring soon
	const planCounts = new Map<string, number>();
	let expiringIn7d = 0;
	for (const row of activePlanRows) {
		if (row.planId) {
			planCounts.set(row.planId, (planCounts.get(row.planId) ?? 0) + 1);
		}
		if (row.paidUntil && row.paidUntil <= next7d) {
			expiringIn7d += 1;
		}
	}
	const byPlan = TARIFF_PLANS.map(plan => ({
		id: plan.id,
		title: plan.title,
		count: planCounts.get(plan.id) ?? 0,
	}));

	const activePeriodBalanceMicros = activePeriodWallets.reduce((sum, item) => sum + Math.max(0, item.balanceMicros), 0);
	const utilization = bucketPlanUtilization(activePeriodWallets);

	// Amazon bonus accounting (entries capture all periods; wallet holds current active/expired balances)
	const amazonSpend = amazonSpendRows[0] ?? { spentMicros: 0, spendingAccounts: 0, providerMicros: 0 };
	const amazonGrantedFromEntries = amazonGrantedEntries._sum.amountMicros ?? 0;
	const amazonGrantedFromWallets = amazonWalletAll._sum.grantedMicros ?? 0;
	const amazonGrantedMicros = Math.max(amazonGrantedFromEntries, amazonGrantedFromWallets);
	const amazonActiveRemainingMicros = amazonWalletActive._sum.balanceMicros ?? 0;
	const amazonBurnedMicros = Math.max(0, amazonGrantedMicros - amazonSpend.spentMicros - amazonActiveRemainingMicros);

	// Assemble continuous daily series
	const dayKeys = buildDayKeys(days, now);
	const dailyUsageMap = new Map(dailyUsageRows.map(row => [row.day, row]));
	const dailySignupMap = new Map(dailySignupRows.map(row => [row.day, row.signups]));
	const dailyRelMap = new Map(dailyReliabilityRows.map(row => [row.day, row]));

	const financeSeries: DailyFinancePoint[] = dayKeys.map(day => {
		const item = dailyUsageMap.get(day);
		return {
			day,
			label: formatShortDay(day),
			revenueRub: Math.round(((revenueByDay.get(day) ?? 0) / 100) * 100) / 100,
			chargedRub: microsToRub(item?.chargedMicros ?? 0, rubPerUsd),
			providerRub: microsToRub(item?.providerMicros ?? 0, rubPerUsd),
			openRouterRub: microsToRub(item?.openRouterProviderMicros ?? 0, rubPerUsd),
			bedrockRub: microsToRub(item?.bedrockProviderMicros ?? 0, rubPerUsd),
			otherRub: microsToRub(Math.max(0, (item?.providerMicros ?? 0) - (item?.openRouterProviderMicros ?? 0) - (item?.bedrockProviderMicros ?? 0)), rubPerUsd),
		};
	});

	const activitySeries: DailyActivityPoint[] = dayKeys.map(day => {
		const item = dailyUsageMap.get(day);
		return {
			day,
			label: formatShortDay(day),
			dauPaid: item?.dauPaid ?? 0,
			dauFree: item?.dauFree ?? 0,
			dauWeb: item?.dauWeb ?? 0,
			dauArni: item?.dauArni ?? 0,
			dauArniCode: item?.dauArniCode ?? 0,
			dauOtherClient: item?.dauOtherClient ?? 0,
			signups: dailySignupMap.get(day) ?? 0,
		};
	});

	const reliabilitySeries: DailyReliabilityPoint[] = dayKeys.map(day => {
		const item = dailyRelMap.get(day);
		return {
			day,
			label: formatShortDay(day),
			okDirect: item?.okDirect ?? 0,
			okRouted: item?.okRouted ?? 0,
			err4xx: item?.err4xx ?? 0,
			err5xx: item?.err5xx ?? 0,
			p95Ms: item?.p95Ms ?? 0,
		};
	});

	const topModels: TopModelPoint[] = topModelRows.map(row => ({
		model: row.model,
		label: shortModelLabel(row.model),
		source: row.source,
		operation: row.operation,
		requests: row.requests,
		providerMicros: row.providerMicros,
		chargedMicros: row.chargedMicros,
		providerRub: microsToRub(row.providerMicros, rubPerUsd),
		chargedRub: microsToRub(row.chargedMicros, rubPerUsd),
		cacheHitRate: row.operation === 'chat' ? computeCacheHitRate(row.cacheReadTokens, row.promptTokens) : null,
		images: row.images,
	}));

	return {
		days,
		dbError,
		rubPerUsd,
		alerts: {
			paymentsNeedingReview,
			staleReservations,
			unpricedPaid7d,
			telegramErrors24h,
			errorRate24h: rel24h.total > 0 ? Math.round((rel24h.err5xx / rel24h.total) * 1000) / 10 : null,
			requests24h: rel24h.total,
		},
		revenue: {
			netKopecks,
			grossKopecks,
			refundedKopecks,
			prevNetKopecks,
			deltaPercent: computeDeltaPercent(netKopecks, prevNetKopecks),
			paidCount,
			refundCount,
			planKopecks,
			topupKopecks,
		},
		economics: {
			chargedMicros: usage.chargedMicros,
			bonusMicros: usage.bonusMicros,
			paidOutOfPocketMicros: Math.max(0, usage.chargedMicros - usage.bonusMicros),
			providerMicros: usage.providerMicros,
			prevProviderMicros,
			providerDeltaPercent: computeDeltaPercent(usage.providerMicros, prevProviderMicros),
			openRouterProviderMicros: usage.openRouterProviderMicros,
			bedrockProviderMicros: usage.bedrockProviderMicros,
			otherProviderMicros: usage.otherProviderMicros,
			effectiveMarkup: computeEffectiveMarkup(usage.pricedChargedMicros, usage.pricedProviderMicros),
			imageCount: usage.imageCount,
			requestCount: usage.requestCount,
		},
		users: {
			total: totalUsers,
			newInRange,
			prevNewInRange,
			newDeltaPercent: computeDeltaPercent(newInRange, prevNewInRange),
			waitlistTotal: waitlistUsers + waitlistEntries,
			dau: activeUsers.dau,
			wau: activeUsers.wau,
			mau: activeUsers.mau,
			activeInRange: activeUsers.activeInRange,
		},
		plans: {
			activeTotal: activePlanRows.length,
			byPlan,
			expiringIn7d,
			topupHolders,
			totalTopupBalanceMicros: topupBalanceAgg._sum.balanceMicros ?? 0,
			activePeriodBalanceMicros,
			utilization,
		},
		reliability: {
			requests7d: rel7d.total,
			successRate7d: rel7d.total > 0 ? Math.round((rel7d.ok2xx / rel7d.total) * 1000) / 10 : null,
			routedFallback7d: rel7d.routedFallback,
			err5xx7d: rel7d.err5xx,
			p50Ms7d: rel7d.p50Ms !== null ? Math.round(rel7d.p50Ms) : null,
			p95Ms7d: rel7d.p95Ms !== null ? Math.round(rel7d.p95Ms) : null,
			cacheHitRate: computeCacheHitRate(usage.cacheReadTokens, usage.cachePromptTokens),
			promptTokens: usage.promptTokens,
			completionTokens: usage.completionTokens,
		},
		bonuses: {
			amazon: {
				accounts: amazonWalletAll._count,
				grantedMicros: amazonGrantedMicros,
				spentMicros: amazonSpend.spentMicros,
				activeRemainingMicros: amazonActiveRemainingMicros,
				burnedMicros: amazonBurnedMicros,
				awsProviderMicros: amazonSpend.providerMicros,
				spendingAccounts: amazonSpend.spendingAccounts,
			},
			deepSeek,
			freeStepsToday: freeTodayAgg._sum.freeStepsToday ?? 0,
			freeStepsTotal: freeTotalAgg._sum.freeStepsTotal ?? 0,
			freeDailyLimit: freeDailyStepLimit(),
		},
		series: {
			finance: financeSeries,
			activity: activitySeries,
			reliability: reliabilitySeries,
			topModels,
		},
	};
}
