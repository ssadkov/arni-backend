import assert from 'node:assert/strict';
import test from 'node:test';
import {
	FREE_CORE_WEEKLY_LIMIT,
	SUNBURST_COST_MICROS,
	SUNBURST_MODEL,
	freeImagePromoOpen,
	imageFunding,
	imageQuality,
	imageQualityProblem,
	sunburstSize,
} from './imageOffers.ts';
import { tariffPlan } from './tariffs.ts';

const entry = tariffPlan('entry');
const main = tariffPlan('main');
if (!entry || !main) { throw new Error('plans missing'); }

test('omitted image quality is medium and unknown qualities are rejected', () => {
	assert.equal(imageQuality(undefined), 'medium');
	assert.equal(imageQuality('high'), 'high');
	assert.throws(() => imageQuality('auto'), /invalid_quality/);
	assert.throws(() => imageQuality('low'), /invalid_quality/);
});

test('entry can request medium only', () => {
	assert.equal(imageQualityProblem(entry, 'medium'), null);
	assert.ok(imageQualityProblem(entry, 'high'));
	assert.ok(imageQualityProblem(entry, 'max'));
	assert.equal(imageQualityProblem(null, 'medium'), null);
	assert.ok(imageQualityProblem(null, 'max'));
	assert.equal(imageQualityProblem(main, 'max'), null);
});

test('sunburst prices match the 1024 square estimates', () => {
	assert.equal(SUNBURST_MODEL, 'gpt-image-2.5-sunburst');
	assert.equal(SUNBURST_COST_MICROS.medium, 13_170);
	assert.equal(SUNBURST_COST_MICROS.high, 52_680);
	assert.equal(SUNBURST_COST_MICROS.max, 210_720);
	assert.equal(sunburstSize('1:1'), '1024x1024');
	assert.equal(sunburstSize('9:16'), '1024x1536');
	assert.equal(sunburstSize('16:9'), '1536x1024');
});

test('a plan spends sunburst from the period and stability from the amazon bonus', () => {
	assert.equal(imageFunding({
		model: SUNBURST_MODEL, amazonModel: false, freeCoreModel: false, paidAccess: true, hasPlan: true, promoOpen: false,
	}), 'period');
	assert.equal(imageFunding({
		model: 'stability.stable-image-core-v1:1', amazonModel: true, freeCoreModel: true, paidAccess: true, hasPlan: true, promoOpen: true,
	}), 'bonus');
	assert.equal(imageFunding({
		model: SUNBURST_MODEL, amazonModel: false, freeCoreModel: false, paidAccess: true, hasPlan: false, promoOpen: false,
	}), 'balance');
});

test('a new free account gets three core images a week for 90 days', () => {
	const created = new Date('2027-01-01T00:00:00.000Z');
	assert.equal(freeImagePromoOpen(created, new Date('2027-03-31T00:00:00.000Z')), true);
	assert.equal(freeImagePromoOpen(created, new Date('2027-04-01T00:00:00.000Z')), false);
	assert.equal(FREE_CORE_WEEKLY_LIMIT, 3);
	assert.equal(imageFunding({
		model: 'stability.stable-image-core-v1:1', amazonModel: true, freeCoreModel: true, paidAccess: false, hasPlan: false, promoOpen: true,
	}), 'free');
	assert.equal(imageFunding({
		model: 'stability.sd3-5-large-v1:0', amazonModel: true, freeCoreModel: false, paidAccess: false, hasPlan: false, promoOpen: true,
	}), 'balance');
});
