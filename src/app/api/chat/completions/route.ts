import { after, NextRequest, NextResponse } from 'next/server';
import { decryptJWT } from '@/lib/jwt';
import prisma from '@/lib/prisma';
import {
  freeStepHeaders,
  freeStepSnapshot,
  releaseFreeStep,
  reserveFreeStep,
  type FreeStepSnapshot,
} from '@/lib/freeSteps';
import { completeWithBedrock } from '@/lib/llm/bedrock';
import { modelIdForUser } from '@/lib/llm/bedrockAccess';
import { completeWithOpenRouter } from '@/lib/llm/openrouter';
import { lookupOpenRouterGeneration } from '@/lib/llm/openRouterGeneration';
import { completeWithGemini, geminiPickerAllowed, parseGeminiPickerId } from '@/lib/llm/gemini';
import { isTrialPick, PAID_DEEPSEEK_MODEL, paidDeepSeekKey, TRIAL_MODEL, TRIAL_PICKER_ID, trialAllowed, trialDailyLimitMicros, trialDayStart, trialProvider } from '@/lib/llm/trialModel';
import { completeWithNear, isNearId, nearAllowed, nearModel } from '@/lib/llm/near';
import { resolveLlmProvider } from '@/lib/llm/provider';
import { recordModelRequest } from '@/lib/modelRequests';
import { isModelAccessDenied, isRetryableFreeModelFailure, rememberRejected, rememberUnavailable, routeFreeModel } from '@/lib/openRouterStatus';
import { chatIdHeader } from '@/lib/chatIdHeader';
import { BudgetError, reserveBudget, settleBudget } from '@/lib/budget';
import { applyMarkup, markupPercentFor } from '@/lib/billingMarkup';
import { CONTEXT_ERROR_MESSAGE, isContextError } from '@/lib/llm/contextError';
import { providerCreditError } from '@/lib/llm/providerCredit';
import { budgetPrice, managedBody, type BudgetBody } from '@/lib/budgetPricing';
import { NOT_BILLED_HEADER, openRouterResponseMetadata, validUsage, withHost, type OpenRouterResponseMetadata, type ReportedUsage, type StreamMetadata } from '@/lib/budgetPolicy';
import { usageStream } from '@/lib/usageStream';
import { MAX_CHAT_BYTES, screenshotCount } from '@/lib/llm/vision';
import { usageCostMicros } from '@/lib/budgetPolicy';
import { modelCapabilities } from '@/lib/llm/modelCapabilities';
import { isFreeRouterId, isPromoFreeId } from '@/lib/llm/freeModels.js';
import { freeRequestBody, routerCatalog, routerModel, zeroPrice } from '@/lib/llm/openRouterCatalog';
import { requestClient } from '@/lib/requestClient';
import { retryEmptyStream } from '@/lib/llm/emptyStreamRetry';
import { FREE_HOP_WINDOW_MS, freeModelsBusyBody, MAX_FREE_HOPS } from '@/lib/llm/freeModelsBusy';
import { currentModelId, planMarkupPercent, planRouterModels, tariffPlan } from '@/lib/tariffs';
import { FREE_BEDROCK_PICKER_ID, hasPaidAccess, isFreeBedrockPick, releaseFreeBedrock, reserveFreeBedrock, settleFreeBedrock } from '@/lib/freeBedrock';
import { pickFreeModels } from '@/lib/modelPicker';

export const maxDuration = 300;

function freeLimitResponse(snapshot: FreeStepSnapshot) {
  return NextResponse.json({
    error: {
      code: 'free_daily_limit',
      message: `Дневной лимит бесплатных запросов исчерпан (${snapshot.limit} шагов агента). Он обновится в ${snapshot.resetsAt.slice(11, 16)} UTC.`,
      freeSteps: snapshot,
    },
  }, {
    status: 429,
    headers: {
      ...freeStepHeaders(snapshot),
      'Retry-After': String(Math.max(1, Math.ceil((Date.parse(snapshot.resetsAt) - Date.now()) / 1000))),
    },
  });
}

/** The picked Gemini model only; its failure is reported as such and never rerouted to another provider. */
async function pickedGemini(body: Record<string, unknown>, model: string): Promise<Response> {
  const picked = await completeWithGemini(body, [model]);
  return picked?.response ?? Response.json({ error: { code: 'gemini_unavailable', message: 'Gemini сейчас недоступна или исчерпала лимит. Выберите другую модель.' } }, { status: 503 });
}

/** The OpenRouter free model that answers when the free Bedrock model cannot. */
async function freeBedrockSubstitute(images: boolean): Promise<string> {
  const free = pickFreeModels((await routerCatalog()).filter(model => zeroPrice(model) && model.id.endsWith(':free') && (!images || model.architecture?.input_modalities?.includes('image'))));
  if (!free.length) { throw new BudgetError('model_unavailable', 'Бесплатные модели сейчас недоступны. Повторите позже.', 503); }
  return free[0].id;
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const client = requestClient(req.headers.get('x-arni-client'));
  const chatId = chatIdHeader(req.headers);
  let reservedUserId: string | null = null;
  let trackedUserId: string | undefined;
  let trackedModel = 'unknown';
  let routedFrom: string | null = null;
  let budgetReservationId: string | null = null;
  // Bedrock model serving this step free of charge; its cost is booked against the giveaway caps.
  let freeBedrock: string | null = null;
  // The usage row's id. A free answer given after an unclear AWS failure needs its own row next to the kept reservation.
  let usageRequestId = requestId;
  // Provider cost of the prompt alone, charged when an answer ends without usage.
  let promptEstimateMicros: number | undefined;
  let upstreamDispatched = false;
  let requestedModel = 'unknown';
  let trackedSource: string | undefined;
  // Provider that actually served the answer; differs from the routed one when Gemini is the reserve.
  let usageSource = '';
  const track = (statusCode: number, error?: string | null, model = trackedModel) => {
    if (!trackedUserId) {
      return Promise.resolve();
    }
    return recordModelRequest({
      userId: trackedUserId,
      model,
      statusCode,
      durationMs: Date.now() - startedAt,
      error,
      routedFrom,
      requestId, requestedModel, source: trackedSource, client, region: trackedSource === 'bedrock' ? modelCapabilities(trackedModel).region || process.env.AWS_REGION || 'us-east-1' : undefined,
    });
  };
  try {
    // 1. Авторизация
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const token = authHeader.split(' ')[1];
    let jwtPayload;
    try {
      jwtPayload = await decryptJWT(token);
    } catch {
      return NextResponse.json({ error: 'Invalid Token' }, { status: 401 });
    }

    // 2. Получение пользователя и проверка баланса
    const user = await prisma.user.findUnique({
      where: { id: jwtPayload.userId },
    });

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    trackedUserId = user.id;

    if (user.isBanned) {
      await track(403, 'Account is blocked');
      return NextResponse.json({ error: 'Account is blocked' }, { status: 403 });
    }

    // OpenRouter's :free variants do not spend Arni's paid-model allowance.
    // Bedrock подменяет модель на inference profile Claude и не тратит квоту :free.
    let body;
    try {
      const raw = await req.text();
      if (Buffer.byteLength(raw) > MAX_CHAT_BYTES) { return NextResponse.json({ error: 'Request exceeds 3.8 MB; resize screenshots' }, { status: 413 }); }
      body = JSON.parse(raw);
    } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }); }
    const budget = await prisma.accountBudget.findUnique({ where: { userId: user.id } });
    let freeSteps: FreeStepSnapshot | null = null;
    // The free Bedrock model: one of the daily free steps, within its own caps. Past a cap, on a paying
    // account, or with a screenshot (the model reads text only), the step goes to an OpenRouter free model instead.
    const freeBedrockPick = isFreeBedrockPick(body.model);
    if (freeBedrockPick) {
      requestedModel = FREE_BEDROCK_PICKER_ID;
      freeSteps = await reserveFreeStep(user.id);
      if (!freeSteps) {
        const fresh = await prisma.user.findUnique({ where: { id: user.id } });
        await track(429, 'free_daily_limit');
        return freeLimitResponse(freeStepSnapshot(fresh ?? user));
      }
      reservedUserId = user.id;
      const hasImage = Array.isArray(body.messages) && body.messages.some((message: { content?: unknown }) =>
        Array.isArray(message?.content) && message.content.some((part: { type?: unknown }) => part?.type === 'image_url'));
      const reservation = hasImage || hasPaidAccess(budget) ? null : await reserveFreeBedrock({ userId: user.id, requestId, chatId, client, body });
      freeBedrock = reservation?.model ?? null;
      if (reservation) { body = reservation; } else { body.model = await freeBedrockSubstitute(hasImage); }
    }
    // Explicit catalog IDs determine the route; account preference only chooses a default.
    let provider = isNearId(body.model) ? 'near' : typeof body.model === 'string' && (body.model.includes('/') || body.model.endsWith(':free')) ? 'openrouter' : resolveLlmProvider('BEDROCK');
    trackedSource = usageSource = provider;
    if (!freeBedrockPick) { requestedModel = typeof body.model === 'string' ? body.model.slice(0, 200) : 'unknown'; }
    // A retired DeepSeek id is served by its successor; the log keeps what the client asked for.
    if (typeof body.model === 'string') { body.model = currentModelId(body.model); }
    body = managedBody(body as BudgetBody, true);
    if (budget && (typeof body.model !== 'string' || !body.model || body.model.length > 200)) {
      throw new BudgetError('invalid_model', 'Выберите модель.', 400);
    }
    if (provider === 'near' && (!budget || !nearAllowed(user.email) || !nearModel(body.model))) {
      throw new BudgetError('model_unavailable', 'Модель отсутствует в текущем каталоге. Обновите список моделей.', 400);
    }
    const images = screenshotCount(body.messages || []);
    // A picker id (`gemini/<model>:free`) goes straight to Google for accounts that were given it.
    const geminiPick = typeof body.model === 'string' ? parseGeminiPickerId(body.model) : null;
    if (geminiPick) {
      if (!geminiPickerAllowed(user.email)) { throw new BudgetError('model_unavailable', 'Модель отсутствует в текущем каталоге. Обновите список моделей.', 400); }
      trackedSource = usageSource = 'gemini';
    }
    // DeepSeek for paying accounts: billed from their budget like a Bedrock model.
    const paidDeepSeek = provider === 'openrouter' && Boolean(budget) && body.model === PAID_DEEPSEEK_MODEL;
    // A plan holder also gets the plan's paid OpenRouter models; reserveBudget decides which wallet pays.
    const plan = budget?.planId ? tariffPlan(budget.planId) : null;
    const paidPlanModel = provider === 'openrouter' && plan != null && typeof body.model === 'string' && planRouterModels(plan).includes(body.model);
    const paidRouter = paidDeepSeek || paidPlanModel;
    // Paid DeepSeek test (`arni-trial/...:free`): named accounts only, capped per account per UTC day.
    const trialPick = isTrialPick(body.model);
    if (trialPick) {
      if (!trialAllowed(user.email)) { throw new BudgetError('model_unavailable', 'Модель отсутствует в текущем каталоге. Обновите список моделей.', 400); }
      const dayStart = trialDayStart();
      const spent = await prisma.usageLog.aggregate({ _sum: { costMicros: true }, where: { userId: user.id, requestedModel: TRIAL_PICKER_ID, createdAt: { gte: dayStart } } });
      if ((spent._sum.costMicros ?? 0) >= trialDailyLimitMicros()) {
        throw new BudgetError('trial_daily_limit', 'Дневной лимит теста DeepSeek исчерпан. Он обновится в 00:00 UTC.', 429, new Date(dayStart.getTime() + 86_400_000).toISOString());
      }
      body.model = TRIAL_MODEL;
    }
    let isFreeModel = provider === 'openrouter' && typeof body.model === 'string' && isFreeRouterId(body.model);
    if (provider === 'openrouter' && !geminiPick) {
      await routerModel(body.model, images > 0);
      if (isFreeModel) { body.provider = { max_price: { prompt: 0, completion: 0, request: 0 }, require_parameters: true }; }
      if (trialPick) { body.provider = trialProvider(); body.usage = { include: true }; }
    }
    trackedModel = typeof body.model === 'string' && body.model ? body.model : 'unknown';

    // Paid OpenRouter models are disabled: Arni pays for them in cash. Paid usage goes
    // through Bedrock (AWS credits). OpenRouter serves :free variants, reviewed $0 promo models, DeepSeek (test and paying accounts)
    // and the models of a plan the account bought.
    if (provider === 'openrouter' && !isFreeModel && !trialPick && !paidRouter) {
      const message = 'Платные модели OpenRouter отключены. Выберите модель AWS Bedrock или бесплатную модель.';
      await track(403, message);
      return NextResponse.json({
        error: { code: 'paid_openrouter_disabled', message },
      }, { status: 403 });
    }

    if (!budget && !freeBedrock && provider === 'bedrock' && user.tokenBalance <= 0) {
      const message = 'На балансе закончились токены для Claude через Bedrock.';
      await track(402, message);
      return NextResponse.json({
        error: { code: 'insufficient_tokens', message },
      }, { status: 402 });
    }

    let forcedBedrockModel: string | undefined = freeBedrock ?? undefined;
    if (provider === 'bedrock' && !freeBedrock && (budget || await prisma.bedrockModel.count() > 0)) {
      const allowed = await modelIdForUser(user.id, user.bedrockModelId, budget ? body.model : undefined);
      if (!allowed) {
        const message = 'Модель Bedrock не разрешена для этого аккаунта. Обновите список моделей или обратитесь к администратору.';
        await track(403, message);
        return NextResponse.json({
          error: { code: 'model_disabled', message },
        }, { status: 403 });
      }
      forcedBedrockModel = allowed;
      trackedModel = allowed;
      body.model = allowed;
    }

    // A promotional $0 model does not spend the daily step counter. A later fallback onto a :free model does.
    const spendsFreeStep = isFreeModel && typeof body.model === 'string' && !isPromoFreeId(body.model);
    if (spendsFreeStep && !reservedUserId) {
      freeSteps = await reserveFreeStep(user.id);
      if (!freeSteps) {
        const fresh = await prisma.user.findUnique({ where: { id: user.id } });
        await track(429, 'free_daily_limit');
        return freeLimitResponse(freeStepSnapshot(fresh ?? user));
      }
      reservedUserId = user.id;
    }

    // 3. Подготовка запроса для OpenRouter
    
    // Включаем встроенный подсчет токенов для стриминга (OpenAI совместимый параметр)
    if (body.stream) {
      body.stream_options = { include_usage: true };
    }

    // A red :free model is sent to the next green or yellow model in picker order.
    // Bedrock and paid models are left untouched.
    if (spendsFreeStep && !geminiPick && typeof body.model === 'string') {
      const candidates = (await routerCatalog()).filter(model => zeroPrice(model) && (!images || model.architecture?.input_modalities?.includes('image'))).map(model => model.id);
      const routed = await routeFreeModel(body.model, candidates);
      if (routed.routedFrom) {
        routedFrom = routed.routedFrom;
        body.model = routed.model;
        trackedModel = routed.model;
      }
    }

    // 4. Выбранный провайдер. Ответ всегда в формате OpenAI, чтобы редактор не менялся.
    // The DeepSeek test is paid by Arni, not from the account's budget.
    if (budget && !isFreeModel && !trialPick && !freeBedrock) {
      const model = forcedBedrockModel || body.model;
      if (typeof model !== 'string' || !model) { throw new BudgetError('invalid_model', 'Выберите модель.', 400); }
      const price = await budgetPrice(body, provider, model);
      const markupPercent = planMarkupPercent(plan, model) ?? await markupPercentFor({ source: provider, model, operation: 'chat' });
      const reservation = await reserveBudget(user.id, model, provider, applyMarkup(price.reservedMicros, markupPercent), price.input, price.output,
        { requestId, requestedModel, chatId, client, markupPercent, cacheReadPerMillion: price.cacheReadPerMillion, cacheWritePerMillion: price.cacheWritePerMillion, imageCount: images, region: provider === 'bedrock' ? modelCapabilities(trackedModel).region || process.env.AWS_REGION || 'us-east-1' : undefined });
      budgetReservationId = reservation.id;
      promptEstimateMicros = price.promptMicros;
      if (paidRouter) { body.usage = { include: true }; }
    }
    let catalogPrice = provider === 'bedrock' && forcedBedrockModel
      ? await prisma.bedrockModel.findUnique({ where: { id: forcedBedrockModel } }) : null;
    const deepSeekKey = paidRouter ? paidDeepSeekKey() : trialPick ? process.env.OPENROUTER_TRIAL_API_KEY : undefined;
    upstreamDispatched = true;
    let response = provider === 'bedrock'
      ? await completeWithBedrock(body, forcedBedrockModel, catalogPrice)
      : provider === 'near' ? await completeWithNear(body)
      : geminiPick ? await pickedGemini(body, geminiPick)
      : await completeWithOpenRouter(await freeRequestBody(body), deepSeekKey);

    // The free Bedrock step failed: an OpenRouter free model answers under the same free step. A refusal costs
    // nothing and releases the reservation; after a timeout or a lost connection AWS may have billed, so it stays.
    // A context overflow stays an error, because the same history will not fit elsewhere either.
    if (freeBedrock && !response.ok) {
      const errorText = await response.clone().text();
      if (!isContextError(response.status, errorText)) {
        if (response.headers.get(NOT_BILLED_HEADER) || response.status < 500 && response.status !== 408) { await releaseFreeBedrock(requestId); }
        else { usageRequestId = `${requestId}-free`; }
        await track(response.status, errorText);
        freeBedrock = null;
        forcedBedrockModel = undefined;
        catalogPrice = null;
        provider = 'openrouter';
        trackedSource = usageSource = provider;
        isFreeModel = true;
        const substitute = await freeBedrockSubstitute(false);
        const candidates = (await routerCatalog()).filter(model => zeroPrice(model)).map(model => model.id);
        body.model = trackedModel = (await routeFreeModel(substitute, candidates)).model;
        body.provider = { max_price: { prompt: 0, completion: 0, request: 0 }, require_parameters: true };
        response = await completeWithOpenRouter(await freeRequestBody(body));
      }
    }

    // OpenRouter refuses busy free models with 429. Each refusal is logged, then the next healthy
    // free model is tried, a few times at most, then Google's free tier, then the free Bedrock model.
    const freeRefusal = async () => await isRetryableFreeModelFailure(response)
      || response.status === 403 && isModelAccessDenied(403, await response.clone().text());
    if (isFreeModel && !geminiPick && await freeRefusal()) {
      const failedModel = trackedModel;
      const tried = new Set<string>();
      let dailyCap = false;
      let refused = true;
      while (refused) {
        const errorText = await response.text();
        await track(response.status, errorText, trackedModel);
        if (response.status === 403) { rememberRejected(trackedModel); } else { rememberUnavailable(trackedModel); }
        tried.add(trackedModel);
        // The daily :free cap belongs to the whole OpenRouter account: another :free model would be refused too.
        dailyCap = response.status === 429 && errorText.includes('free-models-per-day');
        if (dailyCap || tried.size > MAX_FREE_HOPS || Date.now() - startedAt > FREE_HOP_WINDOW_MS) { break; }
        const candidates = (await routerCatalog()).filter(model => zeroPrice(model) && !tried.has(model.id) && (!images || model.architecture?.input_modalities?.includes('image'))).map(model => model.id);
        const routed = await routeFreeModel(trackedModel, candidates);
        if (!routed.routedFrom || tried.has(routed.model)) { break; }
        // The first call was a promo model and spent no step. The :free fallback uses the shared quota.
        if (!reservedUserId && routed.model.endsWith(':free')) {
          const step = await reserveFreeStep(user.id);
          if (!step) { break; }
          freeSteps = step;
          reservedUserId = user.id;
        }
        routedFrom = failedModel;
        body.model = routed.model;
        trackedModel = routed.model;
        response = await completeWithOpenRouter(await freeRequestBody(body));
        refused = await freeRefusal();
      }
      // Google's free tier is the reserve when OpenRouter has nothing left to try.
      if (refused) {
        if (!reservedUserId && process.env.GEMINI_API_KEY) {
          const step = await reserveFreeStep(user.id);
          if (step) {
            freeSteps = step;
            reservedUserId = user.id;
          }
        }
        const sharedFallback = Boolean(reservedUserId) || !isPromoFreeId(String(body.model));
        const reserve = sharedFallback ? await completeWithGemini(body) : null;
        if (reserve) {
          routedFrom = failedModel;
          trackedModel = reserve.model;
          trackedSource = usageSource = 'gemini';
          response = reserve.response;
          refused = false;
        }
      }
      // The last resort is the free Bedrock model, paid by AWS credits within its own caps. It reads text only,
      // and it was already asked when the chat picked it.
      if (refused && !freeBedrockPick && !images && !hasPaidAccess(budget)) {
        if (!reservedUserId) {
          const step = await reserveFreeStep(user.id);
          if (step) {
            freeSteps = step;
            reservedUserId = user.id;
          }
        }
        const reservation = reservedUserId ? await reserveFreeBedrock({ userId: user.id, requestId, chatId, client, body }).catch(error => {
          // A request this model cannot take is still only a busy answer for the user.
          if (error instanceof BudgetError) { return null; }
          throw error;
        }) : null;
        if (reservation?.model) {
          const row = await prisma.bedrockModel.findUnique({ where: { id: reservation.model } });
          const answer = await completeWithBedrock(reservation, reservation.model, row);
          trackedSource = 'bedrock';
          trackedModel = reservation.model;
          if (answer.ok) {
            body = reservation;
            routedFrom = failedModel;
            freeBedrock = forcedBedrockModel = reservation.model;
            catalogPrice = row;
            provider = usageSource = 'bedrock';
            response = answer;
            refused = false;
          } else {
            // Same rule as above: an unclear failure may have been billed, so its reservation stays.
            if (answer.headers.get(NOT_BILLED_HEADER) || answer.status < 500 && answer.status !== 408) { await releaseFreeBedrock(requestId); }
            await track(answer.status, await answer.text());
          }
        }
      }
      if (refused) {
        if (budgetReservationId) { await settleBudget(budgetReservationId, null); }
        if (reservedUserId) {
          freeSteps = await releaseFreeStep(reservedUserId);
          reservedUserId = null;
        }
        return new NextResponse(freeModelsBusyBody(dailyCap), {
          status: 429,
          headers: { 'Content-Type': 'application/json', ...(freeSteps ? freeStepHeaders(freeSteps) : {}) },
        });
      }
    }

    const servedModel = response.headers.get('X-Llm-Model') || forcedBedrockModel || body.model || trackedModel;

    if (!response.ok) {
      if (budgetReservationId) { // NEAR answered with an error instead of a completion: the user pays nothing, whatever the status.
        await settleBudget(budgetReservationId, null, provider === 'near' || response.status >= 400 && response.status < 500 && response.status !== 408, servedModel); }
      // Only a context overflow gets here with a free Bedrock step: refused before any work.
      if (freeBedrock) { await releaseFreeBedrock(requestId); }
      const errorText = await response.text();
      await track(response.status, errorText, servedModel);
      if (reservedUserId) {
        freeSteps = await releaseFreeStep(reservedUserId);
        reservedUserId = null;
      }
      // The log keeps OpenRouter's own text; the client is told that the fault is on Arni's side.
      const creditError = providerCreditError(usageSource, response.status, errorText);
      if (creditError) {
        return new NextResponse(creditError.body, {
          status: creditError.status,
          headers: { 'Content-Type': 'application/json', ...(freeSteps ? freeStepHeaders(freeSteps) : {}) },
        });
      }
      // A provider's context overflow reads as a generic failure; retrying the same request never helps.
      const contextOverflow = isContextError(response.status, errorText);
      return new NextResponse(contextOverflow ? JSON.stringify({ error: { code: 'context_too_large', message: CONTEXT_ERROR_MESSAGE } }) : errorText, {
        status: contextOverflow ? 400 : response.status,
        headers: freeSteps ? freeStepHeaders(freeSteps) : undefined,
      });
    }

    // OpenRouter sometimes closes a stream before the first answer event (2026-11-23: 26 of 739
    // DeepSeek requests ended without usage). Nothing reached the client yet, so it is asked once more.
    if (body.stream && usageSource === 'openrouter') {
      const held = await retryEmptyStream(response, async () => completeWithOpenRouter(await freeRequestBody(body), deepSeekKey));
      if (held.retried) { await track(502, 'Upstream stream ended before the first answer event; requested once more', servedModel); }
      response = held.response;
    }

    if (freeBedrockPick && !freeBedrock) { routedFrom = FREE_BEDROCK_PICKER_ID; }
    await track(response.status, null, servedModel);
    // The client shows which model actually answered when a free model was replaced.
    const servedHeaders: Record<string, string> = routedFrom ? { 'X-Arni-Served-Model': servedModel, 'X-Arni-Routed-From': routedFrom } : {};

    // Шаг уже зарезервирован: ответ OpenRouter принят, даже если поток оборвётся.
    reservedUserId = null;

    const persistUsage = async (usage: ReportedUsage | null, metadata?: OpenRouterResponseMetadata, providerLookup = false) => {
      if (freeBedrock) {
        await settleFreeBedrock(requestId, usage);
        return;
      }
      if (budgetReservationId) {
        await settleBudget(budgetReservationId, usage, false, servedModel, { ...metadata, providerLookup, promptEstimateMicros });
        return;
      }
      const missingUsage = !usage || (trialPick && usage.cost === undefined);
      // The DeepSeek test is logged like a free model, with OpenRouter's reported cost and serving host.
      const logOnly = isFreeModel || trialPick;
      if (!usage && !logOnly) { return; }
      usage ??= { prompt_tokens: 0, completion_tokens: 0 };
      const promptTokens = usage.prompt_tokens;
      const completionTokens = usage.completion_tokens;
      const input = catalogPrice?.inputPerMillion; const output = catalogPrice?.outputPerMillion;
      const measuredCost = isFreeModel ? 0 : provider === 'openrouter' && usage.cost !== undefined ? Math.ceil(usage.cost * 1_000_000)
        : input != null && output != null ? usageCostMicros(usage, input, output, input * (modelCapabilities(servedModel).cache?.readMultiplier ?? 1), input * (modelCapabilities(servedModel).cache?.writeMultiplier ?? 1)) : null;
      const data = { userId: user.id, chatId, client, cacheReadTokens: usage.prompt_tokens_details?.cached_tokens || 0, cacheWriteTokens: usage.prompt_tokens_details?.cache_creation_input_tokens || 0, model: servedModel, requestedModel, requestId: usageRequestId, promptTokens, completionTokens, source: usageSource,
        imageCount: images, region: provider === 'bedrock' ? modelCapabilities(trackedModel).region || process.env.AWS_REGION || 'us-east-1'
          : usageSource === 'openrouter' ? usage.host ?? metadata?.host : null,
        generationId: metadata?.generationId, finishReason: metadata?.finishReason, streamError: metadata?.streamError,
        inputPerMillion: input, outputPerMillion: output, costMicros: measuredCost,
        accounting: logOnly ? missingUsage ? 'estimated' : 'reported' : 'legacy',
        costBasis: providerLookup ? 'provider_lookup' : measuredCost == null ? null : isFreeModel ? 'catalog' : provider === 'openrouter' ? 'provider' : 'catalog' };
      if (logOnly) { await prisma.usageLog.create({ data }); }
      else {
        await prisma.$transaction([
          prisma.user.update({ where: { id: user.id }, data: { tokenBalance: { decrement: promptTokens + completionTokens } } }),
          prisma.usageLog.create({ data }),
        ]);
      }
    };

    let lookupAfterResponse: (() => Promise<void>) | undefined;
    const recordUsage = async (usage: ReportedUsage | null, responseMetadata?: OpenRouterResponseMetadata | StreamMetadata) => {
      const metadata = usageSource === 'openrouter' ? responseMetadata : undefined;
      if (metadata) {
        const diagnostic = {
          requestId, model: servedModel, host: metadata.host ?? usage?.host ?? null, generationId: metadata.generationId ?? null,
          finishReason: metadata.finishReason ?? null, streamError: metadata.streamError ?? null,
        };
        if ('completed' in metadata && (!metadata.completed || metadata.streamError)) {
          console.error('OpenRouter stream interrupted', JSON.stringify(diagnostic));
        }
        if (metadata.finishReason === 'length') {
          console.warn('OpenRouter output limit reached', JSON.stringify(diagnostic));
        }
      }
      const generationId = metadata?.generationId;
      if (deepSeekKey && generationId && usage?.cost === undefined) {
        lookupAfterResponse = async () => {
          const reported = await lookupOpenRouterGeneration(generationId, deepSeekKey);
          await persistUsage(reported ?? usage, metadata, reported !== null);
        };
        return;
      }
      await persistUsage(usage, metadata);
    };

    // 5. Обработка стриминга и перехват использования токенов
    if (body.stream) {
      if (!response.body) { await recordUsage(null, { completed: false, streamError: 'empty_stream' }); throw new Error('Empty upstream stream'); }
      const monitored = usageStream(response.body, recordUsage);
      after(async () => {
        await monitored.completed;
        await lookupAfterResponse?.();
      });
      return new NextResponse(monitored.stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          ...servedHeaders,
          ...(freeSteps ? freeStepHeaders(freeSteps) : {}),
        },
      });
    }

    // 6. Обработка обычного (не потокового) запроса
    const json = await response.json();
    await recordUsage(withHost(validUsage(json.usage), json.provider), openRouterResponseMetadata(json));
    if (lookupAfterResponse) { after(lookupAfterResponse); }

    return NextResponse.json(json, {
      headers: { ...servedHeaders, ...(freeSteps ? freeStepHeaders(freeSteps) : {}) },
    });

  } catch (error) {
    if (budgetReservationId) {
      try { await settleBudget(budgetReservationId, null, !upstreamDispatched); }
      catch { console.error('Budget remains pending; reconciliation required'); }
    }
    if (freeBedrock && !upstreamDispatched) {
      try { await releaseFreeBedrock(requestId); }
      catch { console.error('Free Bedrock estimate stays booked'); }
    }
    if (reservedUserId) {
      try {
        await releaseFreeStep(reservedUserId);
      } catch (releaseError) {
        console.error('Failed to release free step:', releaseError);
      }
    }
    if (error instanceof BudgetError) {
      await track(error.status, error.code);
      return NextResponse.json({ error: { code: error.code, message: error.message, resetsAt: error.resetsAt } }, {
        status: error.status,
        headers: error.resetsAt ? { 'Retry-After': String(Math.max(1, Math.ceil((Date.parse(error.resetsAt) - Date.now()) / 1000))) } : undefined,
      });
    }
    console.error('Chat completions failed');
    await track(500, error instanceof Error ? error.message : 'Internal Server Error');
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
