import assert from 'node:assert/strict';
import test from 'node:test';
import { freeDailyStepLimit } from './freeStepLimit.ts';

test('free daily steps stay at 150 until 21 December 2026 UTC and then drop to 50', () => {
	assert.equal(freeDailyStepLimit(new Date('2026-12-20T23:59:59.000Z')), 150);
	assert.equal(freeDailyStepLimit(new Date('2026-12-21T00:00:00.000Z')), 50);
});
