import { resolvePaidProduct } from './tariffs';

export const DASHBOARD_TIME_ZONE = 'Asia/Yekaterinburg';
export const DASHBOARD_RANGE_OPTIONS = [7, 30, 90] as const;
export type DashboardDays = (typeof DASHBOARD_RANGE_OPTIONS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseDashboardDays(raw: string | string[] | undefined): DashboardDays {
	const value = Array.isArray(raw) ? raw[0] : raw;
	const parsed = Number(value);
	if (parsed === 7 || parsed === 30 || parsed === 90) {
		return parsed;
	}
	return 30;
}

/** Local YYYY-MM-DD key for a Date in the configured timezone. */
export function localDayKey(date: Date, timeZone = DASHBOARD_TIME_ZONE): string {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).formatToParts(date);
	const get = (type: string) => parts.find(part => part.type === type)?.value ?? '00';
	return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Continuous list of YYYY-MM-DD local day keys ending on `now`, oldest first. */
export function buildDayKeys(days: number, now = new Date(), timeZone = DASHBOARD_TIME_ZONE): string[] {
	const keys: string[] = [];
	const seen = new Set<string>();
	for (let offset = days - 1; offset >= 0; offset -= 1) {
		const key = localDayKey(new Date(now.getTime() - offset * DAY_MS), timeZone);
		if (!seen.has(key)) {
			seen.add(key);
			keys.push(key);
		}
	}
	return keys;
}

export function formatShortDay(isoDay: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
	if (!match) { return isoDay; }
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	return new Intl.DateTimeFormat('ru-RU', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
}

/**
 * Prompt tokens include cached tokens (see `usageCostMicros` in budgetPolicy.ts),
 * so cache hit rate is `cacheReadTokens / promptTokens`.
 */
export function computeCacheHitRate(cacheReadTokens: number, promptTokens: number): number | null {
	if (!Number.isFinite(promptTokens) || promptTokens <= 0) { return null; }
	const clamped = Math.min(Math.max(0, cacheReadTokens), promptTokens);
	return Math.round((clamped / promptTokens) * 1000) / 10;
}

/** Ratio of charged amount to provider cost (e.g. 3.0 means 3x / 200% markup). */
export function computeEffectiveMarkup(chargedMicros: number, providerMicros: number): number | null {
	if (!Number.isFinite(providerMicros) || providerMicros <= 0) { return null; }
	return Math.round((chargedMicros / providerMicros) * 100) / 100;
}

export function computeDeltaPercent(current: number, previous: number): number | null {
	if (!Number.isFinite(previous) || previous <= 0) { return null; }
	return Math.round(((current - previous) / previous) * 100);
}

export interface UtilizationBucket {
	label: string;
	count: number;
}

export interface PlanUtilizationSummary {
	activeSliders: number;
	averageUsedPercent: number | null;
	nearLimitCount: number;
	buckets: UtilizationBucket[];
}

export function bucketPlanUtilization(
	wallets: ReadonlyArray<{ grantedMicros: number; balanceMicros: number }>,
): PlanUtilizationSummary {
	const buckets: UtilizationBucket[] = [
		{ label: '0–25%', count: 0 },
		{ label: '25–50%', count: 0 },
		{ label: '50–80%', count: 0 },
		{ label: '80–100%', count: 0 },
	];
	let valid = 0;
	let sumPercent = 0;
	for (const wallet of wallets) {
		if (!Number.isFinite(wallet.grantedMicros) || wallet.grantedMicros <= 0) { continue; }
		const used = Math.min(wallet.grantedMicros, Math.max(0, wallet.grantedMicros - wallet.balanceMicros));
		const pct = (used / wallet.grantedMicros) * 100;
		valid += 1;
		sumPercent += pct;
		if (pct < 25) { buckets[0].count += 1; }
		else if (pct < 50) { buckets[1].count += 1; }
		else if (pct < 80) { buckets[2].count += 1; }
		else { buckets[3].count += 1; }
	}
	return {
		activeSliders: valid,
		averageUsedPercent: valid > 0 ? Math.round(sumPercent / valid) : null,
		nearLimitCount: buckets[3].count,
		buckets,
	};
}

export function classifyPaymentProduct(idRate: string, env: NodeJS.ProcessEnv = process.env): 'plan' | 'topup' | 'other' {
	const resolved = resolvePaidProduct(idRate, env);
	if (!resolved) { return 'other'; }
	return resolved.kind;
}

export function shortModelLabel(model: string): string {
	const slug = model.split('/').pop() ?? model;
	return slug
		.replace(/^us\.anthropic\./, '')
		.replace(/^stability\./, '')
		.replace(/-v\d+:\d+$/, '')
		.replace(/:free$/, ' (бесплатно)');
}
