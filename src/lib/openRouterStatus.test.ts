import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseRoutedModel, isModelAccessDenied, isRejected, isRetryableFreeModelFailure, rememberRejected } from './openRouterStatus.ts';

test('a harness-only refusal counts as access denied, moderation does not', () => {
	// 2026-11-13: inkling-2-small:free answered 403 to every request routed to it.
	const harness = '{"error":{"message":"thinkingmachines/inkling-2-small:free is only available on agentic harnesses.","code":403}}';
	assert.deepEqual(
		[isModelAccessDenied(403, harness), isModelAccessDenied(403, '{"error":{"message":"Input was flagged by moderation"}}'), isModelAccessDenied(429, harness)],
		[true, false, false],
	);
});

test('free routing retries a provider-compatibility 404 and preserves the response body', async () => {
	const message = 'No endpoints found that can handle the requested parameters.';
	const response = Response.json({ error: { message, code: 404 } }, { status: 404 });
	assert.equal(await isRetryableFreeModelFailure(response), true);
	assert.equal((await response.json()).error.message, message);
	assert.deepEqual(await Promise.all([
		isRetryableFreeModelFailure(new Response(message, { status: 404 })),
		isRetryableFreeModelFailure(Response.json({ error: { message: 'Model not found' } }, { status: 404 })),
		isRetryableFreeModelFailure(new Response(message, { status: 400 })),
		isRetryableFreeModelFailure(new Response(null, { status: 429 })),
	]), [true, false, false, true]);
});

test('a refused model stays out of routing for six hours', () => {
	const start = 1_000_000;
	rememberRejected('refused:free', start);
	assert.deepEqual(
		[isRejected('refused:free', start + 5 * 60 * 60 * 1000), isRejected('refused:free', start + 6 * 60 * 60 * 1000), isRejected('other:free', start)],
		[true, false, false],
	);
});

test('routing skips a red refused model and takes the next healthy one', () => {
	const lights = new Map([['busy:free', 'red'], ['refused:free', 'red'], ['ok:free', 'green']] as const);
	assert.deepEqual(chooseRoutedModel('busy:free', lights, ['refused:free', 'ok:free']), { model: 'ok:free', routedFrom: 'busy:free' });
});

test('a red promo model fails over to a :free model, and a :free model never fails over to it', () => {
	const promo = 'stealth/tinsel-alpha';
	assert.deepEqual(
		chooseRoutedModel(promo, new Map([[promo, 'red'], ['ok:free', 'green']]), [promo, 'ok:free']),
		{ model: 'ok:free', routedFrom: promo },
	);
	assert.deepEqual(
		chooseRoutedModel('busy:free', new Map([['busy:free', 'red'], [promo, 'green'], ['ok:free', 'yellow']]), [promo, 'ok:free']),
		{ model: 'ok:free', routedFrom: 'busy:free' },
	);
});
