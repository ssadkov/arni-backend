// One step is one model call. The cap protects the shared OpenRouter :free pool.
// 50 from 21 Dec 2026 00:00 UTC: a typical active day in the logs is about 40 steps,
// and 1500 shared daily steps then cover 30 people at the cap. 100 would still let
// 15 people empty the pool and would match a paid month of cheap steps.
export const FREE_DAILY_STEP_LIMIT_UNTIL = new Date('2026-12-21T00:00:00.000Z');
export const FREE_DAILY_STEP_LIMIT_BEFORE = 150;
export const FREE_DAILY_STEP_LIMIT_AFTER = 50;

export function freeDailyStepLimit(now = new Date()): number {
	return now.getTime() < FREE_DAILY_STEP_LIMIT_UNTIL.getTime()
		? FREE_DAILY_STEP_LIMIT_BEFORE
		: FREE_DAILY_STEP_LIMIT_AFTER;
}
