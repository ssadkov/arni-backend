import assert from 'node:assert/strict';
import test from 'node:test';
import { currentModelId, DEEPSEEK_MODEL, LAUNCH_MARKUP_PERCENT, plansForSale, periodWindows, planAllowsImageQuality, planAllowsModel, planMarkupPercent, planModelNames, planProductId, planRouterModels, tariffPlan, tariffsEnabled } from './tariffs.ts';

test('entry sells DeepSeek, Luna and Haiku at the published prices', () => {
	const entry = tariffPlan('entry');
	assert.ok(entry);
	assert.equal(entry.forSale, true);
	assert.equal(entry.monthKopecks, 99_000);
	assert.equal(entry.yearKopecks, 999_000);
	assert.deepEqual(entry.models, [
		'deepseek/deepseek-v4.1-flash-1214',
		'openai/gpt-6-luna',
		'anthropic/claude-haiku-5.5',
	]);
	assert.equal(planAllowsModel(entry, 'anthropic/claude-sonnet-5.5'), false);
	assert.equal(planAllowsImageQuality(entry, 'medium'), true);
	assert.equal(planAllowsImageQuality(entry, 'high'), false);
});

test('main adds Sonnet, Sol and Kimi, programmer adds Opus and Terra but is not for sale', () => {
	const main = tariffPlan('main');
	const programmer = tariffPlan('programmer');
	assert.ok(main && programmer);
	assert.equal(planAllowsModel(main, 'anthropic/claude-sonnet-5.5'), true);
	assert.equal(planAllowsModel(main, 'openai/gpt-6.2-sol'), true);
	assert.equal(planMarkupPercent(main, 'openai/gpt-6.2-sol'), LAUNCH_MARKUP_PERCENT);
	assert.equal(planAllowsModel(main, 'moonshotai/kimi-k2.5'), true);
	assert.equal(planAllowsModel(main, 'anthropic/claude-opus-5.5'), false);
	assert.equal(programmer.forSale, false);
	assert.equal(programmer.monthKopecks, 999_000);
	assert.equal(programmer.yearKopecks, 9_990_000);
	assert.equal(planAllowsModel(programmer, 'openai/gpt-5.6-terra'), true);
	assert.equal(planAllowsModel(programmer, 'openai/gpt-6.2-sol'), true);
	assert.equal(planRouterModels(programmer).includes('openai/gpt-5.6-sol-pro'), false);
	assert.deepEqual(plansForSale().map(plan => plan.id), ['entry', 'main']);
});

test('every plan covers the NEAR models, named only to accounts that can open them', () => {
	const near = 'near/qwen3.8-27b-uncensored';
	for (const id of ['entry', 'main', 'programmer']) {
		const plan = tariffPlan(id);
		assert.ok(plan);
		assert.deepEqual([planAllowsModel(plan, near), planAllowsModel(plan, 'near/unknown'), planMarkupPercent(plan, near)], [true, false, LAUNCH_MARKUP_PERCENT]);
		assert.equal(planRouterModels(plan).includes(near), false);
		assert.deepEqual([planModelNames(plan, false).length, planModelNames(plan, true).slice(-1)], [plan.models.length, ['Qwen 3.8 27B без цензуры']]);
	}
});

test('paid windows are 15 percent per five hours and 40 percent per week', () => {
	assert.deepEqual(periodWindows(1_000_000), { fiveHourMicros: 150_000, weekMicros: 400_000 });
});

test('tariffs stay hidden unless switched on, and plan holders get the plan and top-up-only OpenRouter models', () => {
	const entry = tariffPlan('entry');
	assert.ok(entry);
	assert.deepEqual({
		hidden: [tariffsEnabled({}), tariffsEnabled({ TARIFFS_ENABLED: '1' }), tariffsEnabled({ TARIFFS_ENABLED: 'true' })],
		models: planRouterModels(entry),
	}, {
		hidden: [false, false, true],
		models: ['deepseek/deepseek-v4.1-flash-1214', 'openai/gpt-6-luna', 'anthropic/claude-haiku-5.5', 'moonshotai/kimi-k3.1-pro'],
	});
});

test('plan models bill at the launch markup, the rest keeps the table, and each plan term maps to its AutoOffice product', () => {
	const entry = tariffPlan('entry');
	const main = tariffPlan('main');
	assert.ok(entry && main);
	const env = { BILLING_PRODUCT_ENTRY_MONTH: '1717', BILLING_PRODUCT_ENTRY_YEAR: '1719', BILLING_PRODUCT_MAIN_MONTH: '1723', BILLING_PRODUCT_MAIN_YEAR: ' 1721 ' };
	assert.deepEqual({
		titles: [entry.title, main.title],
		mainYear: main.yearKopecks,
		markup: [planMarkupPercent(entry, 'openai/gpt-6-luna'), planMarkupPercent(entry, 'anthropic/claude-sonnet-5.5'), planMarkupPercent(null, 'openai/gpt-6-luna')],
		products: [planProductId('entry', 'month', env), planProductId('entry', 'year', env), planProductId('main', 'month', env), planProductId('main', 'year', env), planProductId('programmer', 'month', env)],
	}, {
		titles: ['Старт', 'Профи'],
		mainYear: 2_999_000,
		markup: [LAUNCH_MARKUP_PERCENT, null, null],
		products: ['1717', '1719', '1723', '1721', ''],
	});
});

test('the retired DeepSeek id resolves to the current one, other ids are untouched', () => {
	assert.deepEqual(['deepseek/deepseek-v4.1-flash-1017', DEEPSEEK_MODEL, 'openai/gpt-6-luna'].map(currentModelId),
		[DEEPSEEK_MODEL, DEEPSEEK_MODEL, 'openai/gpt-6-luna']);
});
