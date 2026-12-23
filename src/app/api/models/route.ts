import { NextRequest, NextResponse } from 'next/server';
import { trafficByModel, WATCHED_FREE_MODELS } from '@/lib/openRouterStatus';
import { decryptJWT } from '@/lib/jwt';
import prisma from '@/lib/prisma';
import { modelIdForUser, modelsAllowedForUser } from '@/lib/llm/bedrockAccess';
import { FREE_MAX_OUTPUT_TOKENS, MANAGED_MAX_OUTPUT_TOKENS, managedModelMetadata } from '@/lib/llm/modelCapabilities';
import { routerCatalog, routerCacheMode, zeroPrice, type RouterModel } from '@/lib/llm/openRouterCatalog';
import { webCorsHeaders, webOptions } from '@/lib/webCors';
import { billingRates } from '@/lib/billingCurrency';
import { markedPerMillion, markupTable, percentFromTable } from '@/lib/billingMarkup';
import { geminiPickerAllowed, geminiPickerCatalog } from '@/lib/llm/gemini';
import { paidDeepSeekRow, TRIAL_MAX_OUTPUT_TOKENS, trialAllowed, trialCatalogRow } from '@/lib/llm/trialModel';
import { nearAllowed, nearCatalog, nearPickerRow } from '@/lib/llm/near';
import { readAmazonBonusModelIds } from '@/lib/amazonBonusModels';
import { readContestPrize } from '@/lib/contestPrize';
import { readDeepSeekBonus } from '@/lib/deepSeekBonus';
import { planAllowsModel, planMarkupPercent, planRouterModels, tariffPlan, type TariffPlan } from '@/lib/tariffs';
import { FREE_BEDROCK_PICKER_ID, freeBedrockOffer, hasPaidAccess } from '@/lib/freeBedrock';
import { AMAZON_BONUS_KIND } from '@/lib/tariffPeriod';
import { PAID_DEEPSEEK_MODEL } from '@/lib/llm/trialModel';
import { defaultFreeModelId, isRecommendedModel, pickBedrockModels, pickFreeModels } from '@/lib/modelPicker';

function outputLimit(model: RouterModel): number {
	const limit = zeroPrice(model) ? FREE_MAX_OUTPUT_TOKENS : MANAGED_MAX_OUTPUT_TOKENS;
	return Math.min(model.top_provider?.max_completion_tokens || limit, limit);
}

export function OPTIONS(req: NextRequest) {
	return webOptions(req);
}

export async function GET(req: NextRequest) {
	try {
		let managed = false;
		let bedrock: Record<string, unknown>[] = [];
		let gemini: Record<string, unknown>[] = [];
		let near: Record<string, unknown>[] = [];
		let trial = false;
		let bonus: { balanceMicros: number; expiresAt: string; kind?: 'deepseek' | 'amazon' } | null = null;
		let amazonBonus: { balanceMicros: number; grantedMicros: number; expiresAt: string; kind: 'amazon' | 'prize' } | null = null;
		let plan: TariffPlan | null = null;
		let giftUserId: string | null = null;
		let markups = new Map<string, number>();
		const auth = req.headers.get('authorization');
		if (auth?.startsWith('Bearer ')) {
			let userId: string;
			try { userId = (await decryptJWT(auth.slice(7))).userId; }
			catch { return NextResponse.json({ error: 'Invalid Token' }, { status: 401, headers: webCorsHeaders(req) }); }
			const user = await prisma.user.findUnique({ where: { id: userId }, include: { budget: true } });
			if (!user || user.isBanned) { return NextResponse.json({ error: 'Account is blocked' }, { status: 403, headers: webCorsHeaders(req) }); }
			managed = Boolean(user.budget);
			giftUserId = hasPaidAccess(user.budget) ? null : userId;
			// Google's free tier is offered to named accounts only (GEMINI_PICKER_EMAILS).
			if (geminiPickerAllowed(user.email)) { gemini = geminiPickerCatalog(FREE_MAX_OUTPUT_TOKENS); }
			// Paid DeepSeek test for named accounts only (DEEPSEEK_TRIAL_EMAILS).
			trial = trialAllowed(user.email);
			markups = managed || trial ? await markupTable() : markups;
			if (managed && nearAllowed(user.email)) {
				const nearPlan = user.budget?.planId ? tariffPlan(user.budget.planId) : null;
				near = (await nearCatalog()).map(row => nearPickerRow(row, planMarkupPercent(nearPlan, row.id) ?? percentFromTable(markups, { source: 'near', model: row.id })));
			}
			if (managed) {
				const now = new Date();
				const [wallet, planAmazonWallet, prizeWallet] = await Promise.all([
					user.budget?.enabled ? readDeepSeekBonus(userId) : Promise.resolve(null),
					user.budget?.enabled ? prisma.budgetWallet.findUnique({ where: { userId_kind: { userId, kind: AMAZON_BONUS_KIND } } }) : Promise.resolve(null),
					user.budget?.enabled ? readContestPrize(userId) : Promise.resolve(null),
				]);
				// A live contest prize pays for the same models first, so the picker shows it in place of the plan bonus.
				const prizeLive = prizeWallet && prizeWallet.balanceMicros > 0 && now < prizeWallet.expiresAt;
				const amazonWallet = prizeLive ? prizeWallet : planAmazonWallet;
				if (wallet && wallet.balanceMicros > 0 && now < wallet.expiresAt) {
					bonus = { balanceMicros: wallet.balanceMicros, expiresAt: wallet.expiresAt.toISOString(), kind: 'deepseek' };
				}
				const amazonBonusIds = amazonWallet && amazonWallet.balanceMicros > 0 && now < amazonWallet.expiresAt
					? await readAmazonBonusModelIds()
					: null;
				if (amazonWallet && amazonBonusIds) {
					amazonBonus = {
						balanceMicros: amazonWallet.balanceMicros,
						grantedMicros: amazonWallet.grantedMicros,
						expiresAt: amazonWallet.expiresAt.toISOString(),
						kind: prizeLive ? 'prize' : 'amazon',
					};
				}
				const allowed = await modelsAllowedForUser(userId);
				const selected = await modelIdForUser(userId, user.bedrockModelId);
				const priced = allowed.filter(model => model.inputPerMillion != null && model.outputPerMillion != null);
				// Paid models are Bedrock only (AWS credits); a short curated list keeps the picker readable.
				bedrock = pickBedrockModels(priced, selected).map(model => {
					const percent = percentFromTable(markups, { source: 'bedrock', model: model.id });
					const isAmazonBonus = Boolean(amazonBonus && amazonBonusIds?.has(model.id));
					return {
						// Never the default: a paid model is used only when the user picks it.
						id: model.id, name: model.name, arni_default: false, arni_recommended: isRecommendedModel(model.id),
						arni_provider: 'bedrock', supported_parameters: ['tools'], ...managedModelMetadata(model.id),
						...(isAmazonBonus ? { arni_bonus: amazonBonus } : {}),
						pricing: { prompt: String(markedPerMillion(model.inputPerMillion!, percent) / 1_000_000), completion: String(markedPerMillion(model.outputPerMillion!, percent) / 1_000_000) },
					};
				});
				// A plan holder sees what the plan pays for; other Bedrock models stay while the Amazon bonus covers them.
				plan = user.budget?.planId ? tariffPlan(user.budget.planId) : null;
				const planned = plan;
				if (planned) {
					bedrock = bedrock.filter(row => planAllowsModel(planned, String(row.id)) || Boolean(amazonBonusIds?.has(String(row.id))));
				}
			}
		}
		// A provider outage must not remove otherwise available Bedrock models.
		let router: RouterModel[];
		try { router = await routerCatalog(); }
		catch (error) { if (!bedrock.length) { throw error; } router = []; }
		// Paid OpenRouter models are not offered: Arni pays for them in cash, not AWS credits.
		const free = pickFreeModels(router.filter(model => zeroPrice(model)));
		// Every listed free model gets a light, so the picker can mark one that is down or refused.
		const [lights, rates] = await Promise.all([trafficByModel([...WATCHED_FREE_MODELS, ...free.map(model => model.id)]), billingRates()]);
		const defaultId = defaultFreeModelId(free.map(model => ({ id: model.id, light: lights.get(model.id) })));
		const models = free.map(model => ({
			...model, arni_provider: 'openrouter', arni_free: zeroPrice(model), arni_cache: routerCacheMode(model.id), arni_default: model.id === defaultId,
			top_provider: { ...model.top_provider, max_completion_tokens: outputLimit(model) },
			arni_traffic: lights.get(model.id), arni_recommended: isRecommendedModel(model.id),
		}));
		// Signed-in accounts without a plan or balance, while places last. Listed first, never the default.
		const gift = giftUserId ? await freeBedrockOffer(giftUserId) : null;
		const giftRows = gift ? [{
			...managedModelMetadata(gift.id), id: FREE_BEDROCK_PICKER_ID, name: `${gift.name} · до ${gift.limits.stepsPerDay} шагов в день`,
			arni_provider: 'bedrock', arni_free: true, arni_default: false, arni_recommended: true, arni_traffic: 'green',
			supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0', request: '0' },
		}] : [];
		const trialRow = trial && !bonus ? trialCatalogRow(router, TRIAL_MAX_OUTPUT_TOKENS) : null;
		// Paying accounts get DeepSeek from their budget, listed first among the paid models.
		const paidBase = managed ? paidDeepSeekRow(router, TRIAL_MAX_OUTPUT_TOKENS) : null;
		// The plan's own models are shown at the plan markup they are billed at.
		const percentFor = (id: string) => planMarkupPercent(plan, id) ?? percentFromTable(markups, { source: 'openrouter', model: id });
		const markedRate = (value: unknown, percent: number) => {
			const amount = Number(value);
			return Number.isFinite(amount) ? String(markedPerMillion(amount * 1_000_000, percent) / 1_000_000) : value;
		};
		const paidPercent = paidBase ? percentFor(String(paidBase.id)) : 0;
		const paidRow = paidBase?.pricing ? { ...paidBase, pricing: { ...paidBase.pricing, prompt: markedRate(paidBase.pricing.prompt, paidPercent), completion: markedRate(paidBase.pricing.completion, paidPercent) } } : paidBase;
		// Plan models are paid OpenRouter models: shown only to plan holders, at the marked-up price they are billed at.
		const planRows = plan ? planRouterModels(plan).filter(id => id !== PAID_DEEPSEEK_MODEL)
			.map(id => router.find(model => model.id === id))
			.filter((model): model is RouterModel => Boolean(model?.pricing))
			.map(model => {
				const percent = percentFor(model.id);
				return {
					...model, arni_provider: 'openrouter', arni_free: false, arni_default: false, arni_cache: routerCacheMode(model.id),
					arni_recommended: isRecommendedModel(model.id), top_provider: { ...model.top_provider, max_completion_tokens: outputLimit(model) },
					pricing: { ...model.pricing, prompt: markedRate(model.pricing!.prompt, percent), completion: markedRate(model.pricing!.completion, percent) },
				};
			}) : [];
		const bonusRow = paidRow && bonus ? {
			...paidRow,
			name: `${paidRow.name} · бонус $${(bonus.balanceMicros / 1_000_000).toFixed(2)} до ${new Date(bonus.expiresAt).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Almaty' })}`,
			arni_bonus: bonus,
		} : paidRow;
		return NextResponse.json({ arni_managed: managed, billingRates: rates, data: [...(trialRow ? [trialRow] : []), ...(bonusRow ? [bonusRow] : []), ...planRows, ...bedrock, ...near, ...giftRows, ...models, ...gemini] }, {
			headers: { 'Cache-Control': auth ? 'private, no-store' : 'public, s-maxage=60, stale-while-revalidate=300', ...webCorsHeaders(req) },
		});
	} catch (error) {
		console.error('Model catalog failed:', error instanceof Error ? error.name : 'unknown');
		return NextResponse.json({ error: 'Failed to load models' }, { status: 503, headers: webCorsHeaders(req) });
	}
}
