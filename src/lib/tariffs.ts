import { NEAR_MODELS, nearModel } from './llm/near';
/** Personal plans for the January 2027 sale. Company seats are not in this build. */

export const PERIOD_DAYS = 30;
export const YEAR_PERIODS = 12;
export const PERIOD_MS = PERIOD_DAYS * 24 * 60 * 60 * 1000;

/** 15% of the period credit per 5 hours, 40% per 7 days. A sitting cannot spend the month. */
export const FIVE_HOUR_WINDOW_SHARE = 0.15;
export const WEEK_WINDOW_SHARE = 0.4;

/** Applied to new charges at launch. 200 means the user pays three times provider cost. */
export const LAUNCH_MARKUP_PERCENT = 200;

export const DEEPSEEK_MODEL = 'deepseek/deepseek-v4.1-flash-1214';
/**
 * Earlier DeepSeek ids. Clients, automations, bonus wallets and markup rows still hold them;
 * a request for one is served and billed as DEEPSEEK_MODEL.
 */
export const RETIRED_DEEPSEEK_MODELS: readonly string[] = ['deepseek/deepseek-v4.1-flash-1017'];

export function currentModelId(id: string): string {
	return RETIRED_DEEPSEEK_MODELS.includes(id) ? DEEPSEEK_MODEL : id;
}
export const LUNA_MODEL = 'openai/gpt-6-luna';
export const HAIKU_MODEL = 'anthropic/claude-haiku-5.5';
export const SONNET_MODEL = 'anthropic/claude-sonnet-5.5';
/** Same list price as Sonnet 5.5 (2026-12-23), so it is part of the main plan. */
export const SOL_MODEL = 'openai/gpt-6.2-sol';
export const KIMI_MODEL = 'moonshotai/kimi-k2.5';
export const OPUS_MODEL = 'anthropic/claude-opus-5.5';
export const TERRA_MODEL = 'openai/gpt-5.6-terra';

/** Not included in a plan. A paid account can spend a top-up on these. */
export const TOPUP_ONLY_MODELS = ['moonshotai/kimi-k3.1-pro'] as const;

const ENTRY_MODELS = [DEEPSEEK_MODEL, LUNA_MODEL, HAIKU_MODEL] as const;
const MAIN_MODELS = [...ENTRY_MODELS, SONNET_MODEL, SOL_MODEL, KIMI_MODEL] as const;
const PROGRAMMER_MODELS = [...MAIN_MODELS, OPUS_MODEL, TERRA_MODEL] as const;

export type PlanId = 'entry' | 'main' | 'programmer';
export type ImageQuality = 'medium' | 'high' | 'max';

export type TariffPlan = {
	id: PlanId;
	/** Name shown to buyers; matches the AutoOffice product names. */
	title: string;
	/** Month and year prices in kopecks. The period credit equals the month price. */
	monthKopecks: number;
	yearKopecks: number;
	forSale: boolean;
	models: readonly string[];
	/** Qualities the image tool may request. Omitted quality still means medium. */
	imageQualities: readonly ImageQuality[];
};

export const TARIFF_PLANS: readonly TariffPlan[] = [
	{
		id: 'entry',
		title: 'Старт',
		monthKopecks: 99_000,
		yearKopecks: 999_000,
		forSale: true,
		models: ENTRY_MODELS,
		imageQualities: ['medium'],
	},
	{
		id: 'main',
		title: 'Профи',
		monthKopecks: 299_000,
		// AutoOffice product 1721 is priced 29 990 ₽, in line with 9 990 ₽ for the entry year.
		yearKopecks: 2_999_000,
		forSale: true,
		models: MAIN_MODELS,
		imageQualities: ['medium', 'high', 'max'],
	},
	{
		id: 'programmer',
		title: 'Программист',
		monthKopecks: 999_000,
		yearKopecks: 9_990_000,
		forSale: false,
		models: PROGRAMMER_MODELS,
		imageQualities: ['medium', 'high', 'max'],
	},
];

/**
 * Plans stay hidden until launch: a plan payment is recorded for review instead of opening a period.
 * Set TARIFFS_ENABLED=true in the environment together with the BILLING_PRODUCT_* ids.
 */
export function tariffsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.TARIFFS_ENABLED === 'true';
}

/** Names for the plan cards; the picker shows the catalog's own names. */
export const PLAN_MODEL_LABELS: Record<string, string> = {
	[DEEPSEEK_MODEL]: 'DeepSeek V4.1 Flash', [LUNA_MODEL]: 'GPT-6 Luna', [HAIKU_MODEL]: 'Claude Haiku 5.5',
	[SONNET_MODEL]: 'Claude Sonnet 5.5', [SOL_MODEL]: 'GPT-6.2 Sol', [KIMI_MODEL]: 'Kimi K2.5', [OPUS_MODEL]: 'Claude Opus 5.5', [TERRA_MODEL]: 'GPT-5.6 Terra',
};

/**
 * A plan's own models are billed at the launch markup, from the period and from a top-up alike.
 * Everything else, and every account without a plan, keeps the markup table. Null means "use the table".
 */
export function planMarkupPercent(plan: TariffPlan | null, model: string): number | null {
	return plan && planAllowsModel(plan, model) ? LAUNCH_MARKUP_PERCENT : null;
}

export type PlanCheckout = `${PlanId}-${'month' | 'year'}`;

/** AutoOffice product id for a plan checkout, or '' when the product is not configured. */
export function planProductId(planId: PlanId, term: 'month' | 'year', env: NodeJS.ProcessEnv = process.env): string {
	const key = Object.entries(PLAN_PRODUCTS).find(([, spec]) => spec.planId === planId && spec.term === term)?.[0];
	return key ? (env[key] || '').trim() : '';
}

/** Paid OpenRouter models a plan holder can pick: the plan's own, then those paid from a top-up only. */
export function planRouterModels(plan: TariffPlan): string[] {
	return [...new Set([...plan.models, ...TOPUP_ONLY_MODELS])].filter(id => id.includes('/'));
}

export function tariffPlan(id: string): TariffPlan | null {
	return TARIFF_PLANS.find(plan => plan.id === id) ?? null;
}

export function plansForSale(): TariffPlan[] {
	return TARIFF_PLANS.filter(plan => plan.forSale);
}

/** Money windows for a period credit, in the same micro-units as the credit. */
export function periodWindows(periodMicros: number): { fiveHourMicros: number; weekMicros: number } {
	return {
		fiveHourMicros: Math.round(periodMicros * FIVE_HOUR_WINDOW_SHARE),
		weekMicros: Math.round(periodMicros * WEEK_WINDOW_SHARE),
	};
}

export function planAllowsModel(plan: TariffPlan, modelId: string): boolean {
	return plan.models.includes(modelId) || nearModel(modelId) != null;
}

/** Names for the plan cards. Every plan covers the NEAR models, but they are named only to accounts that can open them. */
export function planModelNames(plan: TariffPlan, nearOpen: boolean): string[] {
	return [...plan.models.map(id => PLAN_MODEL_LABELS[id] || id), ...(nearOpen ? NEAR_MODELS.map(model => model.name) : [])];
}

export function planAllowsImageQuality(plan: TariffPlan, quality: ImageQuality): boolean {
	return plan.imageQualities.includes(quality);
}

const PLAN_PRODUCTS: Record<string, { planId: PlanId; term: 'month' | 'year' }> = {
	BILLING_PRODUCT_ENTRY_MONTH: { planId: 'entry', term: 'month' },
	BILLING_PRODUCT_ENTRY_YEAR: { planId: 'entry', term: 'year' },
	BILLING_PRODUCT_MAIN_MONTH: { planId: 'main', term: 'month' },
	BILLING_PRODUCT_MAIN_YEAR: { planId: 'main', term: 'year' },
	BILLING_PRODUCT_PROGRAMMER_MONTH: { planId: 'programmer', term: 'month' },
	BILLING_PRODUCT_PROGRAMMER_YEAR: { planId: 'programmer', term: 'year' },
};

export type PaidProduct =
	| { kind: 'topup' }
	| { kind: 'plan'; plan: TariffPlan; term: 'month' | 'year' };

/** Top-up stays the legacy product id. Plan products are separate env ids and are not sold until set. */
export function resolvePaidProduct(id: string, env: NodeJS.ProcessEnv = process.env): PaidProduct | null {
	if (id && id === (env.BILLING_CHECKOUT_PRODUCT_TOPUP || '').trim()) { return { kind: 'topup' }; }
	for (const [key, spec] of Object.entries(PLAN_PRODUCTS)) {
		if (id && id === (env[key] || '').trim()) {
			const plan = tariffPlan(spec.planId);
			return plan ? { kind: 'plan', plan, term: spec.term } : null;
		}
	}
	return null;
}
