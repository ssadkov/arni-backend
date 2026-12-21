import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedReturnOrigin } from './webOrigins.ts';

test('sign-in returns only to an allowed web chat origin', () => {
	const saved = process.env.WEB_APP_ORIGIN;
	process.env.WEB_APP_ORIGIN = 'https://chat.arnion.kz, https://chat-staging.arnion.kz';
	try {
		assert.deepStrictEqual([
			allowedReturnOrigin('https://chat-staging.arnion.kz'),
			allowedReturnOrigin('https://chat-staging.arnion.kz/'),
			allowedReturnOrigin('https://chat.arnion.kz'),
			allowedReturnOrigin('https://evil.example'),
			allowedReturnOrigin('https://chat-staging.arnion.kz.evil.example'),
			allowedReturnOrigin(null),
			allowedReturnOrigin(''),
		], ['https://chat-staging.arnion.kz', 'https://chat-staging.arnion.kz', 'https://chat.arnion.kz', null, null, null, null]);
	} finally {
		if (saved === undefined) delete process.env.WEB_APP_ORIGIN; else process.env.WEB_APP_ORIGIN = saved;
	}
});
