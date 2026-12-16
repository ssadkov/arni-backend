import { NextRequest, NextResponse } from 'next/server';
import { decryptJWT } from '@/lib/jwt';
import { accountPayload } from '@/lib/freeSteps';
import { budgetSnapshot } from '@/lib/budget';
import { readAccount } from '@/lib/accountRead';
import { billingRates } from '@/lib/billingCurrency';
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

	const account = await readAccount(userId);
	if (!account) {
		return NextResponse.json({ error: 'User not found' }, { status: 404, headers });
	}
	const { user, providers, budget, wallet } = account;
	if (user.isBanned) {
		return NextResponse.json({ error: 'Account is blocked' }, { status: 403, headers });
	}

	const rates = await billingRates();
	// Desktop tokens don't record the sign-in provider. Show it only for an unambiguous linked identity.
	const authProvider = providers.length === 1 ? providers[0] : null;
	return NextResponse.json({ user: { ...accountPayload(user), authProvider, budget: budget ? budgetSnapshot(budget, new Date(), wallet) : null, billingRates: rates } }, {
		headers: { 'Cache-Control': 'no-store', ...headers },
	});
}
