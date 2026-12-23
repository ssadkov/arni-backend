import type { AccountBudget, BudgetWallet, Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { costMicros, usageCostMicros, currentWindow, staleReservationCutoff, FIVE_HOURS_MS, WEEK_MS, MAX_CONCURRENT_RESERVATIONS, type OpenRouterResponseMetadata, type ReportedUsage } from './budgetPolicy';
import { isFreeRouterId } from './llm/freeModels.js';
import { applyMarkup } from './billingMarkup';
import { bonusSnapshot, bonusWindows, deepSeekBonusEnabled, DEEPSEEK_BONUS_KIND, DEEPSEEK_BONUS_LEDGER } from './deepSeekBonus';
import { readAmazonBonusModelIds } from './amazonBonusModels';
import { isNearId } from './llm/near';
import { PAID_DEEPSEEK_MODEL } from './llm/trialModel';
import { rollTariffAccount } from './tariffAccount';
import { AMAZON_BONUS_KIND, TARIFF_PERIOD_KIND } from './tariffPeriod';
import { CONTEST_PRIZE_KIND, pickBonusWallet, walletLedger } from './contestPrizeLogic';
import { currentModelId, planAllowsModel, tariffPlan, TOPUP_ONLY_MODELS } from './tariffs';

export class BudgetError extends Error {
	constructor(public readonly code: string, message: string, public readonly status = 429, public readonly resetsAt?: string) {
		super(message);
	}
}

export function budgetSnapshot(budget: AccountBudget, now = new Date(), wallet: BudgetWallet | null = null) {
	const window = (duration: number, startedAt: Date | null, usedMicros: number, requests: number, limitMicros: number, requestLimit: number) => {
		const current = currentWindow({ startedAt, usedMicros, requests }, duration, now);
		return { ...current, limitMicros, requestLimit, remainingMicros: Math.max(0, limitMicros - current.usedMicros),
			resetsAt: current.startedAt ? new Date(current.startedAt.getTime() + duration).toISOString() : null };
	};
	return {
		enabled: budget.enabled, limitsEnabled: budget.limitsEnabled !== false, currency: 'USD', balanceMicros: budget.balanceMicros,
		validUntil: budget.validUntil.toISOString(), expired: now >= budget.validUntil,
		fiveHour: window(FIVE_HOURS_MS, budget.fiveHourStartedAt, budget.fiveHourUsedMicros, budget.fiveHourRequests, budget.fiveHourLimitMicros, budget.fiveHourRequestLimit),
		weekly: window(WEEK_MS, budget.weeklyStartedAt, budget.weeklyUsedMicros, budget.weeklyRequests, budget.weeklyLimitMicros, budget.weeklyRequestLimit),
		bonus: wallet ? bonusSnapshot(wallet, now) : null,
	};
}

async function lockWallet(tx: Prisma.TransactionClient, id: string) {
	await tx.$queryRaw`SELECT "id" FROM "BudgetWallet" WHERE "id" = ${id} FOR UPDATE`;
	return tx.budgetWallet.findUniqueOrThrow({ where: { id } });
}

async function lockBudget(tx: Prisma.TransactionClient, userId: string) {
	await tx.$queryRaw`SELECT "userId" FROM "AccountBudget" WHERE "userId" = ${userId} FOR UPDATE`;
	return tx.accountBudget.findUniqueOrThrow({ where: { userId } });
}

export type ImageFunding = 'bonus' | 'period' | 'balance';
export type UsageMetadata = { requestId?: string; requestedModel?: string; operation?: 'chat' | 'image'; region?: string; unitPriceMicros?: number; imageCount?: number;
	chatId?: string; cacheReadPerMillion?: number; cacheWritePerMillion?: number; client?: string; markupPercent?: number;
	/** Not stored. bonus spends Amazon only, period spends the slider then top-up, balance is the legacy top-up. */
	imageFunding?: ImageFunding };
export async function reserveBudget(userId: string, model: string, source: string, reservedMicros: number, inputPerMillion: number, outputPerMillion: number, metadata: UsageMetadata = {}) {
	if (!Number.isSafeInteger(reservedMicros) || reservedMicros < 0 || reservedMicros > 1_000_000_000
		|| ![inputPerMillion, outputPerMillion].every(value => Number.isFinite(value) && value >= 0)) {
		throw new BudgetError('pricing_unavailable', 'Некорректный резерв API.', 503);
	}
	// A function killed mid-stream never settles its reservation; without this the user is locked out of paid models.
	await rollTariffAccount(userId);
	const stale = await prisma.budgetReservation.findMany({ where: { userId, status: 'pending', createdAt: { lt: staleReservationCutoff(new Date()) } }, select: { id: true } });
	for (const { id } of stale) {
		console.warn(`Settling stale budget reservation ${id}`);
		await settleBudget(id, null);
	}
	return prisma.$transaction(async tx => {
		const { imageFunding, ...storedMetadata } = metadata;
		const budget = await lockBudget(tx, userId);
		const now = new Date();
		const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
		if (user.isBanned) { throw new BudgetError('account_blocked', 'Аккаунт заблокирован.', 403); }
		if (!budget.enabled) {
			throw new BudgetError('access_expired', 'Срок доступа истёк. Пополните баланс в аккаунте.', 403);
		}
		const deepSeek = deepSeekBonusEnabled() && source === 'openrouter' && model === PAID_DEEPSEEK_MODEL && metadata.operation !== 'image';
		const amazon = imageFunding !== 'period' && imageFunding !== 'balance';
		let amazonEligible = false;
		let wallet: BudgetWallet | null = null;
		if (deepSeek) {
			const row = await tx.budgetWallet.findUnique({ where: { userId_kind: { userId, kind: DEEPSEEK_BONUS_KIND } }, select: { id: true } });
			wallet = row ? await lockWallet(tx, row.id) : null;
		} else if (amazon && source === 'bedrock') {
			// The contest prize and the plan's Amazon bonus cover the same models; one of them pays this step.
			const rows = await tx.budgetWallet.findMany({
				where: { userId, kind: { in: [CONTEST_PRIZE_KIND, AMAZON_BONUS_KIND] } },
				select: { id: true, balanceMicros: true, expiresAt: true },
				orderBy: { id: 'asc' },
			});
			const live = rows.filter(row => row.balanceMicros > 0 && now < row.expiresAt);
			if (live.length && (await readAmazonBonusModelIds()).has(model)) {
				amazonEligible = true;
				const locked: BudgetWallet[] = [];
				for (const row of live) { locked.push(await lockWallet(tx, row.id)); }
				const choice = pickBonusWallet(locked.map(item => {
					const itemWindows = bonusWindows(item, now);
					return { id: item.id, kind: item.kind,
						availableMicros: Math.min(item.balanceMicros, itemWindows.fiveHour.remainingMicros, itemWindows.weekly.remainingMicros) };
				}), reservedMicros);
				wallet = choice ? locked.find(item => item.id === choice.id) ?? null : null;
			}
		}
		const amazonFunded = wallet != null && (wallet.kind === AMAZON_BONUS_KIND || wallet.kind === CONTEST_PRIZE_KIND);
		const walletCoversModel = wallet ? (amazonFunded ? amazonEligible : wallet.models.some(id => currentModelId(id) === model)) : false;
		const windows = wallet && now < wallet.expiresAt && walletCoversModel ? bonusWindows(wallet, now) : null;
		const walletMicros = wallet && windows
			? Math.min(reservedMicros, wallet.balanceMicros, windows.fiveHour.remainingMicros, windows.weekly.remainingMicros) : 0;
		if (imageFunding === 'bonus' && walletMicros < reservedMicros) {
			throw new BudgetError('amazon_bonus_empty', 'Бонус Amazon не покрывает эту картинку. Выберите другую модель или дождитесь следующего периода.', 403);
		}
		const plan = budget.planId ? tariffPlan(budget.planId) : null;
		// NEAR models are in no plan: a plan holder pays for them from the top-up.
		const topupOnly = isNearId(model) || (TOPUP_ONLY_MODELS as readonly string[]).includes(model);
		const periodCandidate = plan && !topupOnly && (imageFunding === 'period' || (metadata.operation !== 'image' && planAllowsModel(plan, model)))
			? await tx.budgetWallet.findUnique({ where: { userId_kind: { userId, kind: TARIFF_PERIOD_KIND } }, select: { id: true } })
			: null;
		const periodWallet = periodCandidate ? await lockWallet(tx, periodCandidate.id) : null;
		const periodLive = periodWallet && now < periodWallet.expiresAt ? periodWallet : null;
		const periodMicros = periodLive ? Math.min(reservedMicros - walletMicros, periodLive.balanceMicros) : 0;
		const fromBalance = reservedMicros - walletMicros - periodMicros;
		if (plan && metadata.operation !== 'image' && !topupOnly && !planAllowsModel(plan, model) && fromBalance > 0) {
			throw source === 'bedrock'
				? new BudgetError('amazon_bonus_empty', 'Бонус Amazon закончился. Выберите модель вашего тарифа.', 403)
				: new BudgetError('model_not_in_plan', 'Эта модель не входит в тариф. Смените тариф или выберите модель из списка.', 403);
		}
		const usesBalance = fromBalance > 0 || (walletMicros === 0 && periodMicros === 0);
		if (usesBalance && now >= budget.validUntil) {
			throw new BudgetError('access_expired', 'Срок доступа истёк. Пополните баланс в аккаунте.', 403);
		}
		if (await tx.budgetReservation.count({ where: { userId, status: 'pending' } }) >= MAX_CONCURRENT_RESERVATIONS) {
			throw new BudgetError('request_in_progress', 'Уже выполняется несколько запросов. Дождитесь завершения одного из них.');
		}
		const snapshot = budgetSnapshot(budget, now);
		const paidDraw = fromBalance + periodMicros;
		if (budget.limitsEnabled !== false) {
			for (const [name, window] of [['five_hour_limit', snapshot.fiveHour], ['weekly_limit', snapshot.weekly]] as const) {
				const overRequests = !plan && window.requests >= window.requestLimit;
				if (overRequests || (paidDraw > 0 && window.usedMicros + paidDraw > window.limitMicros)) {
					throw new BudgetError(name, `Недостаточно лимита ${name === 'five_hour_limit' ? 'на 5 часов' : 'на неделю'} для этого запроса. Уменьшите контекст или дождитесь сброса.`, 429, window.resetsAt || undefined);
				}
			}
		}
		if (usesBalance && budget.balanceMicros < fromBalance) {
			throw new BudgetError('insufficient_budget', 'Недостаточно баланса для этого запроса. Пополните его в аккаунте.', 403);
		}
		const fiveHourStartedAt = snapshot.fiveHour.startedAt || now;
		const weeklyStartedAt = snapshot.weekly.startedAt || now;
		const reservation = await tx.budgetReservation.create({ data: {
			userId, model, source, reservedMicros, inputPerMillion, outputPerMillion, fiveHourStartedAt, weeklyStartedAt, ...storedMetadata,
			...(walletMicros > 0 && wallet && windows ? {
				walletId: wallet.id, walletMicros, walletFiveHourStartedAt: windows.fiveHour.startedAt || now, walletWeeklyStartedAt: windows.weekly.startedAt || now,
			} : {}),
			...(periodMicros > 0 && periodLive ? { periodWalletId: periodLive.id, periodMicros } : {}),
		} });
		await tx.accountBudget.update({ where: { userId }, data: {
			balanceMicros: { decrement: fromBalance }, fiveHourStartedAt, weeklyStartedAt,
			fiveHourUsedMicros: snapshot.fiveHour.usedMicros + paidDraw,
			weeklyUsedMicros: snapshot.weekly.usedMicros + paidDraw,
			fiveHourRequests: snapshot.fiveHour.requests + 1, weeklyRequests: snapshot.weekly.requests + 1,
		} });
		if (usesBalance) {
			await tx.budgetEntry.create({ data: { userId, key: `reserve:${reservation.id}`, kind: 'reserve', amountMicros: -fromBalance, note: model } });
		}
		if (walletMicros > 0 && wallet && windows) {
			await tx.budgetWallet.update({ where: { id: wallet.id }, data: {
				balanceMicros: { decrement: walletMicros },
				fiveHourStartedAt: reservation.walletFiveHourStartedAt,
				weeklyStartedAt: reservation.walletWeeklyStartedAt,
				fiveHourUsedMicros: windows.fiveHour.usedMicros + walletMicros,
				weeklyUsedMicros: windows.weekly.usedMicros + walletMicros,
			} });
			await tx.budgetEntry.create({ data: { userId, key: `reserve:${reservation.id}:wallet`, kind: 'reserve',
				amountMicros: -walletMicros, note: `${walletLedger(wallet.kind, DEEPSEEK_BONUS_LEDGER)}: ${model}` } });
		}
		if (periodMicros > 0 && periodLive) {
			await tx.budgetWallet.update({ where: { id: periodLive.id }, data: { balanceMicros: { decrement: periodMicros } } });
			await tx.budgetEntry.create({ data: { userId, key: `reserve:${reservation.id}:period`, kind: 'reserve',
				amountMicros: -periodMicros, note: `${TARIFF_PERIOD_KIND}: ${model}` } });
		}
		return reservation;
	});
}

/**
 * A confirmed upstream rejection is refunded. So is a Bedrock chat step that ended without usage (5xx, broken
 * stream, killed function): AWS has no lookup to learn its cost, and the reserve is many times a real step.
 * Its request still counts toward the windows. Other chat steps without usage are charged at
 * `metadata.promptEstimateMicros` (provider cost of the prompt before markup) when the caller has one,
 * otherwise at the reservation, like images without usage.
 */
export async function settleBudget(id: string, usage: ReportedUsage | null, rejected = false, servedModel?: string,
	metadata?: OpenRouterResponseMetadata & { providerLookup?: boolean; promptEstimateMicros?: number }) {
	return prisma.$transaction(async tx => {
		const initial = await tx.budgetReservation.findUniqueOrThrow({ where: { id } });
		const budget = await lockBudget(tx, initial.userId);
		const reservation = await tx.budgetReservation.findUniqueOrThrow({ where: { id } });
		if (reservation.status !== 'pending') { return; }
		// The feature flag only gates new reserves, so disabling it cannot strand funds.
		const wallet = reservation.walletId ? await lockWallet(tx, reservation.walletId) : null;
		// Free-model fallback preserves the zero tariff while recording the model that served it.
		const billedModel = reservation.source === 'openrouter' && isFreeRouterId(reservation.model) && servedModel && isFreeRouterId(servedModel)
			? servedModel : reservation.model;
		const percent = reservation.markupPercent || 0;
		const catalog = usage ? usageCostMicros(usage, reservation.inputPerMillion, reservation.outputPerMillion,
			reservation.cacheReadPerMillion ?? reservation.inputPerMillion, reservation.cacheWritePerMillion ?? reservation.inputPerMillion) : null;
		// Provider cost stays unmarked. The reserve already includes the markup frozen on this row.
		const interrupted = !rejected && !usage && reservation.source === 'bedrock' && reservation.operation !== 'image';
		// An answer that ended without usage is charged for its prompt, never above the reservation.
		const promptEstimate = metadata?.promptEstimateMicros;
		const estimate = !usage && !rejected && !interrupted && reservation.operation !== 'image' && promptEstimate !== undefined
			? Math.min(promptEstimate, percent <= 0 ? reservation.reservedMicros : Math.floor(reservation.reservedMicros * 100 / (100 + percent))) : undefined;
		const providerActual = rejected || interrupted ? 0
			: reservation.operation === 'image' ? (reservation.unitPriceMicros ?? reservation.reservedMicros)
			: usage?.cost !== undefined && reservation.source === 'openrouter' ? costMicros(1, 0, usage.cost * 1_000_000, 0)
			: catalog ?? estimate ?? (percent <= 0 ? reservation.reservedMicros : Math.round(reservation.reservedMicros * 100 / (100 + percent)));
		const actual = !rejected && !interrupted && reservation.operation !== 'image' && !usage
			? estimate !== undefined ? Math.min(reservation.reservedMicros, applyMarkup(estimate, percent)) : reservation.reservedMicros
			: applyMarkup(providerActual, percent);
		const walletActual = Math.min(actual, reservation.walletMicros);
		const periodWallet = reservation.periodWalletId ? await lockWallet(tx, reservation.periodWalletId) : null;
		const periodActual = Math.min(Math.max(0, actual - walletActual), reservation.periodMicros);
		const balanceReserved = reservation.reservedMicros - reservation.walletMicros - reservation.periodMicros;
		// A bonus-only request never authorized a debit from the main balance.
		const balanceActual = balanceReserved === 0 ? 0 : actual - walletActual - periodActual;
		// What the user paid from any source, plan period included: the expense list and chat totals read this.
		const charged = walletActual + periodActual + balanceActual;
		const refund = balanceReserved - balanceActual;
		const walletRefund = reservation.walletMicros - walletActual;
		const periodRefund = reservation.periodMicros - periodActual;
		// What AWS billed for an interrupted step is unknown, which is not the same as free.
		const providerRecorded = interrupted ? null : providerActual;
		if (interrupted) { console.warn('Bedrock step without usage refunded', JSON.stringify({ requestId: reservation.requestId, model: reservation.model, reservedMicros: reservation.reservedMicros })); }
		const status = rejected || interrupted ? 'refunded' : usage && (reservation.source !== 'openrouter' || usage.cost !== undefined) ? 'reported' : 'estimated';
		const cacheUsage = { cacheReadTokens: usage?.prompt_tokens_details?.cached_tokens || 0,
			cacheWriteTokens: usage?.prompt_tokens_details?.cache_creation_input_tokens || 0 };
		await tx.budgetReservation.update({ where: { id }, data: { model: billedModel, status, costMicros: charged, providerCostMicros: providerRecorded, promptTokens: usage?.prompt_tokens, completionTokens: usage?.completion_tokens, ...cacheUsage } });
		if (wallet && walletRefund > 0 && new Date() < wallet.expiresAt) {
			await tx.budgetWallet.update({ where: { id: wallet.id }, data: {
				balanceMicros: { increment: walletRefund },
				...(wallet.fiveHourStartedAt?.getTime() === reservation.walletFiveHourStartedAt?.getTime() ? { fiveHourUsedMicros: { decrement: walletRefund } } : {}),
				...(wallet.weeklyStartedAt?.getTime() === reservation.walletWeeklyStartedAt?.getTime() ? { weeklyUsedMicros: { decrement: walletRefund } } : {}),
			} });
			await tx.budgetEntry.create({ data: { userId: budget.userId, key: `settle:${id}:wallet`, kind: 'refund',
				amountMicros: walletRefund, note: `${walletLedger(wallet.kind, DEEPSEEK_BONUS_LEDGER)}: ${status}: ${reservation.model}` } });
		}
		if (periodWallet && periodRefund > 0 && new Date() < periodWallet.expiresAt) {
			await tx.budgetWallet.update({ where: { id: periodWallet.id }, data: { balanceMicros: { increment: periodRefund } } });
			await tx.budgetEntry.create({ data: { userId: budget.userId, key: `settle:${id}:period`, kind: 'refund',
				amountMicros: periodRefund, note: `${TARIFF_PERIOD_KIND}: ${status}: ${reservation.model}` } });
		}
		const windowRefund = refund + (periodWallet && new Date() < periodWallet.expiresAt ? periodRefund : 0);
		await tx.accountBudget.update({ where: { userId: budget.userId }, data: {
			balanceMicros: { increment: refund },
			...(budget.fiveHourStartedAt?.getTime() === reservation.fiveHourStartedAt.getTime() ? {
				fiveHourUsedMicros: { decrement: windowRefund }, ...(rejected ? { fiveHourRequests: { decrement: 1 } } : {}),
			} : {}),
			...(budget.weeklyStartedAt?.getTime() === reservation.weeklyStartedAt.getTime() ? {
				weeklyUsedMicros: { decrement: windowRefund }, ...(rejected ? { weeklyRequests: { decrement: 1 } } : {}),
			} : {}),
		} });
		if (refund !== 0) {
			await tx.budgetEntry.create({ data: { userId: budget.userId, key: `settle:${id}`, kind: refund > 0 ? 'refund' : 'adjustment', amountMicros: refund, note: `${status}: ${reservation.model}` } });
		}
		if (!rejected) {
			await tx.usageLog.create({ data: { userId: budget.userId, model: billedModel, source: reservation.source, client: reservation.client,
				promptTokens: usage?.prompt_tokens || 0, completionTokens: usage?.completion_tokens || 0, costMicros: charged, providerCostMicros: providerRecorded,
				markupPercent: percent, walletMicros: walletActual, accounting: status,
				costBasis: metadata?.providerLookup ? 'provider_lookup' : interrupted ? 'interrupted' : !usage ? estimate !== undefined ? 'prompt_estimate' : 'reservation' : reservation.source === 'openrouter' && usage.cost !== undefined ? 'provider' : 'catalog',
				requestId: reservation.requestId, requestedModel: reservation.requestedModel, operation: reservation.operation,
				region: usage?.host ?? metadata?.host ?? reservation.region,
				generationId: metadata?.generationId, finishReason: metadata?.finishReason, streamError: metadata?.streamError,
				inputPerMillion: reservation.inputPerMillion, outputPerMillion: reservation.outputPerMillion,
				...cacheUsage, cacheReadPerMillion: reservation.cacheReadPerMillion, cacheWritePerMillion: reservation.cacheWritePerMillion, chatId: reservation.chatId,
				unitPriceMicros: reservation.unitPriceMicros, imageCount: reservation.imageCount } });
		}
	});
}
