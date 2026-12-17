export type BillingPayload = {
  rates: { RUB: number | null };
  checkoutReady: boolean;
  budget: { balanceMicros: number; enabled: boolean; expired: boolean; validUntil: string; limitsEnabled: boolean } | null;
  entries: Array<{ id: string; kind: string; amountMicros: number; rubKopecks: number | null; note: string; createdAt: string; bonus?: boolean }>;
  usage: Array<{ id: string; model: string; createdAt: string; costMicros: number | null; providerCostMicros: number | null; promptTokens: number; completionTokens: number; walletMicros?: number }>;
  tariffs: Array<{
    id: string; name: string; provider: string;
    input: string | null; output: string | null;
    inputAmount: number | null; outputAmount: number | null;
  }>;
  /** Absent on an older API. */
  plansOpen?: boolean;
  plans?: PlanOffer[];
  plan?: CurrentPlan | null;
};

export type PlanOffer = {
  id: string;
  title: string;
  monthRub: number;
  yearRub: number;
  models: string[];
  month: boolean;
  year: boolean;
  imageQualities?: string[];
  amazonBonusRub?: number;
};
export type CurrentPlan = {
  id: string;
  title: string;
  active?: boolean;
  models: string[];
  paidUntil: string | null;
  periodEndsAt: string | null;
  periodLeftMicros: number;
  periodGrantedMicros: number;
  amazonLeftMicros: number;
  amazonGrantedMicros?: number;
  amazonModels?: string[];
};

export function isPlanActive(plan: CurrentPlan | null | undefined, now = Date.now()): boolean {
  if (!plan) {
    return false;
  }
  if (typeof plan.active === 'boolean') {
    return plan.active;
  }
  return Boolean(plan.paidUntil && now < Date.parse(plan.paidUntil));
}

export function canShowTopUp(plansOpen: boolean | undefined, plan: CurrentPlan | null | undefined, now = Date.now()): boolean {
  return !plansOpen || isPlanActive(plan, now);
}

function remainingPercent(left: number, granted: number): number {
  return granted > 0 ? Math.max(0, Math.min(100, Math.round(left / granted * 100))) : 0;
}

export function planRemainingPercent(plan: CurrentPlan): number {
  return remainingPercent(plan.periodLeftMicros, plan.periodGrantedMicros);
}

export type TariffSortKey = 'name' | 'provider' | 'output' | 'input';

const tariffSort: { key: TariffSortKey; dir: 'asc' | 'desc' } = { key: 'name', dir: 'asc' };

export function toggleTariffSort(key: TariffSortKey) {
  if (tariffSort.key === key) {
    tariffSort.dir = tariffSort.dir === 'asc' ? 'desc' : 'asc';
    return;
  }
  tariffSort.key = key;
  tariffSort.dir = 'asc';
}

const SECTIONS = [
  ['plan', 'Тариф'],
  ['topup', 'Пополнить'],
  ['payments', 'Пополнения'],
  ['expenses', 'Расходы'],
  ['tariffs', 'Цены моделей'],
] as const;

export type BillingSection = typeof SECTIONS[number][0];

export function billingSection(hash: string): BillingSection | null {
  const name = hash.replace(/^#/, '');
  return SECTIONS.some(item => item[0] === name) ? name as BillingSection : null;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));
}

const TARIFF_COLUMNS: Array<[TariffSortKey, string]> = [
  ['name', 'Модель'],
  ['provider', 'Провайдер'],
  ['output', 'Исходящие'],
  ['input', 'Входящие'],
];

function tariffTable(rows: BillingPayload['tariffs']) {
  const direction = tariffSort.dir === 'asc' ? 1 : -1;
  const sorted = [...rows].sort((left, right) => {
    const key = tariffSort.key;
    if (key === 'name' || key === 'provider') {
      return left[key].localeCompare(right[key], 'ru') * direction;
    }
    const leftAmount = left[key === 'output' ? 'outputAmount' : 'inputAmount'];
    const rightAmount = right[key === 'output' ? 'outputAmount' : 'inputAmount'];
    if (leftAmount == null && rightAmount == null) { return 0; }
    if (leftAmount == null) { return 1; }
    if (rightAmount == null) { return -1; }
    return (leftAmount - rightAmount) * direction;
  });
  const head = TARIFF_COLUMNS.map(([key, label]) => {
    const active = tariffSort.key === key;
    const mark = active ? (tariffSort.dir === 'asc' ? ' ↑' : ' ↓') : '';
    return `<th aria-sort="${active ? (tariffSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" data-tariff-sort="${key}">${label}${mark}</button></th>`;
  }).join('');
  const body = sorted.map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.provider)}</td><td>${escapeHtml(row.output ?? '—')}</td><td>${escapeHtml(row.input ?? '—')}</td></tr>`).join('');
  return `<p class="muted">Цены за 1 млн токенов. Для изображений цена за одну картинку стоит в столбце «Исходящие».</p><div class="billing-table-wrap"><table class="billing-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function rub(micros: number, rate: number | null) {
  if (!rate) {
    return `$${(micros / 1_000_000).toFixed(2)}`;
  }
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 }).format(micros / 1_000_000 * rate);
}

function when(value: string) {
  return new Date(value).toLocaleString('ru-RU', { timeZone: 'Asia/Qyzylorda' });
}

function day(value: string | null) {
  return value ? new Date(value).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Qyzylorda' }) : '—';
}

function rubles(value: number) {
  return `${value.toLocaleString('ru-RU')} ₽`;
}

/** Tariff tab: what is bought and left now, then the plans on sale with month and year buttons. */
function planSection(payload: BillingPayload, rate: number | null) {
  const current = payload.plan;
  const activeCurrent = isPlanActive(current);
  let html = '';
  if (current && activeCurrent) {
    const pct = planRemainingPercent(current);
    const barClass = pct <= 0 ? ' is-exhausted' : pct <= 20 ? ' is-warning' : '';
    const amazonModelsText = current.amazonModels?.length ? current.amazonModels.join(', ') : 'модели AWS Bedrock и картинки';
    const amazonCard = current.amazonLeftMicros > 0
      ? (current.amazonGrantedMicros ?? 0) > 0
        ? (() => {
            const amazonPct = remainingPercent(current.amazonLeftMicros, current.amazonGrantedMicros!);
            const amazonBarClass = amazonPct <= 0 ? ' is-exhausted' : amazonPct <= 20 ? ' is-warning' : '';
            return `<div class="plan-quota-card is-bonus"><p><strong>Бонус Amazon (бесплатно)</strong> · не тратит основной тариф</p>`
              + `<div class="plan-progress" role="progressbar" aria-valuenow="${amazonPct}" aria-valuemin="0" aria-valuemax="100" aria-label="Бонус Amazon"><div class="plan-progress-fill${amazonBarClass}" style="width:${amazonPct}%"></div></div>`
              + `<p>Осталось <strong>${amazonPct}%</strong>, до ${escapeHtml(day(current.periodEndsAt))}.</p>`
              + `<p class="muted">Модели бонуса: ${escapeHtml(amazonModelsText)}.</p></div>`;
          })()
        : `<div class="plan-quota-card is-bonus"><p><strong>Бонус Amazon (бесплатно)</strong> · <strong>${rub(current.amazonLeftMicros, rate)}</strong></p>`
          + `<p class="muted">Модели бонуса: ${escapeHtml(amazonModelsText)}.</p></div>`
      : '';
    html += `<div class="plan-current">`
      + `<div class="plan-quota-card"><p><strong>Тариф «${escapeHtml(current.title)}»</strong> · оплачен до ${escapeHtml(day(current.paidUntil))}.</p>`
      + `<div class="plan-progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Остаток периода"><div class="plan-progress-fill${barClass}" style="width:${pct}%"></div></div>`
      + `<p>В этом периоде осталось <strong>${pct}%</strong>, до ${escapeHtml(day(current.periodEndsAt))}. Остаток периода не переносится.</p>`
      + `<p class="muted">Модели тарифа: ${escapeHtml(current.models.join(', '))}.</p></div>`
      + amazonCard
      + (payload.budget && payload.budget.balanceMicros > 0 ? `<p>Дополнительный баланс (не сгорает): <strong>${rub(payload.budget.balanceMicros, rate)}</strong>.</p>` : '')
      + `</div>`;
  } else if (current) {
    html += `<div class="plan-current"><p><strong>Тариф «${escapeHtml(current.title)}»</strong> закончился ${escapeHtml(day(current.paidUntil))}. Выберите период ниже, чтобы продлить доступ к моделям тарифа.</p>`
      + (payload.budget && payload.budget.balanceMicros > 0 ? `<p>Дополнительный баланс (не сгорает): <strong>${rub(payload.budget.balanceMicros, rate)}</strong>.</p>` : '')
      + '</div>';
  }
  const offers = payload.plans ?? [];
  if (!payload.plansOpen || offers.length === 0) {
    return html || '<p class="muted">Тарифы скоро появятся. Пока можно пополнить баланс.</p>';
  }
  html += '<div class="plan-cards">' + offers.map(offer => {
    const isCurrent = activeCurrent && current?.id === offer.id;
    const isSwitch = activeCurrent && current?.id !== offer.id;
    const features = [
      `Каждые 30 дней ${rubles(offer.monthRub)} на запросы к моделям тарифа`,
      `Модели: ${offer.models.join(', ')}`,
      ...(offer.imageQualities?.length
        ? [offer.imageQualities.includes('high') ? 'Картинки в высоком и максимальном качестве' : 'Картинки в среднем качестве']
        : []),
      ...((offer.amazonBonusRub ?? 0) > 0
        ? [`Бонус Amazon +${rubles(offer.amazonBonusRub!)} на модели AWS Bedrock и картинки`]
        : []),
    ].map(item => `<li>${escapeHtml(item)}</li>`).join('');
    const perMonth = Math.round(offer.yearRub / 12);
    const monthLabel = isCurrent
      ? `Продлить на 30 дней · ${rubles(offer.monthRub)}`
      : isSwitch
        ? `Перейти · ${rubles(offer.monthRub)} / 30 дн.`
        : `${rubles(offer.monthRub)} / 30 дн.`;
    const yearLabel = isCurrent
      ? `Продлить на год · ${rubles(offer.yearRub)} (≈ ${rubles(perMonth)}/мес)`
      : isSwitch
        ? `Перейти на год · ${rubles(offer.yearRub)} (≈ ${rubles(perMonth)}/мес)`
        : `${rubles(offer.yearRub)} / год (≈ ${rubles(perMonth)}/мес · 2 мес. в подарок)`;
    const buttons = [
      offer.month ? `<button type="button" class="primary" data-plan-checkout="${escapeHtml(offer.id)}-month">${monthLabel}</button>` : '',
      offer.year ? `<button type="button" data-plan-checkout="${escapeHtml(offer.id)}-year">${yearLabel}</button>` : '',
    ].join('');
    const note = isCurrent
      ? '<p class="muted plan-note">Продление добавит срок к текущему тарифу, остаток периода сохранится.</p>'
      : isSwitch && (current?.periodLeftMicros ?? 0) > 0
        ? '<p class="plan-warning">При смене тарифа неиспользованный остаток текущего периода сгорит, дополнительный баланс сохранится.</p>'
        : '';
    return `<section class="plan-card"><div class="plan-card-body"><h3>${escapeHtml(offer.title)}${isCurrent ? ' · ваш тариф' : ''}</h3>`
      + `<ul class="plan-features">${features}</ul></div><div class="plan-card-foot"><div class="plan-buttons">${buttons}</div>${note}</div></section>`;
  }).join('') + '</div>';
  return html + '<p class="muted">Каждые 30 дней на счёт тарифа приходит сумма месяца. Покупка того же тарифа продлевает оплату, другой тариф открывает новый период.</p>';
}

const KIND: Record<string, string> = { grant: 'Бесплатно', payment: 'Оплата', payment_refund: 'Возврат' };

export function renderBilling(payload: BillingPayload, section: BillingSection) {
  const rate = payload.rates.RUB;
  const activePlan = isPlanActive(payload.plan);
  const showTopUp = canShowTopUp(payload.plansOpen, payload.plan);
  // The account button opens this tab directly, so it stays visible and explains itself while plans are closed.
  const showPlan = Boolean(payload.plansOpen || payload.plan || section === 'plan');
  const tabs = SECTIONS.filter(([id]) => (id !== 'plan' || showPlan) && (id !== 'topup' || showTopUp))
    .map(([id, label]) => `<button type="button" data-billing-section="${id}" aria-pressed="${id === section}">${label}</button>`).join('');
  const budget = payload.budget;
  const rateNote = rate ? ` Курс ${rate} ₽ за 1 USD.` : '';
  let summary = '';
  if (section !== 'plan') {
    if (activePlan && payload.plan) {
      const extra = budget && budget.balanceMicros > 0 ? ` · доп. баланс ${rub(budget.balanceMicros, rate)}` : '';
      summary = `<p>Тариф «${escapeHtml(payload.plan.title)}» · в периоде осталось <strong>${planRemainingPercent(payload.plan)}%</strong>${extra}.${rateNote}</p>`;
    } else if (budget) {
      const term = new Date(budget.validUntil).getUTCFullYear() >= 2099 ? 'без срока' : `до ${budget.validUntil.slice(0, 10)}`;
      summary = `<p>Остаток <strong>${rub(Math.max(0, budget.balanceMicros), rate)}</strong>, ${term}.${budget.limitsEnabled ? '' : ' Лимиты на 5 часов и неделю сняты.'}${rateNote}</p>`;
    } else {
      summary = payload.plansOpen
        ? '<p>Платного тарифа пока нет. Выберите тариф во вкладке «Тариф».</p>'
        : '<p>Платного баланса пока нет. Пополнение откроет его без срока.</p>';
    }
  }
  let body = summary;
  if (section === 'plan') {
    body += planSection(payload, rate);
  } else if (section === 'topup') {
    if (!showTopUp) {
      body += '<p>Пополнение баланса доступно после подключения тарифа. Сначала выберите тариф — он откроет платные модели и бонус.</p><button type="button" class="primary" data-billing-section="plan">Выбрать тариф</button>';
    } else if (payload.checkoutReady) {
      body += activePlan
        ? '<p>Пополнение добавляет несгораемый дополнительный баланс сверх тарифа (для перерасхода и моделей вне тарифа). Сумму вы вводите на странице оплаты.</p><button id="start-checkout" class="primary" type="button">Перейти к оплате</button>'
        : '<p>Сумму вы вводите на странице оплаты. После оплаты остаток обновится по уведомлению.</p><button id="start-checkout" class="primary" type="button">Перейти к оплате</button>';
    } else {
      body += '<p>Оплата ещё не настроена.</p>';
    }
  } else if (section === 'payments') {
    body += payload.entries.length === 0 ? '<p class="muted">Пополнений пока нет.</p>' : `<ul class="billing-list">${payload.entries.map(entry => `<li><span>${entry.bonus ? 'Бонус DeepSeek' : KIND[entry.kind] || entry.kind}</span><strong>${entry.rubKopecks != null ? `${(entry.rubKopecks / 100).toLocaleString('ru-RU')} ₽` : rub(entry.amountMicros, rate)}</strong><small>${escapeHtml(when(entry.createdAt))}</small></li>`).join('')}</ul>`;
  } else if (section === 'expenses') {
    body += payload.usage.length === 0 ? '<p class="muted">Расходов пока нет.</p>' : `<ul class="billing-list">${payload.usage.map(row => `<li><span>${escapeHtml(row.model)}</span><strong>${row.costMicros == null ? '—' : rub(row.costMicros, rate)}</strong><small>${row.walletMicros ? `из бонуса ${rub(row.walletMicros, rate)} · ` : ''}${row.providerCostMicros == null ? '' : `себестоимость ${rub(row.providerCostMicros, rate)} · `}${escapeHtml(when(row.createdAt))}</small></li>`).join('')}</ul>`;
  } else {
    body += tariffTable(payload.tariffs);
  }
  return `<div class="billing-tabs">${tabs}</div><div class="billing-panel">${body}<p id="billing-status" class="muted"></p></div>`;
}
