import { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { BudgetError, budgetSnapshot } from '@/lib/budget';
import { DEEPSEEK_BONUS_LEDGER, readDeepSeekBonus } from '@/lib/deepSeekBonus';
import { readAmazonBonusModelLabels } from '@/lib/amazonBonusModels';
import { billingRates, formatBillingRub } from '@/lib/billingCurrency';
import { checkoutConfigured } from '@/lib/billingPayment';
import { applyMarkup, markedPerMillion, markupTable, percentFromTable } from '@/lib/billingMarkup';
import { IMAGE_MODELS } from '@/lib/imageModels';
import { modelsAllowedForUser } from '@/lib/llm/bedrockAccess';
import { routerCatalog } from '@/lib/llm/openRouterCatalog';
import { nearAllowed, nearCatalog } from '@/lib/llm/near';
import { PAID_DEEPSEEK_MODEL } from '@/lib/llm/trialModel';
import { webJson, webOptions } from '@/lib/webCors';
import { webUser } from '@/lib/webSession';
import { LAUNCH_MARKUP_PERCENT, planAllowsModel, planMarkupPercent, planModelNames, plansForSale, planProductId, planRouterModels, tariffPlan, tariffsEnabled, type TariffPlan } from '@/lib/tariffs';
import { planState, rollTariffIfElapsed } from '@/lib/tariffAccount';
import { AMAZON_BONUS_KIND, TARIFF_PERIOD_KIND, amazonBonusEnabled, amazonBonusMicros } from '@/lib/tariffPeriod';

export const dynamic = 'force-dynamic';

/** Paid OpenRouter models billed from the account budget or plan period, at the active markup. Catalog failure leaves the other rows. */
async function openRouterTariffs(markups: Map<string, number>, rubRate: number | null, plan: TariffPlan | null) {
	try {
		const catalog = await routerCatalog();
		const open = tariffsEnabled();
		const saleModels = plansForSale();
		const modelIds = plan
			? [...new Set([PAID_DEEPSEEK_MODEL, ...planRouterModels(plan)])]
			: open
				? [...new Set([PAID_DEEPSEEK_MODEL, ...saleModels.flatMap(item => item.models).filter(id => id.includes('/'))])]
				: [PAID_DEEPSEEK_MODEL];
		const rows = [];
		for (const id of modelIds) {
			const row = catalog.find(model => model.id === id);
			const prompt = Number(row?.pricing?.prompt);
			const completion = Number(row?.pricing?.completion);
			if (!row || !Number.isFinite(prompt) || !Number.isFinite(completion)) { continue; }
			const percent = planMarkupPercent(plan, row.id)
				?? (open && saleModels.some(item => planAllowsModel(item, row.id))
					? LAUNCH_MARKUP_PERCENT
					: percentFromTable(markups, { source: 'openrouter', model: row.id }));
			const price = (perToken: number) => {
				const amount = Math.round(markedPerMillion(perToken * 1_000_000, percent) * 1_000_000);
				return { text: formatBillingRub(amount, rubRate), amount };
			};
			const input = price(prompt);
			const output = price(completion);
			rows.push({
				id: row.id, name: row.name, provider: 'OpenRouter',
				input: input.text, output: output.text, inputAmount: input.amount, outputAmount: output.amount,
			});
		}
		return rows;
	} catch (error) {
		console.error('OpenRouter tariff is unavailable:', error instanceof Error ? error.name : 'unknown');
		return [];
	}
}

export function OPTIONS(req: NextRequest) {
	return webOptions(req);
}

export async function GET(req: NextRequest) {
	try {
		const { user } = await webUser(req);
		const now = new Date();
		const [initialBudget, rates, markups, entries, usage, models, wallet] = await Promise.all([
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
				select: { id: true, model: true, createdAt: true, costMicros: true, walletMicros: true, promptTokens: true, completionTokens: true },
			}),
			modelsAllowedForUser(user.id),
			readDeepSeekBonus(user.id),
		]);
		const rolled = await rollTariffIfElapsed(user.id, initialBudget, now);
		const [budget, planWallets] = await Promise.all([
			rolled ? prisma.accountBudget.findUnique({ where: { userId: user.id } }) : Promise.resolve(initialBudget),
			prisma.budgetWallet.findMany({ where: { userId: user.id, kind: { in: [TARIFF_PERIOD_KIND, AMAZON_BONUS_KIND] } } }),
		]);
		const plan = budget?.planId ? tariffPlan(budget.planId) : null;
		const amazonActive = planWallets.some(item => item.kind === AMAZON_BONUS_KIND && item.balanceMicros > 0 && now < item.expiresAt);
		const amazonModels = plan && amazonActive ? await readAmazonBonusModelLabels(user.id) : undefined;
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
			...(nearAllowed(user.email) ? await nearCatalog() : []).map(model => {
				const percent = planMarkupPercent(plan, model.id) ?? percentFromTable(markups, { source: 'near', model: model.id });
				const input = tokenPrice(model.inputPerMillion, percent);
				const output = tokenPrice(model.outputPerMillion, percent);
				return { id: model.id, name: model.name, provider: 'NEAR AI', input: input.text, output: output.text, inputAmount: input.amount, outputAmount: output.amount };
			}),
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
			budget: budget ? budgetSnapshot(budget, now, wallet) : null,
			entries: entries.map(({ key, ...entry }) => ({ ...entry, bonus: key.startsWith(`${DEEPSEEK_BONUS_LEDGER}:`) })),
			usage, tariffs,
			// Plans are offered only while tariffs are on and a product exists; a bought plan is always shown.
			plansOpen: tariffsEnabled(),
			plans: tariffsEnabled() ? plansForSale().map(item => ({
				id: item.id, title: item.title, monthRub: item.monthKopecks / 100, yearRub: item.yearKopecks / 100,
				models: planModelNames(item, nearAllowed(user.email)),
				imageQualities: [...item.imageQualities],
				amazonBonusRub: amazonBonusEnabled() ? Math.round(amazonBonusMicros(item.monthKopecks / 100, item.monthKopecks)) : 0,
				month: Boolean(planProductId(item.id, 'month')), year: Boolean(planProductId(item.id, 'year')),
			})) : [],
			plan: plan && budget ? planState(plan, budget, planWallets, now, amazonModels, nearAllowed(user.email)) : null,
		});
	} catch (error) {
		const known = error instanceof BudgetError;
		return webJson(req, { error: known ? error.message : 'Не удалось открыть биллинг.' }, known ? error.status : 500);
	}
}
