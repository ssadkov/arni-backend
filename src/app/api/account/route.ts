import { NextRequest, NextResponse } from 'next/server';
import { decryptJWT } from '@/lib/jwt';
import prisma from '@/lib/prisma';
import { accountPayload } from '@/lib/freeSteps';
import { budgetSnapshot } from '@/lib/budget';
import { nearAllowed } from '@/lib/llm/near';
import { readDeepSeekBonus } from '@/lib/deepSeekBonus';
import { readAmazonBonusModelLabels } from '@/lib/amazonBonusModels';
import { contestPrizeState, readContestPrize } from '@/lib/contestPrize';
import { billingRates } from '@/lib/billingCurrency';
import { planState, rollTariffIfElapsed } from '@/lib/tariffAccount';
import { AMAZON_BONUS_KIND, TARIFF_PERIOD_KIND } from '@/lib/tariffPeriod';
import { tariffPlan, tariffsEnabled } from '@/lib/tariffs';
import { webCorsHeaders, webOptions } from '@/lib/webCors';

export const dynamic = 'force-dynamic';

export function OPTIONS(req: NextRequest) {
	return webOptions(req);
}

export async function GET(req: NextRequest) {
	const authHeader = req.headers.get('Authorization');
	const headers = webCorsHeaders(req);
	if (!authHeader?.startsWith('Bearer ')) {
		return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
	}

	let userId: string;
	try {
		const payload = await decryptJWT(authHeader.slice('Bearer '.length));
		userId = payload.userId;
	} catch {
		return NextResponse.json({ error: 'Invalid Token' }, { status: 401, headers });
	}

	const user = await prisma.user.findUnique({
		where: { id: userId },
		include: {
			identities: {
				where: { provider: { in: ['yandex', 'google', 'vk'] } },
				select: { provider: true },
				distinct: ['provider'],
			},
		},
	});
	if (!user) {
		return NextResponse.json({ error: 'User not found' }, { status: 404, headers });
	}
	if (user.isBanned) {
		return NextResponse.json({ error: 'Account is blocked' }, { status: 403, headers });
	}

	const now = new Date();
	const [initialBudget, rates, wallet, prizeWallet] = await Promise.all([
		prisma.accountBudget.findUnique({ where: { userId } }), billingRates(), readDeepSeekBonus(userId), readContestPrize(userId),
	]);
	const rolled = await rollTariffIfElapsed(userId, initialBudget, now);
	const budget = rolled ? await prisma.accountBudget.findUnique({ where: { userId } }) : initialBudget;
	const planDef = budget?.planId ? tariffPlan(budget.planId) : null;
	const planWallets = planDef
		? await prisma.budgetWallet.findMany({ where: { userId, kind: { in: [TARIFF_PERIOD_KIND, AMAZON_BONUS_KIND] } } })
		: [];
	const amazonActive = planWallets.some(item => item.kind === AMAZON_BONUS_KIND && item.balanceMicros > 0 && now < item.expiresAt);
	const amazonModels = amazonActive ? await readAmazonBonusModelLabels(userId) : undefined;
	const currentPlan = planDef && budget ? planState(planDef, budget, planWallets, now, amazonModels, nearAllowed(user.email)) : null;
	// Desktop tokens don't record the sign-in provider. Show it only for an unambiguous linked identity.
	const authProvider = user.identities.length === 1 ? user.identities[0].provider : null;
	return NextResponse.json({ user: {
		...accountPayload(user),
		plan: currentPlan?.active ? currentPlan.title : user.plan,
		tariffPlan: currentPlan,
		plansOpen: tariffsEnabled(),
		authProvider,
		budget: budget ? budgetSnapshot(budget, now, wallet) : null,
		contestPrize: contestPrizeState(prizeWallet, now),
		billingRates: rates,
	} }, {
		headers: { 'Cache-Control': 'no-store', ...headers },
	});
}
