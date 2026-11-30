import assert from 'node:assert/strict';
import test from 'node:test';
import {
	classifyTelegramHttp,
	deliveryAction,
	privateStartToken,
	secretMatches,
	summaryAllowed,
	telegramDisplayName,
} from './telegramDeliveryLogic.ts';

test('the same summary returns its state and a different summary conflicts', () => {
	const row = { status: 'sent' as const, textHash: 'a' };
	assert.deepEqual(deliveryAction(row, 'a', 0), { kind: 'return', status: 'sent' });
	assert.deepEqual(deliveryAction(row, 'b', 0), { kind: 'conflict' });
	assert.deepEqual(deliveryAction({ status: 'unknown', textHash: 'a' }, 'a', 0), { kind: 'return', status: 'unknown' });
	assert.deepEqual(deliveryAction({ status: 'sending', textHash: 'a' }, 'a', 0), { kind: 'return', status: 'unknown' });
});

test('a rejected or waiting send can be repeated only when Telegram did not accept it', () => {
	assert.equal(deliveryAction(null, 'a', 0).kind, 'send');
	assert.equal(deliveryAction({ status: 'failed', textHash: 'a' }, 'a', 0).kind, 'send');
	assert.equal(deliveryAction({ status: 'reserved', textHash: 'a' }, 'a', 0).kind, 'send');
	assert.deepEqual(deliveryAction({ status: 'retry', textHash: 'a', retryAt: 10_000 }, 'a', 1_000), { kind: 'return', status: 'retry', retryAfter: 9 });
	assert.equal(deliveryAction({ status: 'retry', textHash: 'a', retryAt: 1_000 }, 'a', 1_000).kind, 'send');
});

test('Telegram responses keep a lost reply distinct from a refusal and a rate limit', () => {
	assert.equal(classifyTelegramHttp(200, '{"ok":true,"result":{}}').status, 'sent');
	assert.equal(classifyTelegramHttp(200, '{"ok":false}').status, 'unknown');
	assert.equal(classifyTelegramHttp(200, 'not-json').status, 'unknown');
	assert.equal(classifyTelegramHttp(400, '{"ok":false}').status, 'failed');
	assert.equal(classifyTelegramHttp(500, '{}').status, 'unknown');
	const limited = classifyTelegramHttp(429, '{"parameters":{"retry_after":12}}');
	assert.equal(limited.status, 'retry');
	assert.equal(limited.retryAfter, 12);
});

test('only a private start command carries a token', () => {
	assert.equal(privateStartToken({ text: '/start abcdefghijklmnop', chat: { type: 'private' } }), 'abcdefghijklmnop');
	assert.equal(privateStartToken({ text: '/start abcdefghijklmnop', chat: { type: 'group' } }), null);
	assert.equal(privateStartToken({ text: '/start', chat: { type: 'private' } }), null);
	assert.equal(privateStartToken({ text: '/help abcdefghijklmnop', chat: { type: 'private' } }), null);
	assert.equal(telegramDisplayName({ username: 'ada' }), '@ada');
	assert.equal(summaryAllowed('x'.repeat(3000)), true);
	assert.equal(summaryAllowed('x'.repeat(3001)), false);
	assert.equal(secretMatches('same', 'same'), true);
	assert.equal(secretMatches('same', 'other'), false);
	assert.equal(secretMatches(null, 'same'), false);
});
