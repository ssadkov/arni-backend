// Runs against an explicitly supplied disposable local PostgreSQL database only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const db = process.env.ARNI_TEST_DATABASE_URL;
if (!db || !/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/arni_budget_test(?:\?|$)/.test(db)) {
	throw new Error('Set ARNI_TEST_DATABASE_URL to a disposable localhost arni_budget_test database.');
}
process.env.PRISMA_DATABASE_URL = db;
process.env.DATABASE_URL = db;

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (name, parent, ...rest) {
	return resolveFilename.call(this, name.startsWith('@/') ? path.join(__dirname, '../src', name.slice(2)) : name, parent, ...rest);
};
require.extensions['.ts'] = (module, filename) => {
	module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
	}).outputText, filename);
};

const prisma = require('../src/lib/prisma.ts').default;
const { countPaymentsToReview, listUsers, loadAttention, topSpenders } = require('../src/lib/adminOverview.ts');

const now = new Date();
const HOUR = 3_600_000;
const at = hours => new Date(now.getTime() + hours * HOUR);

async function user(name, budget, extra = {}) {
	await prisma.user.create({ data: { id: name, email: `${name}@admin-test.invalid`, createdAt: at(-100), ...extra } });
	if (budget) {
		await prisma.accountBudget.create({ data: { userId: name, enabled: true, balanceMicros: 5_000_000, validUntil: at(48), fiveHourLimitMicros: 1, weeklyLimitMicros: 1, fiveHourRequestLimit: 1, weeklyRequestLimit: 1, ...budget } });
	}
}
const refuse = (userId, error, hours) => prisma.modelRequest.create({ data: { userId, model: 'test/model', statusCode: 402, durationMs: 1, error, createdAt: at(hours) } });
const names = rows => rows.map(row => row.id ?? row.userId).sort();

async function main() {
	await prisma.user.deleteMany();
	// One hour either side of "now" also proves that the database's own time zone does not shift the comparisons.
	await user('balance', { validUntil: at(1) });
	await user('expired', { validUntil: at(-1) });
	await user('plan', { planId: 'main', paidUntil: at(1), validUntil: at(-1) });
	await user('planover', { planId: 'main', paidUntil: at(-1), validUntil: at(-1), balanceMicros: 0 });
	await user('free_100%', null);
	await user('banned', null, { isBanned: true });

	const list = (filter, q = '', sort = 'new') => listUsers({ q, filter, sort, page: 1 }, now);
	const byFilter = {};
	for (const filter of ['all', 'plan', 'balance', 'expired', 'free', 'banned']) {
		const { rows, counts } = await list(filter);
		assert.equal(rows.length, counts[filter], filter);
		byFilter[filter] = names(rows);
	}
	assert.deepEqual(byFilter, {
		all: ['balance', 'banned', 'expired', 'free_100%', 'plan', 'planover'], plan: ['plan'], balance: ['balance'], expired: ['expired'],
		free: ['banned', 'expired', 'free_100%', 'planover'], banned: ['banned'],
	});
	assert.deepEqual([names((await list('all', 'PLANOVER@')).rows), names((await list('all', '%')).rows), names((await list('all', "x' OR 1=1 --")).rows)], [['planover'], ['free_100%'], []]);

	await refuse('balance', 'weekly_limit', -1);
	await refuse('balance', 'weekly_limit', -2);
	await refuse('expired', 'access_expired', -25);
	await refuse('plan', 'insufficient_budget', -3);
	await prisma.budgetEntry.create({ data: { userId: 'plan', key: 'topup-after-refusal', kind: 'grant', amountMicros: 1_000_000, note: 'test', createdAt: at(-2) } });
	await refuse('banned', 'access_expired', -1);
	await prisma.usageLog.create({ data: { userId: 'balance', model: 'test/model', promptTokens: 1, completionTokens: 1, costMicros: 20, providerCostMicros: 10 } });
	for (const [id, status, testMode] of [['a', 'PAID', false], ['b', 'AMOUNT_MISMATCH', false], ['c', 'AMOUNT_MISMATCH', true]]) {
		await prisma.paymentNotice.create({ data: { idAccount: id, userId: 'plan', email: 'x@admin-test.invalid', idRate: '1', status, accountStatus: '1', amountKopecks: 100, creditedMicros: 0, testMode, eventAt: now } });
	}
	const attention = await loadAttention(now);
	assert.deepEqual({
		failed: attention.failed, stopped: attention.stopped.map(row => [row.userId, row.reason, row.times]), expired: names(attention.expired),
		expiring: names(attention.expiring), review: attention.review.map(row => row.idAccount), payments: attention.payments.map(row => row.idAccount), signups: attention.signups.length,
		toReview: await countPaymentsToReview(), spenders: (await topSpenders(at(-1))).map(row => [row.userId, row.providerMicros]), mostActive: (await list('all', '', 'active')).rows[0].lastAt !== null,
	}, {
		failed: [], stopped: [['balance', 'weekly_limit', 2]], expired: ['expired'], expiring: ['plan'], review: ['b'], payments: ['a'], signups: 6,
		toReview: 1, spenders: [['balance', 10]], mostActive: true,
	});
	console.log('admin overview: ok');
}

main().finally(() => prisma.$disconnect()).catch(error => { console.error(error); process.exitCode = 1; });
