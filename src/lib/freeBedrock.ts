import prisma from '@/lib/prisma';
import { usageCostMicros, type ReportedUsage } from './budgetPolicy';
import { budgetPrice, managedBody, type BudgetBody } from './budgetPricing';
import { modelCapabilities } from './llm/modelCapabilities';
import { utcDayKey } from './freeSteps';

/**
 * One Bedrock model offered free and paid by Arni's AWS credits. The id ends with `:free`, so clients list it
 * as a free model with no change, and it does not name the model, so FREE_BEDROCK_MODEL can switch it later.
 * Every step is also one of the user's daily free steps. It is for accounts without a paid plan or balance, and
 * only the first FREE_BEDROCK_MAX_USERS of them who use it. When a cap is reached the chat goes on with an
 * OpenRouter free model.
 */
export const FREE_BEDROCK_PICKER_ID = 'arni-free/bedrock:free';
const DEFAULT_MODEL = 'qwen.qwen3-next-80b-a3b';

export function isFreeBedrockPick(id: unknown): boolean {
	return id === FREE_BEDROCK_PICKER_ID;
}

function setting(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return value?.trim() && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * A live plan or money that can still be spent: such an account already has better models and does not take a free
 * place. An expired balance pays for nothing (`reserveBudget` refuses it), so it does not count.
 */
export function hasPaidAccess(budget: { planId: string | null; paidUntil: Date | null; balanceMicros: number; validUntil: Date } | null | undefined, now = new Date()): boolean {
	return Boolean(budget && (budget.balanceMicros > 0 && budget.validUntil > now || budget.planId && budget.paidUntil && budget.paidUntil > now));
}

export type FreeBedrockLimits = { maxUsers: number; stepsPerDay: number; userDayMicros: number; userMonthMicros: number; allDayMicros: number; allTimeMicros: number };

/** Off unless FREE_BEDROCK_ENABLED=true. The all-time cap bounds the whole giveaway, whatever the daily numbers. */
export function freeBedrockConfig(env: Record<string, string | undefined> = process.env): { model: string; limits: FreeBedrockLimits } | null {
	if (env.FREE_BEDROCK_ENABLED !== 'true') { return null; }
	const micros = (value: string | undefined, fallback: number) => Math.round(setting(value, fallback) * 1_000_000);
	return {
		model: env.FREE_BEDROCK_MODEL?.trim() || DEFAULT_MODEL,
		limits: {
			maxUsers: Math.floor(setting(env.FREE_BEDROCK_MAX_USERS, 100)),
			stepsPerDay: Math.floor(setting(env.FREE_BEDROCK_STEPS_PER_DAY, 20)),
			userDayMicros: micros(env.FREE_BEDROCK_USER_DAY_USD, 0.2),
			userMonthMicros: micros(env.FREE_BEDROCK_USER_MONTH_USD, 1.25),
			allDayMicros: micros(env.FREE_BEDROCK_ALL_DAY_USD, 4),
			allTimeMicros: micros(env.FREE_BEDROCK_ALL_TIME_USD, 200),
		},
	};
}

/** The model row, or null when the giveaway is off or the model has no price. */
export async function freeBedrockModel() {
	const config = freeBedrockConfig();
	const row = config ? await prisma.bedrockModel.findUnique({ where: { id: config.model } }) : null;
	return config && row?.inputPerMillion != null && row.outputPerMillion != null
		? { id: row.id, name: row.name, input: row.inputPerMillion, output: row.outputPerMillion, limits: config.limits } : null;
}

/** The model row for the picker, or null when every place is taken by other accounts. */
export async function freeBedrockOffer(userId: string) {
	const model = await freeBedrockModel();
	if (!model) { return null; }
	const [places] = await prisma.$queryRaw<Array<{ users: number; member: boolean }>>`
		SELECT COUNT(DISTINCT "userId")::int AS "users", COALESCE(BOOL_OR("userId" = ${userId}), false) AS "member"
		FROM "UsageLog" WHERE "requestedModel" = ${FREE_BEDROCK_PICKER_ID} AND "source" = 'bedrock'`;
	return places.member || places.users < model.limits.maxUsers ? model : null;
}

/**
 * Normalize before admission and return the exact body covered by the reservation. The upper bound includes
 * protocol overhead, cache pricing and the accepted output limit. Check and book every cap under one lock;
 * if the server dies mid-answer or usage is missing, the full reservation stays.
 */
export async function reserveFreeBedrock(input: { userId: string; requestId: string; body: BudgetBody; chatId?: string; client?: string }, now = new Date()): Promise<BudgetBody | null> {
	const model = await freeBedrockModel();
	if (!model) { return null; }
	const { limits } = model;
	const capabilities = modelCapabilities(model.id);
	const body = managedBody({ ...input.body, model: model.id });
	const price = await budgetPrice(body, 'bedrock', model.id);
	const estimate = price.reservedMicros;
	const day = new Date(`${utcDayKey(now)}T00:00:00.000Z`);
	const month = new Date(now.getTime() - 30 * 86_400_000);
	return prisma.$transaction(async tx => {
		await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('free-bedrock'))`;
		const [spent] = await tx.$queryRaw<Array<{ users: number; member: boolean; steps: number; userDay: number; userMonth: number; allDay: number; allTime: number }>>`
			SELECT COUNT(DISTINCT "userId")::int AS "users", COALESCE(BOOL_OR("userId" = ${input.userId}), false) AS "member",
				COUNT(*) FILTER (WHERE "userId" = ${input.userId} AND "createdAt" >= ${day})::int AS "steps",
				COALESCE(SUM("providerCostMicros") FILTER (WHERE "userId" = ${input.userId} AND "createdAt" >= ${day}), 0)::float8 AS "userDay",
				COALESCE(SUM("providerCostMicros") FILTER (WHERE "userId" = ${input.userId} AND "createdAt" >= ${month}), 0)::float8 AS "userMonth",
				COALESCE(SUM("providerCostMicros") FILTER (WHERE "createdAt" >= ${day}), 0)::float8 AS "allDay",
				COALESCE(SUM("providerCostMicros"), 0)::float8 AS "allTime"
			FROM "UsageLog" WHERE "requestedModel" = ${FREE_BEDROCK_PICKER_ID} AND "source" = 'bedrock'`;
		if (!spent.member && spent.users >= limits.maxUsers) { return null; }
		if (spent.steps >= limits.stepsPerDay || spent.userDay + estimate > limits.userDayMicros || spent.userMonth + estimate > limits.userMonthMicros
			|| spent.allDay + estimate > limits.allDayMicros || spent.allTime + estimate > limits.allTimeMicros) {
			return null;
		}
		// costMicros is what the user pays: nothing. providerCostMicros is what AWS takes from the credits.
		await tx.usageLog.create({ data: {
			userId: input.userId, requestId: input.requestId, chatId: input.chatId, client: input.client, createdAt: now,
			model: model.id, requestedModel: FREE_BEDROCK_PICKER_ID, source: 'bedrock', region: capabilities.region || process.env.AWS_REGION || 'us-east-1',
			promptTokens: 0, completionTokens: 0, inputPerMillion: price.input, outputPerMillion: price.output,
			costMicros: 0, providerCostMicros: estimate, accounting: 'estimated', costBasis: 'reservation',
		} });
		return body;
	});
}

/** Replaces the estimate with the reported cost. Without usage the estimate stays: AWS may have billed the prompt. */
export async function settleFreeBedrock(requestId: string, usage: ReportedUsage | null) {
	if (!usage) { return; }
	const row = await prisma.usageLog.findUniqueOrThrow({ where: { requestId } });
	const input = row.inputPerMillion ?? 0;
	const cache = modelCapabilities(row.model).cache;
	await prisma.usageLog.update({ where: { requestId }, data: {
		promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens,
		cacheReadTokens: usage.prompt_tokens_details?.cached_tokens || 0, cacheWriteTokens: usage.prompt_tokens_details?.cache_creation_input_tokens || 0,
		providerCostMicros: usageCostMicros(usage, input, row.outputPerMillion ?? 0, input * (cache?.readMultiplier ?? 1), input * (cache?.writeMultiplier ?? 1)),
		accounting: 'reported', costBasis: 'catalog',
	} });
}

/** The provider refused the step, so it costs nothing and does not count. */
export async function releaseFreeBedrock(requestId: string) {
	await prisma.usageLog.deleteMany({ where: { requestId, requestedModel: FREE_BEDROCK_PICKER_ID, accounting: 'estimated' } });
}
