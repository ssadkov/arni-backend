import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { providerCreditError } from './providerCredit.ts';
import { rewrapResponse } from './rewrapResponse.ts';

test('an upstream error body survives garbage collection before it is read', async t => {
	setFlagsFromString('--expose-gc');
	const collect = runInNewContext('gc') as () => void;
	const server = createServer((_request, response) => { response.writeHead(402); response.end('refused'); });
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	t.after(() => { server.closeAllConnections(); server.close(); });
	const response = await fetch(url, { method: 'POST', body: '{}' }).then(original => rewrapResponse(original, new Headers()));
	// The route settles the budget between the headers and the body.
	for (let i = 0; i < 5; i++) { await new Promise(resolve => setTimeout(resolve, 10)); collect(); }
	assert.deepStrictEqual([response.status, await response.text()], [402, 'refused']);
});

test('only OpenRouter credit refusals are replaced, and an empty account is not retried', () => {
	const credits = JSON.stringify({ error: { code: 402, metadata: { limit_source: 'openrouter_credits' } } });
	const inFlight = JSON.stringify({ error: { code: 402, metadata: { reason: 'in_flight_budget_exhausted' } } });
	const outcome = (source: string, status: number, text: string) => {
		const error = providerCreditError(source, status, text);
		return error && [error.status, JSON.parse(error.body).error.code];
	};
	assert.deepStrictEqual([
		outcome('openrouter', 402, credits), outcome('openrouter', 402, inFlight), outcome('openrouter', 429, credits), outcome('bedrock', 402, credits),
	], [[400, 'provider_unavailable'], [503, 'provider_busy'], null, null]);
});
