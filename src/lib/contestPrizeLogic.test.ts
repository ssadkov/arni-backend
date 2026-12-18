import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTEST_PRIZE_KIND, CONTEST_PRIZE_LEDGER, pickBonusWallet, prizeGrant, walletLedger } from './contestPrizeLogic.ts';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-21T09:00:00.000Z');

test('prizeGrant starts, stacks and never revives an expired prize', () => {
	const fresh = prizeGrant(null, 100_000_000, 120, now);
	const stacked = prizeGrant({ balanceMicros: 40_000_000, grantedMicros: 100_000_000, expiresAt: new Date(now.getTime() + 200 * DAY) }, 100_000_000, 120, now);
	const extended = prizeGrant({ balanceMicros: 40_000_000, grantedMicros: 100_000_000, expiresAt: new Date(now.getTime() + 10 * DAY) }, 100_000_000, 120, now);
	const expired = prizeGrant({ balanceMicros: 40_000_000, grantedMicros: 100_000_000, expiresAt: new Date(now.getTime() - DAY) }, 100_000_000, 120, now);
	assert.deepEqual([fresh, stacked, extended, expired].map(item => [item.balanceMicros, item.grantedMicros, item.expiresAt.toISOString()]), [
		[100_000_000, 100_000_000, '2027-04-20T09:00:00.000Z'],
		[140_000_000, 200_000_000, '2027-07-09T09:00:00.000Z'],
		[140_000_000, 200_000_000, '2027-04-20T09:00:00.000Z'],
		[100_000_000, 100_000_000, '2027-04-20T09:00:00.000Z'],
	]);
});

test('pickBonusWallet prefers a prize that covers the step, then any wallet that does, then the larger one', () => {
	const prize = (availableMicros: number) => ({ id: 'p', kind: CONTEST_PRIZE_KIND, availableMicros });
	const amazon = (availableMicros: number) => ({ id: 'a', kind: 'amazon_bonus', availableMicros });
	assert.deepEqual([
		pickBonusWallet([amazon(900), prize(500)], 400)?.id,
		pickBonusWallet([amazon(900), prize(100)], 400)?.id,
		pickBonusWallet([amazon(200), prize(300)], 400)?.id,
		pickBonusWallet([amazon(0), prize(0)], 400),
		pickBonusWallet([amazon(50)], 400)?.id,
		walletLedger(CONTEST_PRIZE_KIND, 'wallet:deepseek'),
		walletLedger('amazon_bonus', 'wallet:deepseek'),
	], ['p', 'a', 'p', null, 'a', CONTEST_PRIZE_LEDGER, 'wallet:deepseek']);
});
