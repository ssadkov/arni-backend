import assert from 'node:assert/strict';
import test from 'node:test';
import {
	bucketPlanUtilization,
	buildDayKeys,
	classifyPaymentProduct,
	computeCacheHitRate,
	computeDeltaPercent,
	computeEffectiveMarkup,
	formatShortDay,
	parseDashboardDays,
	shortModelLabel,
} from './adminDashboardLogic';

test('parseDashboardDays accepts 7, 30, 90 and defaults to 30', () => {
	assert.equal(parseDashboardDays('7'), 7);
	assert.equal(parseDashboardDays(['90', '7']), 90);
	assert.equal(parseDashboardDays('14'), 30);
	assert.equal(parseDashboardDays(undefined), 30);
});

test('buildDayKeys returns continuous oldest-first local date keys', () => {
	const now = new Date('2026-12-21T12:00:00.000Z');
	const keys = buildDayKeys(3, now, 'Asia/Yekaterinburg');
	assert.deepEqual(keys, ['2026-12-19', '2026-12-20', '2026-12-21']);
	assert.equal(formatShortDay('2026-12-21'), '21 дек.');
});

test('computeCacheHitRate computes clamped percentage of prompt tokens served from cache', () => {
	assert.equal(computeCacheHitRate(0, 0), null);
	assert.equal(computeCacheHitRate(90_000, 100_000), 90);
	assert.equal(computeCacheHitRate(99_123, 100_000), 99.1);
	assert.equal(computeCacheHitRate(150_000, 100_000), 100);
});

test('computeEffectiveMarkup and computeDeltaPercent handle zero denominators safely', () => {
	assert.equal(computeEffectiveMarkup(3_000_000, 1_000_000), 3);
	assert.equal(computeEffectiveMarkup(1_000_000, 0), null);
	assert.equal(computeDeltaPercent(150, 100), 50);
	assert.equal(computeDeltaPercent(80, 100), -20);
	assert.equal(computeDeltaPercent(100, 0), null);
});

test('bucketPlanUtilization groups active sliders into 4 buckets and counts near-limit accounts', () => {
	const summary = bucketPlanUtilization([
		{ grantedMicros: 1000, balanceMicros: 900 }, // 10% used
		{ grantedMicros: 1000, balanceMicros: 600 }, // 40% used
		{ grantedMicros: 1000, balanceMicros: 300 }, // 70% used
		{ grantedMicros: 1000, balanceMicros: 100 }, // 90% used
		{ grantedMicros: 1000, balanceMicros: 0 },   // 100% used
		{ grantedMicros: 0, balanceMicros: 0 },      // ignored
	]);
	assert.equal(summary.activeSliders, 5);
	assert.equal(summary.averageUsedPercent, 62);
	assert.equal(summary.nearLimitCount, 2);
	assert.deepEqual(summary.buckets.map(bucket => bucket.count), [1, 1, 1, 2]);
});

test('classifyPaymentProduct distinguishes plans, top-ups, and unknown products', () => {
	const env = {
		BILLING_CHECKOUT_PRODUCT_TOPUP: 'topup-1',
		BILLING_PRODUCT_MAIN_MONTH: 'plan-main-m',
	} as NodeJS.ProcessEnv;
	assert.equal(classifyPaymentProduct('topup-1', env), 'topup');
	assert.equal(classifyPaymentProduct('plan-main-m', env), 'plan');
	assert.equal(classifyPaymentProduct('unknown', env), 'other');
});

test('shortModelLabel trims provider prefixes and version suffixes', () => {
	assert.equal(shortModelLabel('deepseek/deepseek-v4.1-flash-1017'), 'deepseek-v4.1-flash-1017');
	assert.equal(shortModelLabel('nvidia/nemotron-3-ultra-550b-a55b:free'), 'nemotron-3-ultra-550b-a55b (бесплатно)');
	assert.equal(shortModelLabel('stability.stable-image-core-v1:1'), 'stable-image-core');
});
