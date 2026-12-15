import { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { BudgetError, budgetSnapshot } from '@/lib/budget';
import { DEEPSEEK_BONUS_LEDGER, readDeepSeekBonus } from '@/lib/deepSeekBonus';
import { billingRates, formatBillingRub } from '@/lib/billingCurrency';
import { checkoutConfigured } from '@/lib/billingPayment';
import { applyMarkup, markedPerMillion, markupTable, percentFromTable } from '@/lib/billingMarkup';
import { IMAGE_MODELS } from '@/lib/imageModels';
import { modelsAllowedForUser } from '@/lib/llm/bedrockAccess';
import { routerCatalog } from '@/lib/llm/openRouterCatalog';
import { PAID_DEEPSEEK_MODEL } from '@/lib/llm/trialModel';
import { webJson, webOptions } from '@/lib/webCors';
import { webUser } from '@/lib/webSession';
import { PLAN_MODEL_LABELS, planMarkupPercent, plansForSale, planProductId, tariffPlan, tariffsEnabled, type TariffPlan } from '@/lib/tariffs';
import { AMAZON_BONUS_KIND, TARIFF_PERIOD_KIND } from '@/lib/tariffPeriod';

export const dynamic = 'force-dynamic';

/** Paid DeepSeek is billed from the account budget at the OpenRouter price plus markup. Catalog failure leaves the other rows. */
async function openRouterTariffs(markups: Map<string, number>, rubRate: number | null, plan: TariffPlan | null) {
	try {
		const row = (await routerCatalog()).find(model => model.id === PAID_DEEPSEEK_MODEL);
		const prompt = Number(row?.pricing?.prompt);
		const completion = Number(row?.pricing?.completion);
		if (!row || !Number.isFinite(prompt) || !Number.isFinite(completion)) { return []; }
		const percent = planMarkupPercent(plan, row.id) ?? percentFromTable(markups, { source: 'openrouter', model: row.id });
		const price = (perToken: number) => {
			const amount = Math.round(markedPerMillion(perToken * 1_000_000, percent) * 1_000_000);
			return { text: formatBillingRub(amount, rubRate), amount };
		};
		const input = price(prompt);
		const output = price(completion);
		return [{
			id: row.id, name: row.name, provider: 'OpenRouter',
			input: input.text, output: output.text, inputAmount: input.amount, outputAmount: output.amount,
		}];
	} catch (error) {
		console.error('OpenRouter tariff is unavailable:', error instanceof Error ? error.name : 'unknown');
		return [];
	}
}

type PlanWallet = { kind: string; balanceMicros: number; grantedMicros: number; expiresAt: Date };

/** What the buyer needs: which plan, until when it is paid, and what is left in this 30-day period. */
function planState(plan: TariffPlan, budget: { paidUntil: Date | null; periodEndsAt: Date | null }, wallets: PlanWallet[]) {
	const now = new Date();
	const live = (kind: string) => wallets.find(item => item.kind === kind && now < item.expiresAt) ?? null;
	const period = live(TARIFF_PERIOD_KIND);
	const amazon = live(AMAZON_BONUS_KIND);
	return {
		id: plan.id, title: plan.title, models: plan.models.map(id => PLAN_MODEL_LABELS[id] || id),
		paidUntil: budget.paidUntil?.toISOString() ?? null, periodEndsAt: budget.periodEndsAt?.toISOString() ?? null,
		periodLeftMicros: period?.balanceMicros ?? 0, periodGrantedMicros: period?.grantedMicros ?? 0,
		amazonLeftMicros: amazon?.balanceMicros ?? 0,
	};
}

export function OPTIONS(req: NextRequest) {
	return webOptions(req);
}

export async function GET(req: NextRequest) {
	try {
		const { user } = await webUser(req);
		const [budget, rates, markups, entries, usage, models, wallet, planWallets] = await Promise.all([
			prisma.accountBudget.findUnique({ where: { userId: user.id } }),
			billingRates(),
			markupTable(),
			prisma.budgetEntry.findMany({
				where: { userId: user.id, kind: { in: ['grant', 'payment', 'payment_refund'] } },
				orderBy: { createdAt: 'desc' }, take: 30,
				select: { id: true, key: true, kind: true, amountMicros: true, rubKopecks: true, note: true, createdAt: true },
			}),
			prisma.usageLog.findMany({
				where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 30,
				select: { id: true, model: true, createdAt: true, costMicros: true, providerCostMicros: true, walletMicros: true, promptTokens: true, completionTokens: true },
			}),
			modelsAllowedForUser(user.id),
			readDeepSeekBonus(user.id),
			prisma.budgetWallet.findMany({ where: { userId: user.id, kind: { in: [TARIFF_PERIOD_KIND, AMAZON_BONUS_KIND] } } }),
		]);
		const plan = budget?.planId ? tariffPlan(budget.planId) : null;
		const tokenPrice = (perMillion: number, percent: number) => {
			const amount = Math.round(markedPerMillion(perMillion, percent) * 1_000_000);
			return { text: formatBillingRub(amount, rates.RUB), amount };
		};
		const tariffs = [
			...models.filter(model => model.inputPerMillion != null && model.outputPerMillion != null).map(model => {
				const percent = percentFromTable(markups, { source: 'bedrock', model: model.id });
				const input = tokenPrice(model.inputPerMillion!, percent);
				const output = tokenPrice(model.outputPerMillion!, percent);
				return { id: model.id, name: model.name, provider: 'Bedrock', input: input.text, output: output.text, inputAmount: input.amount, outputAmount: output.amount };
			}),
			...await openRouterTariffs(markups, rates.RUB, plan),
			...IMAGE_MODELS.map(model => {
				const percent = percentFromTable(markups, { source: 'bedrock', model: model.id, operation: 'image' });
				const amount = applyMarkup(model.costMicros, percent);
				return {
					id: model.id, name: model.name, provider: 'Изображения',
					input: null, output: formatBillingRub(amount, rates.RUB), inputAmount: null, outputAmount: amount,
				};
			}),
		];
		return webJson(req, {
			rates, checkoutReady: checkoutConfigured(),
			budget: budget ? budgetSnapshot(budget, new Date(), wallet) : null,
			entries: entries.map(({ key, ...entry }) => ({ ...entry, bonus: key.startsWith(`${DEEPSEEK_BONUS_LEDGER}:`) })),
			usage, tariffs,
			// Plans are offered only while tariffs are on and a product exists; a bought plan is always shown.
			plansOpen: tariffsEnabled(),
			plans: tariffsEnabled() ? plansForSale().map(item => ({
				id: item.id, title: item.title, monthRub: item.monthKopecks / 100, yearRub: item.yearKopecks / 100,
				models: item.models.map(id => PLAN_MODEL_LABELS[id] || id),
				month: Boolean(planProductId(item.id, 'month')), year: Boolean(planProductId(item.id, 'year')),
			})) : [],
			plan: plan && budget ? planState(plan, budget, planWallets) : null,
		});
	} catch (error) {
		const known = error instanceof BudgetError;
		return webJson(req, { error: known ? error.message : 'Не удалось открыть биллинг.' }, known ? error.status : 500);
	}
}
