import { createHash, timingSafeEqual } from 'node:crypto';

export const SUMMARY_LIMIT = 3000;
export const LINK_TTL_MS = 15 * 60 * 1000;

const ID = /^[A-Za-z0-9_-]{8,80}$/;
const START = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{16,64}))?\s*$/;

export type DeliveryRowStatus = 'reserved' | 'sending' | 'sent' | 'failed' | 'unknown' | 'retry';

export type DeliveryAction =
	| { kind: 'conflict' }
	| { kind: 'return'; status: DeliveryRowStatus; retryAfter?: number }
	| { kind: 'send' };

export function hashSecret(value: string) {
	return createHash('sha256').update(value).digest('hex');
}

export function secretMatches(header: string | null, expected: string) {
	if (!header || !expected) {
		return false;
	}
	const actual = Buffer.from(header);
	const wanted = Buffer.from(expected);
	if (actual.length !== wanted.length) {
		return false;
	}
	return timingSafeEqual(actual, wanted);
}

export function deliveryId(value: string) {
	return ID.test(value);
}

export function summaryAllowed(text: string) {
	return typeof text === 'string' && text.length > 0 && text.length <= SUMMARY_LIMIT;
}

/** What a repeat of the same run may do. `sending` is treated as not yet known. */
export function deliveryAction(
	existing: { status: DeliveryRowStatus; textHash: string; retryAt?: number | null } | null,
	textHash: string,
	now: number,
): DeliveryAction {
	if (!existing) {
		return { kind: 'send' };
	}
	if (existing.textHash !== textHash) {
		return { kind: 'conflict' };
	}
	if (existing.status === 'sent' || existing.status === 'unknown' || existing.status === 'sending') {
		return { kind: 'return', status: existing.status === 'sending' ? 'unknown' : existing.status };
	}
	if (existing.status === 'retry' && existing.retryAt != null && existing.retryAt > now) {
		return { kind: 'return', status: 'retry', retryAfter: Math.max(1, Math.ceil((existing.retryAt - now) / 1000)) };
	}
	return { kind: 'send' };
}

export function classifyTelegramHttp(status: number, body: string): { status: 'sent' | 'failed' | 'unknown' | 'retry'; retryAfter?: number; errorCode?: string } {
	if (status === 200) {
		try {
			const parsed = JSON.parse(body) as { ok?: boolean };
			if (parsed && parsed.ok === true) {
				return { status: 'sent' };
			}
		} catch {
			return { status: 'unknown', errorCode: 'bad_body' };
		}
		return { status: 'unknown', errorCode: 'not_ok' };
	}
	if (status === 429) {
		let retryAfter = 30;
		try {
			const parsed = JSON.parse(body) as { parameters?: { retry_after?: number } };
			const value = parsed?.parameters?.retry_after;
			if (typeof value === 'number' && value > 0 && value < 86_400) {
				retryAfter = Math.ceil(value);
			}
		} catch {
			// The confirmed 429 is enough; the client waits the default interval.
		}
		return { status: 'retry', retryAfter, errorCode: '429' };
	}
	if (status === 408 || status >= 500) {
		return { status: 'unknown', errorCode: String(status) };
	}
	return { status: 'failed', errorCode: String(status) };
}

/** Payload of a private /start. A group, a missing payload, or a foreign command returns null. */
export function privateStartToken(message: { text?: string; chat?: { type?: string } } | undefined) {
	if (!message || message.chat?.type !== 'private') {
		return null;
	}
	const match = START.exec(message.text || '');
	if (!match || !match[1]) {
		return null;
	}
	return match[1];
}

export function telegramDisplayName(from: { username?: string; first_name?: string } | undefined) {
	const raw = from?.username ? `@${from.username}` : (from?.first_name || 'Telegram');
	const cleaned = raw.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 64);
	return cleaned || 'Telegram';
}
