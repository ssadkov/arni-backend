import assert from 'node:assert/strict';
import test from 'node:test';
import { completeWithNear, isNearId, NEAR_MODELS, nearAllowed, nearPickerRow, parseNearCatalog, singleSystemMessage } from './near.ts';

const [deepSeek, qwen] = NEAR_MODELS;
const listed = { id: deepSeek.upstream, context_length: 1_048_576, input_modalities: ['text', 'image'],
	pricing: { prompt: '0.0000003', completion: '0.0000012', request: '0', input_cache_read: '0.000000006' } };

async function withEnv(values: Record<string, string>, run: () => unknown) {
	const keys = ['NEAR_AI_API_KEY', 'NEAR_AI_ACCESS'];
	const saved = keys.map(key => [key, process.env[key]] as const);
	for (const key of keys) { delete process.env[key]; }
	Object.assign(process.env, values);
	try { await run(); }
	finally { for (const [key, value] of saved) { if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; } } }
}

test('NEAR stays off without a key or an access list; `*` opens it to everyone', async () => {
	await withEnv({ NEAR_AI_ACCESS: '*' }, () => assert.equal(nearAllowed('a@example.com'), false));
	await withEnv({ NEAR_AI_API_KEY: 'k' }, () => assert.equal(nearAllowed('a@example.com'), false));
	await withEnv({ NEAR_AI_API_KEY: 'k', NEAR_AI_ACCESS: ' A@Example.com ' }, () =>
		assert.deepEqual(['a@example.com', 'b@example.com'].map(nearAllowed), [true, false]));
	await withEnv({ NEAR_AI_API_KEY: 'k', NEAR_AI_ACCESS: '*' }, () => assert.equal(nearAllowed('b@example.com'), true));
	assert.deepEqual([deepSeek.id, 'deepseek/deepseek-v4.1-flash-1214', undefined].map(isNearId), [true, false, false]);
});

test('the catalog uses live prices and drops models without one', () => {
	const rows = parseNearCatalog([listed, { ...listed, id: qwen.upstream, pricing: { prompt: '0', completion: '0.000001' } }]);
	assert.deepEqual(rows.map(row => [row.id, row.inputPerMillion, row.outputPerMillion, row.cacheReadPerMillion, row.vision]),
		[[deepSeek.id, 0.3, 1.2, 0.006, true]]);
	assert.deepEqual(parseNearCatalog(null), []);
	const picker = nearPickerRow(rows[0], 100);
	assert.deepEqual([Number(picker.pricing.prompt), Number(picker.pricing.completion), picker.arni_free], [0.0000006, 0.0000024, false]);
});

test('every system message is joined into one at the start, the rest keeps its order', () => {
	const user = { role: 'user', content: 'hi' };
	const call = { role: 'assistant', content: null, tool_calls: [{ id: '1' }] };
	const result = { role: 'tool', tool_call_id: '1', content: 'done' };
	assert.deepEqual(singleSystemMessage([{ role: 'system', content: 'rules' }, { role: 'system', content: [{ type: 'text', text: 'memory' }] }, user, call, result, { role: 'developer', content: 'late' }]),
		[{ role: 'system', content: 'rules\n\nmemory\n\nlate' }, user, call, result]);
	assert.deepEqual(singleSystemMessage([user]), [user]);
});

test('requests go to the exact upstream snapshot, and a refused key never looks like an expired session', async () => {
	const originalFetch = globalThis.fetch;
	const originalError = console.error;
	console.error = () => {};
	try {
		await withEnv({ NEAR_AI_API_KEY: 'k' }, async () => {
			let sent: { model?: string; messages?: unknown } = {};
			let status = 200;
			globalThis.fetch = async (_url, init) => {
				sent = JSON.parse(String(init?.body));
				assert.equal(new Headers(init?.headers).get('x-no-aliasing'), 'true');
				return new Response('{}', { status });
			};
			const answer = await completeWithNear({ model: deepSeek.id, messages: [{ role: 'system', content: 'a' }, { role: 'system', content: 'b' }] });
			assert.deepEqual(sent.messages, [{ role: 'system', content: 'a\n\nb' }]);
			assert.deepEqual([sent.model, answer.status, answer.headers.get('X-Llm-Model')], [deepSeek.upstream, 200, deepSeek.id]);
			for (status of [401, 402, 403]) { assert.equal((await completeWithNear({ model: deepSeek.id })).status, 503); }
			status = 429;
			assert.equal((await completeWithNear({ model: deepSeek.id })).status, 429);
		});
	} finally { globalThis.fetch = originalFetch; console.error = originalError; }
});
