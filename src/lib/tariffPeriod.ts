import type { PlanId, TariffPlan } from './tariffs';
import { PERIOD_MS, YEAR_PERIODS, periodWindows, tariffPlan } from './tariffs';

export const TARIFF_PERIOD_KIND = 'tariff_period';
export const AMAZON_BONUS_KIND = 'amazon_bonus';
export const AMAZON_BONUS_SHARE = 0.5;
export const AMAZON_BONUS_CAP_KOPECKS = 500_000;
/** Bedrock models only: this balance is covered by AWS credits, not by OpenRouter. */
export const AMAZON_BONUS_MODELS = [
	'stability.stable-image-core-v1:1',
	'stability.sd3-5-large-v1:0',
	'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
] as const;

export function amazonBonusEnabled(): boolean {
	return process.env.AMAZON_BONUS_ENABLED !== 'false';
}

/** Half the month, and never more than 5 000 ₽ of the same credit the month was priced in. */
export function amazonBonusMicros(monthMicros: number, monthKopecks: number): number {
	const share = Math.min(AMAZON_BONUS_SHARE, AMAZON_BONUS_CAP_KOPECKS / monthKopecks);
	return Math.max(0, Math.round(monthMicros * share));
}

export type PeriodState = {
	planId: PlanId | null;
	paidUntil: Date | null;
	periodEndsAt: Date | null;
	periodInvoiceId: string | null;
};

export type PurchaseEffect = {
	planId: PlanId;
	paidUntil: Date;
	periodEndsAt: Date | null;
	periodInvoiceId: string | null;
	/** Drop whatever is left on the current slider before granting. */
	burnSlider: boolean;
	/** Open a slider for one month of credit. The caller converts the month price at the payment rate. */
	grantPeriod: boolean;
};

function add(date: Date, ms: number): Date {
	return new Date(date.getTime() + ms);
}

function duration(term: 'month' | 'year'): number {
	return term === 'year' ? PERIOD_MS * YEAR_PERIODS : PERIOD_MS;
}

/** Same plan bought during a live period only extends paidUntil. A new or switched plan opens one period. */
export function purchaseEffect(state: PeriodState, plan: TariffPlan, term: 'month' | 'year', invoiceId: string, now: Date): PurchaseEffect {
	const active = state.periodEndsAt != null && state.periodEndsAt > now;
	const same = state.planId === plan.id;
	if (same && active && state.periodEndsAt) {
		const base = state.paidUntil && state.paidUntil > now ? state.paidUntil : now;
		return {
			planId: plan.id,
			paidUntil: add(base, duration(term)),
			periodEndsAt: state.periodEndsAt,
			periodInvoiceId: state.periodInvoiceId,
			burnSlider: false,
			grantPeriod: false,
		};
	}
	const stacked = same && state.paidUntil && state.paidUntil > now ? state.paidUntil : now;
	return {
		planId: plan.id,
		paidUntil: add(stacked, duration(term)),
		periodEndsAt: add(now, PERIOD_MS),
		periodInvoiceId: invoiceId,
		burnSlider: state.periodEndsAt != null,
		grantPeriod: true,
	};
}

export type RollEffect = {
	burnSlider: boolean;
	grantPeriod: boolean;
	periodEndsAt: Date | null;
	periodInvoiceId: string | null;
};

/** Closes an elapsed period. Grants the next 30 days only when paidUntil still covers it. */
export function rollEffect(state: PeriodState, now: Date): RollEffect | null {
	if (!state.planId || !state.periodEndsAt || state.periodEndsAt > now) { return null; }
	const plan = tariffPlan(state.planId);
	const nextEnd = add(state.periodEndsAt, PERIOD_MS);
	const covered = plan && state.paidUntil != null && state.paidUntil >= nextEnd;
	return {
		burnSlider: true,
		grantPeriod: Boolean(covered),
		periodEndsAt: covered ? nextEnd : state.periodEndsAt,
		periodInvoiceId: covered ? state.periodInvoiceId : null,
	};
}

export function windowLimits(periodMicros: number) {
	const windows = periodWindows(periodMicros);
	return { fiveHourLimitMicros: windows.fiveHourMicros, weeklyLimitMicros: windows.weekMicros };
}

export type TariffRefund =
	| { action: 'stop' }
	| { action: 'shorten'; paidUntil: Date }
	| { action: 'record' };

/**
 * The invoice that opened the current period stops it. A later month of the same plan only shortens
 * paidUntil, and never before the current period ends. A refund of a plan that is no longer active
 * does not touch the replacement. Stopping also drops a same-plan extension stacked on that invoice.
 */
export function tariffRefundEffect(state: PeriodState, invoiceId: string, planId: PlanId, term: 'month' | 'year', now: Date): TariffRefund {
	if (state.periodInvoiceId === invoiceId) { return { action: 'stop' }; }
	if (state.planId === planId && state.paidUntil) {
		const shorten = term === 'year' ? PERIOD_MS * YEAR_PERIODS : PERIOD_MS;
		const floor = state.periodEndsAt && state.periodEndsAt > now ? state.periodEndsAt : now;
		return { action: 'shorten', paidUntil: new Date(Math.max(floor.getTime(), state.paidUntil.getTime() - shorten)) };
	}
	return { action: 'record' };
}
