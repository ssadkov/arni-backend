import assert from 'node:assert/strict';
import test from 'node:test';
import { canShowTopUp, isPlanActive, renderBilling, type BillingPayload, type CurrentPlan, type PlanOffer } from './billing.ts';

function offer(overrides: Partial<PlanOffer> = {}): PlanOffer {
  return {
    id: 'entry',
    title: 'Старт',
    monthRub: 990,
    yearRub: 9990,
    models: ['DeepSeek V4.1 Flash', 'GPT-6 Luna', 'Claude Haiku 5.5'],
    month: true,
    year: true,
    imageQualities: ['medium'],
    amazonBonusRub: 495,
    ...overrides,
  };
}

function activePlan(overrides: Partial<CurrentPlan> = {}): CurrentPlan {
  return {
    id: 'entry',
    title: 'Старт',
    active: true,
    models: ['DeepSeek V4.1 Flash', 'GPT-6 Luna', 'Claude Haiku 5.5'],
    paidUntil: '2099-01-01T00:00:00.000Z',
    periodEndsAt: '2099-01-01T00:00:00.000Z',
    periodLeftMicros: 5_000_000,
    periodGrantedMicros: 10_000_000,
    amazonLeftMicros: 2_500_000,
    amazonGrantedMicros: 5_000_000,
    ...overrides,
  };
}

function basePayload(overrides: Partial<BillingPayload> = {}): BillingPayload {
  return {
    rates: { RUB: 100 },
    checkoutReady: true,
    budget: {
      balanceMicros: 0,
      enabled: true,
      expired: false,
      validUntil: '2099-01-01T00:00:00.000Z',
      limitsEnabled: false,
    },
    entries: [],
    usage: [],
    tariffs: [],
    plansOpen: true,
    plans: [
      offer(),
      offer({
        id: 'main',
        title: 'Профи',
        monthRub: 2990,
        yearRub: 29990,
        models: ['DeepSeek V4.1 Flash', 'GPT-6 Luna', 'Claude Haiku 5.5', 'Claude Sonnet 5.5', 'GPT-6.2 Sol', 'Kimi K2.5'],
        imageQualities: ['medium', 'high', 'max'],
        amazonBonusRub: 1495,
      }),
    ],
    plan: null,
    ...overrides,
  };
}

test('canShowTopUp hides top-up when tariffs are open and user has no active plan', () => {
  assert.equal(canShowTopUp(true, null), false);
  assert.equal(canShowTopUp(true, activePlan({ active: false, paidUntil: '2020-01-01T00:00:00.000Z' })), false);
  assert.equal(canShowTopUp(false, null), true);
  assert.equal(canShowTopUp(undefined, null), true);
  assert.equal(canShowTopUp(true, activePlan()), true);
  assert.equal(isPlanActive(activePlan()), true);
  assert.equal(isPlanActive(null), false);
});

test('renderBilling renames Тарифы to Цены моделей and hides top-up tab when plans are open without an active plan', () => {
  const html = renderBilling(basePayload(), 'plan');
  assert.match(html, />Цены моделей</);
  assert.doesNotMatch(html, />Тарифы</);
  assert.doesNotMatch(html, /data-billing-section="topup"/);

  const topupHtml = renderBilling(basePayload(), 'topup');
  assert.match(topupHtml, /Пополнение баланса доступно после подключения тарифа/);
  assert.match(topupHtml, /data-billing-section="plan"[^>]*>Выбрать тариф</);
  assert.doesNotMatch(topupHtml, /id="start-checkout"/);
});

test('renderBilling shows separate quota cards for main plan and Amazon bonus, dynamic models, and updated copy', () => {
  const html = renderBilling(basePayload({
    plan: activePlan({ amazonModels: ['GLM 5', 'Claude Haiku 4.5', 'картинки Stability'] }),
  }), 'plan');
  assert.equal((html.match(/class="plan-quota-card/g) || []).length, 2);
  assert.match(html, /class="plan-quota-card is-bonus"/);
  assert.match(html, /Бонус Amazon \(бесплатно\)/);
  assert.match(html, /Модели бонуса: GLM 5, Claude Haiku 4\.5, картинки Stability\./);
  assert.match(html, /на модели AWS Bedrock и картинки/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="50"/);
  assert.match(html, /В этом периоде осталось <strong>50%<\/strong>/);
  assert.match(html, /Осталось <strong>50%<\/strong>/);
  assert.doesNotMatch(html, /В этом периоде осталось <strong>[^<]*₽/);
  assert.doesNotMatch(html, /Остаток <strong>0/);
  assert.match(html, /data-billing-section="topup"/);

  const expensesHtml = renderBilling(basePayload({ plan: activePlan() }), 'expenses');
  assert.match(expensesHtml, /в периоде осталось <strong>50%<\/strong>/);
});

test('renderBilling distinguishes renew vs switch cards and shows burn warning when period credit remains', () => {
  const html = renderBilling(basePayload({ plan: activePlan() }), 'plan');
  assert.match(html, /Старт · ваш тариф/);
  assert.match(html, /Продлить на 30 дней · 990 ₽/);
  assert.match(html, /Продлить на год · 9\s?990 ₽/);
  assert.match(html, /Перейти · 2\s?990 ₽ \/ 30 дн\./);
  assert.match(html, /При смене тарифа неиспользованный остаток текущего периода сгорит/);

  const zeroLeftHtml = renderBilling(basePayload({ plan: activePlan({ periodLeftMicros: 0 }) }), 'plan');
  assert.doesNotMatch(zeroLeftHtml, /неиспользованный остаток текущего периода сгорит/);
});
