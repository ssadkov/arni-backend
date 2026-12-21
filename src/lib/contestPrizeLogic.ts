/**
 * Contest prizes: a fixed USD amount on the Amazon bonus models with its own expiry.
 * Kept apart from the plan's Amazon bonus, which a purchase or a period roll overwrites
 * and a plan removal zeroes. Pure helpers live here so `node --test` can load them.
 */
export const CONTEST_PRIZE_KIND = 'contest_prize';
export const CONTEST_PRIZE_LEDGER = `wallet:${CONTEST_PRIZE_KIND}`;
export const CONTEST_PRIZE_DEFAULT_DAYS = 120;
export const CONTEST_PRIZE_MAX_DAYS = 366;
export const CONTEST_PRIZE_MAX_MICROS = 1_000_000_000;

const DAY_MS = 24 * 60 * 60 * 1000;

export type PrizeWalletState = { balanceMicros: number; grantedMicros: number; expiresAt: Date };

/**
 * A new prize adds to a live one and keeps the later of the two expiry dates.
 * An expired or empty wallet starts over, so an old prize never revives.
 */
export function prizeGrant(existing: PrizeWalletState | null, amountMicros: number, days: number, now: Date): PrizeWalletState {
	const expiresAt = new Date(now.getTime() + days * DAY_MS);
	const live = existing && existing.balanceMicros > 0 && now < existing.expiresAt ? existing : null;
	if (!live) {
		return { balanceMicros: amountMicros, grantedMicros: amountMicros, expiresAt };
	}
	return {
		balanceMicros: live.balanceMicros + amountMicros,
		grantedMicros: live.grantedMicros + amountMicros,
		expiresAt: live.expiresAt > expiresAt ? live.expiresAt : expiresAt,
	};
}

export type BonusCandidate = { id: string; kind: string; availableMicros: number };

/**
 * One reservation draws from one bonus wallet. Take the prize first when it covers the whole step,
 * then the plan's Amazon bonus when it does, otherwise whichever covers more.
 */
export function pickBonusWallet(candidates: readonly BonusCandidate[], reservedMicros: number): BonusCandidate | null {
	const usable = candidates.filter(item => item.availableMicros > 0);
	if (!usable.length) { return null; }
	const prize = usable.find(item => item.kind === CONTEST_PRIZE_KIND);
	if (prize && prize.availableMicros >= reservedMicros) { return prize; }
	const covering = usable.find(item => item.availableMicros >= reservedMicros);
	if (covering) { return covering; }
	return usable.reduce((best, item) => item.availableMicros > best.availableMicros ? item : best);
}

/** Ledger label for a bonus wallet draw or refund. Other wallets keep the label they always had. */
export function walletLedger(kind: string, fallback: string): string {
	return kind === CONTEST_PRIZE_KIND ? CONTEST_PRIZE_LEDGER : fallback;
}
