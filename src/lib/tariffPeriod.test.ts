import assert from 'node:assert/strict';
import test from 'node:test';
import { amazonBonusMicros, purchaseEffect, rollEffect, tariffRefundEffect } from './tariffPeriod.ts';
import { PERIOD_MS, tariffPlan } from './tariffs.ts';

const entry = tariffPlan('entry');
const main = tariffPlan('main');
if (!entry || !main) { throw new Error('plans missing'); }

const now = new Date('2027-01-15T00:00:00.000Z');

test('a second month of the same plan extends paidUntil and keeps the slider', () => {
	const effect = purchaseEffect({
		planId: 'entry',
		paidUntil: new Date('2027-02-14T00:00:00.000Z'),
		periodEndsAt: new Date('2027-02-14T00:00:00.000Z'),
		periodInvoiceId: 'first',
	}, entry, 'month', 'second', now);
	assert.equal(effect.burnSlider, false);
	assert.equal(effect.grantPeriod, false);
	assert.equal(effect.periodInvoiceId, 'first');
	assert.equal(effect.paidUntil.toISOString(), '2027-03-16T00:00:00.000Z');
});

test('switching plans burns the slider and opens one new period', () => {
	const effect = purchaseEffect({
		planId: 'entry',
		paidUntil: new Date('2027-02-14T00:00:00.000Z'),
		periodEndsAt: new Date('2027-02-14T00:00:00.000Z'),
		periodInvoiceId: 'first',
	}, main, 'month', 'switch', now);
	assert.equal(effect.burnSlider, true);
	assert.equal(effect.grantPeriod, true);
	assert.equal(effect.periodInvoiceId, 'switch');
	assert.equal(effect.periodEndsAt?.toISOString(), new Date(now.getTime() + PERIOD_MS).toISOString());
});

test('a year grants only the first period and stays paid for 360 days', () => {
	const effect = purchaseEffect({
		planId: null, paidUntil: null, periodEndsAt: null, periodInvoiceId: null,
	}, entry, 'year', 'year-1', now);
	assert.equal(effect.grantPeriod, true);
	assert.equal(effect.paidUntil.toISOString(), new Date(now.getTime() + PERIOD_MS * 12).toISOString());
});

test('amazon bonus is half a month and stops at 5 000 rubles', () => {
	assert.equal(amazonBonusMicros(1_000_000, 99_000), 500_000);
	assert.equal(amazonBonusMicros(2_000_000, 2_000_000), 500_000);
});

test('refunding the invoice that opened the period stops it', () => {
	const effect = tariffRefundEffect({
		planId: 'entry',
		paidUntil: new Date('2027-02-14T00:00:00.000Z'),
		periodEndsAt: new Date('2027-02-14T00:00:00.000Z'),
		periodInvoiceId: 'first',
	}, 'first', 'entry', 'month', now);
	assert.equal(effect.action, 'stop');
});

test('refunding a later month of the same plan shortens paidUntil and keeps this period', () => {
	const effect = tariffRefundEffect({
		planId: 'entry',
		paidUntil: new Date('2027-03-16T00:00:00.000Z'),
		periodEndsAt: new Date('2027-02-14T00:00:00.000Z'),
		periodInvoiceId: 'first',
	}, 'second', 'entry', 'month', now);
	assert.equal(effect.action, 'shorten');
	if (effect.action === 'shorten') {
		assert.equal(effect.paidUntil.toISOString(), '2027-02-14T00:00:00.000Z');
	}
});

test('refunding a replaced plan does not touch the current one', () => {
	const effect = tariffRefundEffect({
		planId: 'main',
		paidUntil: new Date('2027-02-14T00:00:00.000Z'),
		periodEndsAt: new Date('2027-02-14T00:00:00.000Z'),
		periodInvoiceId: 'switch',
	}, 'first', 'entry', 'year', now);
	assert.equal(effect.action, 'record');
});

test('an elapsed year grants the next period and then stops', () => {
	const start = new Date('2027-01-01T00:00:00.000Z');
	const state = {
		planId: 'entry' as const,
		paidUntil: new Date(start.getTime() + PERIOD_MS * 12),
		periodEndsAt: new Date(start.getTime() + PERIOD_MS),
		periodInvoiceId: 'year-1',
	};
	const next = rollEffect(state, new Date(state.periodEndsAt.getTime() + 1000));
	assert.equal(next?.grantPeriod, true);
	const lastEnd = new Date(start.getTime() + PERIOD_MS * 12);
	const done = rollEffect({ ...state, periodEndsAt: lastEnd }, new Date(lastEnd.getTime() + 1000));
	assert.equal(done?.grantPeriod, false);
	assert.equal(done?.burnSlider, true);
});
