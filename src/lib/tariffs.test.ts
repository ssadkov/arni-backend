import assert from 'node:assert/strict';
import test from 'node:test';
import { plansForSale, periodWindows, planAllowsImageQuality, planAllowsModel, tariffPlan } from './tariffs.ts';

test('entry sells DeepSeek, Luna and Haiku at the published prices', () => {
	const entry = tariffPlan('entry');
	assert.ok(entry);
	assert.equal(entry.forSale, true);
	assert.equal(entry.monthKopecks, 99_000);
	assert.equal(entry.yearKopecks, 999_000);
	assert.deepEqual(entry.models, [
		'deepseek/deepseek-v4.1-flash-1017',
		'openai/gpt-6-luna',
		'anthropic/claude-haiku-5.5',
	]);
	assert.equal(planAllowsModel(entry, 'anthropic/claude-sonnet-5.5'), false);
	assert.equal(planAllowsImageQuality(entry, 'medium'), true);
	assert.equal(planAllowsImageQuality(entry, 'high'), false);
});

test('main adds Sonnet and Kimi, programmer adds Opus and Terra but is not for sale', () => {
	const main = tariffPlan('main');
	const programmer = tariffPlan('programmer');
	assert.ok(main && programmer);
	assert.equal(planAllowsModel(main, 'anthropic/claude-sonnet-5.5'), true);
	assert.equal(planAllowsModel(main, 'moonshotai/kimi-k2.5'), true);
	assert.equal(planAllowsModel(main, 'anthropic/claude-opus-5.5'), false);
	assert.equal(programmer.forSale, false);
	assert.equal(programmer.monthKopecks, 999_000);
	assert.equal(programmer.yearKopecks, 9_990_000);
	assert.equal(planAllowsModel(programmer, 'openai/gpt-5.6-terra'), true);
	assert.equal(planAllowsModel(programmer, 'openai/gpt-5.6-sol-pro'), false);
	assert.deepEqual(plansForSale().map(plan => plan.id), ['entry', 'main']);
});

test('paid windows are 15 percent per five hours and 40 percent per week', () => {
	assert.deepEqual(periodWindows(1_000_000), { fiveHourMicros: 150_000, weekMicros: 400_000 });
});
