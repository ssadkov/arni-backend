import './style.css';
import { billingSection, canShowTopUp, isPlanActive, planRemainingPercent, renderBilling, toggleTariffSort, type BillingPayload, type BillingSection, type CurrentPlan, type TariffSortKey } from './billing';
import { captureDesktopRequest, pendingDesktopRequest, startDesktopApproval } from './desktopAuth';
import { renderMarkdown } from './markdown';

const API = (import.meta.env.VITE_API_ORIGIN || 'https://api.arnion.ru').replace(/\/$/, '');
const TOKEN_KEY = 'arni.web.token';
// Brings sign-in back to this copy of the chat (production or staging); the API checks it against its allowlist.
const RETURN = `?return=${encodeURIComponent(location.origin)}`;
const MODEL_KEY = 'arni.web.model';
const IMAGE_GEN_MODEL_KEY = 'arni.web.imageGenModel';
const FREE_ONLY_KEY = 'arni.web.freeOnly';
const PENDING_BILLING_KEY = 'arni.web.billingSection';

type Chat = { id: string; title: string; updatedAt: string };
type Hit = { title: string; url: string; snippet: string };
type ImageRef = { id: string; mediaType: string; preview?: string };
type Message = { id: string; role: string; text: string; status: string; sources: Hit[]; images: ImageRef[]; servedModel?: string };
type Attachment = { file: File; preview: string; id?: string };
type ChatDraft = { text: string; attachment: Attachment | null; imageMode: boolean };
type ChatAction = 'messages' | 'images' | 'background';
type PendingTurn = { action: ChatAction; user: Message; reply: Message };
type ChatView = {
  key: string;
  id: string;
  title: string;
  draft: ChatDraft;
  messages: Message[];
  /** Substitute models by reply id. Kept for this visit only: the server does not store them. */
  servedModels: Map<string, string>;
  pending: PendingTurn | null;
  loading: boolean;
  unread: boolean;
  status: { text: string; error: boolean };
};
type BudgetWindow = { usedMicros: number; limitMicros: number; requests: number; requestLimit: number; resetsAt: string | null };
type Bonus = {
  models: string[];
  balanceMicros: number;
  grantedMicros: number;
  expiresAt: string;
  expired: boolean;
  fiveHour: { remainingMicros: number };
  weekly: { remainingMicros: number };
};
type Account = {
  email: string;
  plan?: string;
  tariffPlan?: CurrentPlan | null;
  contestPrize?: { leftMicros: number; grantedMicros: number; expiresAt: string } | null;
  plansOpen?: boolean;
  freeSteps: { remaining: number; limit: number; resetsAt: string };
  budget?: {
    enabled: boolean;
    expired: boolean;
    limitsEnabled?: boolean;
    balanceMicros: number;
    validUntil: string;
    fiveHour: BudgetWindow;
    weekly: BudgetWindow;
    bonus?: Bonus | null;
  } | null;
  billingRates?: { RUB: number | null };
};
type Model = {
  id: string;
  name?: string;
  arni_default?: boolean;
  arni_free?: boolean;
  arni_provider?: string;
  /** Earlier ids this row stands for: a stored pick of one of them stays on this model. */
  arni_replaces?: string[];
  arni_bonus?: { balanceMicros: number; grantedMicros?: number; expiresAt: string; kind?: 'amazon' | 'deepseek' | 'prize' };
  architecture?: { input_modalities?: string[] };
};
type ImageGenModel = {
  id: string;
  name: string;
  modelName?: string;
  description: string;
  purpose: 'simple' | 'text';
  costMicros: number;
  supportsReference?: boolean;
};
/** Free weekly pictures; null when the account pays for them. */
type FreeImages = { remaining: number; limit: number };
type BackgroundRemoval = { name: string; costMicros: number };

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) {
  throw new Error('Missing app root');
}

let token = localStorage.getItem(TOKEN_KEY) || '';
let chats: Chat[] = [];
const chatViews = new Map<string, ChatView>();
let nextDraftId = 0;
let nextTurnId = 0;
let activeChat = createChatView();
let account: Account | null = null;
let models: Model[] = [];
let imageModels: ImageGenModel[] = [];
let imageGenEnabled: boolean | null = null;
let imageGenDefault = '';
let backgroundRemoval: BackgroundRemoval | null = null;
let freeImages: FreeImages | null = null;
let chatListRequest = 0;
let chatsLoading = false;
let chatsError = false;
let modelsLoading = false;
let modelsError = false;
const narrowScreen = matchMedia('(max-width: 800px)');

const icons = {
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  compose: '<path d="M12 5H5v14h14v-7M10 14l1-4 7-7 3 3-7 7-4 1Z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m3 17 5-5 4 4 3-3 6 6"/>',
  spark: '<path d="M12 3c0 5-4 9-9 9 5 0 9 4 9 9 0-5 4-9 9-9-5 0-9-4-9-9Z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
};

function icon(name: keyof typeof icons) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

function usd(micros: number) {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

function money(micros: number) {
  const rate = account?.billingRates?.RUB;
  if (!rate) {
    return usd(micros);
  }
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 }).format(micros / 1_000_000 * rate);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));
}

async function api(path: string, init: RequestInit = {}, requestToken = token) {
  const headers = new Headers(init.headers);
  if (requestToken) {
    headers.set('Authorization', `Bearer ${requestToken}`);
  }
  headers.set('X-Arni-Client', 'web');
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(`${API}${path}`, { ...init, headers });
  return response;
}

async function errorMessage(response: Response) {
  const body = await response.json().catch(() => null) as { error?: { message?: string } | string } | null;
  if (typeof body?.error === 'string') {
    return body.error;
  }
  return body?.error?.message || 'Запрос не выполнился.';
}

/** The user's pick, else a free default. Never a paid model the user did not choose: sending stays off instead. */
function selectedModel() {
  const stored = localStorage.getItem(MODEL_KEY);
  return models.find(model => model.id === stored)?.id
    || models.find(model => stored && model.arni_replaces?.includes(stored))?.id
    || models.find(model => model.arni_default && model.arni_free === true)?.id
    || models.find(model => model.arni_free === true)?.id
    || '';
}

function selectedImageGenModel() {
  const stored = localStorage.getItem(IMAGE_GEN_MODEL_KEY);
  return imageModels.find(model => model.id === stored)?.id
    || imageModels.find(model => model.id === imageGenDefault)?.id
    || imageModels[0]?.id
    || '';
}

async function refreshImageConfig() {
  if (!token) {
    imageModels = [];
    imageGenEnabled = null;
    return;
  }
  try {
    const response = await api('/api/web/images/config');
    if (!response.ok) {
      throw new Error('Image config unavailable');
    }
    const body = await response.json() as {
      enabled?: boolean;
      default_model?: string;
      models?: ImageGenModel[];
      backgroundRemoval?: BackgroundRemoval;
      freeImages?: FreeImages | null;
    };
    freeImages = body.freeImages ?? null;
    backgroundRemoval = body.backgroundRemoval ?? null;
    imageGenEnabled = body.enabled === true;
    imageGenDefault = body.default_model || '';
    imageModels = Array.isArray(body.models) ? body.models : [];
  } catch {
    imageGenEnabled = false;
    imageModels = [];
    backgroundRemoval = null;
    freeImages = null;
  }
  if (document.querySelector('#composer')) {
    paintImageGenModels();
    paintComposer();
  }
}

async function boot() {
  const initialSection = billingSection(location.hash);
  if (initialSection) {
    sessionStorage.setItem(PENDING_BILLING_KEY, initialSection);
  }
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const error = params.get('error');
  captureDesktopRequest(params);
  if (code || error || params.has('desktop_request')) {
    history.replaceState({}, '', `/${location.hash}`);
  }
  if (code) {
    const response = await fetch(`${API}/api/web/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (response.ok) {
      const body = await response.json() as { token: string };
      token = body.token;
      localStorage.setItem(TOKEN_KEY, token);
    }
  } else if (error) {
    renderGate(pendingDesktopRequest()
      ? 'Не удалось войти. Попробуйте ещё раз. После входа подтвердите код из окна Arni Lite.'
      : 'Не удалось войти. Попробуйте ещё раз.');
    return;
  }
  if (!token) {
    renderGate(pendingDesktopRequest() ? 'После входа подтвердите код из окна Arni Lite. Подтверждайте только тот код, который видите в программе.' : '');
    return;
  }
  const desktopRequest = pendingDesktopRequest();
  if (desktopRequest && app) {
    startDesktopApproval(app, {
      api: API,
      token,
      requestId: desktopRequest,
      onFinished: () => { void enterApp(); },
    });
    return;
  }
  await enterApp();
}

async function enterApp() {
  await refreshAccount();
  if (!token) {
    return;
  }
  renderApp();
  openHashedBilling();
  void refreshChats();
  void refreshModels();
  void refreshImageConfig();
}

let billingPayload: BillingPayload | null = null;
let activeBillingSection: BillingSection | null = null;
let billingRequest = 0;

async function showBilling(section: BillingSection) {
  document.querySelector<HTMLDialogElement>('#account-dialog')?.close();
  const dialog = document.querySelector<HTMLDialogElement>('#billing-dialog');
  const body = document.querySelector('#billing-body');
  if (!dialog || !body) {
    return;
  }
  activeBillingSection = section;
  const req = ++billingRequest;
  dialog.showModal();
  if (billingPayload) {
    paintBilling(section);
  } else {
    body.innerHTML = '<p class="muted">Загрузка…</p>';
  }
  try {
    const response = await api('/api/billing');
    if (req !== billingRequest) {
      return;
    }
    if (!response.ok) {
      if (!billingPayload) {
        body.innerHTML = `<p class="error">${escapeHtml(await errorMessage(response))}</p>`;
      }
      return;
    }
    billingPayload = await response.json() as BillingPayload;
    if (account) {
      account.tariffPlan = billingPayload.plan ?? null;
      account.plansOpen = billingPayload.plansOpen;
      paintLimits();
    }
    if (dialog.open) {
      paintBilling(activeBillingSection || section);
    }
  } catch {
    if (req === billingRequest && !billingPayload && dialog.open) {
      body.innerHTML = '<p class="error">Не удалось открыть биллинг.</p>';
    }
  }
}

function paintBilling(section: BillingSection) {
  activeBillingSection = section;
  const body = document.querySelector('#billing-body');
  if (!body || !billingPayload) {
    return;
  }
  body.innerHTML = renderBilling(billingPayload, section);
}

async function onBillingClick(event: Event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }
  const sortKey = target.closest<HTMLButtonElement>('[data-tariff-sort]')?.dataset.tariffSort;
  if (sortKey === 'name' || sortKey === 'provider' || sortKey === 'output' || sortKey === 'input') {
    toggleTariffSort(sortKey as TariffSortKey);
    paintBilling('tariffs');
    return;
  }
  const selected = target.closest<HTMLButtonElement>('[data-billing-section]')?.dataset.billingSection;
  const section = selected ? billingSection(selected) : null;
  if (section) {
    paintBilling(section);
    return;
  }
  const plan = target.closest<HTMLButtonElement>('[data-plan-checkout]')?.dataset.planCheckout;
  if (!plan && !target.closest('#start-checkout')) {
    return;
  }
  const checkoutButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#billing-body [data-plan-checkout], #billing-body #start-checkout'));
  for (const button of checkoutButtons) {
    button.disabled = true;
  }
  const status = document.querySelector('#billing-status');
  if (status) {
    status.className = 'muted';
    status.textContent = 'Открываем оплату…';
  }
  try {
    const response = await api(`/api/billing/checkout${plan ? `?product=${encodeURIComponent(plan)}` : ''}`);
    const payload = await response.json().catch(() => null) as { url?: string; error?: string } | null;
    if (!response.ok || !payload?.url?.startsWith('https://')) {
      for (const button of checkoutButtons) {
        button.disabled = false;
      }
      if (status) {
        status.className = 'error';
        status.textContent = typeof payload?.error === 'string' ? payload.error : 'Не удалось открыть оплату.';
      }
      return;
    }
    location.assign(payload.url);
  } catch {
    for (const button of checkoutButtons) {
      button.disabled = false;
    }
    if (status) {
      status.className = 'error';
      status.textContent = 'Не удалось открыть оплату.';
    }
  }
}

function openHashedBilling() {
  const stored = sessionStorage.getItem(PENDING_BILLING_KEY) || '';
  const section = billingSection(location.hash) || billingSection(stored);
  if (section) {
    sessionStorage.removeItem(PENDING_BILLING_KEY);
    void showBilling(section);
  }
}

window.addEventListener('hashchange', () => {
  if (token) {
    openHashedBilling();
  }
});

const YANDEX_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#FC3F1D"/><path fill="#fff" d="M13.32 7.67h-.93c-1.7 0-2.6.86-2.6 2.13 0 1.44.62 2.11 1.89 2.97l1.05.7-3.02 4.52H7.45l2.72-4.04c-1.56-1.12-2.44-2.2-2.44-4.04 0-2.3 1.6-3.87 4.65-3.87h3.03v11.95h-2.09V7.67z"/></svg>';
const VK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#0077FF"/><path fill="#fff" d="M12.77 17.29c-5.2 0-8.17-3.56-8.29-9.49h2.6c.09 4.35 2.01 6.19 3.53 6.57V7.8h2.45v3.75c1.5-.16 3.08-1.87 3.61-3.75h2.45c-.41 2.32-2.11 4.03-3.32 4.73 1.21.57 3.15 2.05 3.89 4.76h-2.7c-.58-1.81-2.03-3.21-3.93-3.4v3.4h-.29z"/></svg>';
const GOOGLE_ICON = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';

function renderGate(message: string) {
  app!.innerHTML = `<main class="gate"><section class="gate-card">
    <h1><img class="logo gate-logo" src="/arni-logo.png" alt="Arni" width="520" height="199" /></h1>
    <p>Чат с памятью, картинками и поиском. Вход тот же, что в редакторе.</p>
    ${message ? `<p class="error">${escapeHtml(message)}</p>` : ''}
    <div class="actions">
      <a class="primary" href="${API}/api/web/auth/yandex/start${RETURN}">${YANDEX_ICON}Войти через Яндекс</a>
      <a href="${API}/api/web/auth/vk/start${RETURN}">${VK_ICON}Войти через VK</a>
      <a href="${API}/api/web/auth/google/start${RETURN}">${GOOGLE_ICON}Войти через Google</a>
    </div>
  </section></main>`;
}

function limitsHtml() {
  if (!account) {
    return '';
  }
  const budget = account.budget;
  const plan = account.tariffPlan;
  const planActive = isPlanActive(plan);
  if (!budget && !plan) {
    return `<div><dl><div><dt>Бесплатные шаги</dt><dd>${account.freeSteps.remaining} из ${account.freeSteps.limit}</dd></div></dl></div>`;
  }
  const formatDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Qyzylorda' }) : '—';
  const remainingPct = (used: number, limit: number) => limit > 0 ? Math.max(0, Math.min(100, Math.round((limit - used) / limit * 100))) : 0;
  if (planActive && plan) {
    return planCardsHtml(plan, budget ?? null, formatDate, remainingPct);
  }
  const windowLine = (title: string, window: BudgetWindow) =>
    `<div><dt>${title}</dt><dd>${money(window.usedMicros)} / ${money(window.limitMicros)} · ${window.requests}/${window.requestLimit}</dd></div>`;
  const state = budget && !budget.enabled ? '<p class="error">Доступ приостановлен.</p>'
    : budget && budget.expired ? '<p class="error">Срок основного доступа истёк.</p>' : '';
  const term = !budget ? '' : new Date(budget.validUntil).getUTCFullYear() >= 2099 ? 'без срока' : `до ${escapeHtml(budget.validUntil.slice(0, 10))}`;
  return `${prizeCardHtml(formatDate)}<div>${state}<dl>
    ${plan ? `<div><dt>Тариф</dt><dd>«${escapeHtml(plan.title)}» закончился ${escapeHtml(formatDate(plan.paidUntil))}</dd></div>` : ''}
    ${budget && (!plan || budget.balanceMicros > 0) ? `<div><dt>${plan ? 'Доп. баланс' : 'Баланс'}</dt><dd>${money(Math.max(0, budget.balanceMicros))} ${term}</dd></div>` : ''}
    ${budget?.bonus ? `<div><dt>Бонус DeepSeek</dt><dd>${escapeHtml(bonusSummary())}</dd></div>` : ''}
    ${budget?.bonus && activeBonus(budget.bonus) && budget.enabled
      ? `<div><dt>Доступно из бонуса</dt><dd>${money(budget.bonus.fiveHour.remainingMicros)} на 5 ч · ${money(budget.bonus.weekly.remainingMicros)} на неделю</dd></div>
         <div><dt>Оплата DeepSeek</dt><dd>Сначала из бонуса, затем из основного баланса</dd></div>` : ''}
    ${budget && budget.limitsEnabled !== false ? `${windowLine('5 часов', budget.fiveHour)}${windowLine('7 дней', budget.weekly)}` : ''}
  </dl></div>`;
}

type QuotaLevel = 'ok' | 'bonus' | 'warning' | 'exhausted';

function quotaLevel(pct: number, fine: QuotaLevel = 'ok'): QuotaLevel {
  return pct <= 0 ? 'exhausted' : pct <= 20 ? 'warning' : fine;
}

function quotaBar(pct: number, level: QuotaLevel) {
  return `<div class="quota-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="quota-fill is-${level}" style="width:${pct}%"></div></div>`;
}

// A contest prize: its own USD on the Amazon models, spent before the plan's Amazon bonus.
function prizeCardHtml(formatDate: (iso: string | null) => string) {
  const prize = account?.contestPrize;
  if (!prize || prize.leftMicros <= 0 || new Date() >= new Date(prize.expiresAt)) {
    return '';
  }
  const pct = prize.grantedMicros > 0 ? Math.max(0, Math.min(100, Math.round(prize.leftMicros / prize.grantedMicros * 100))) : 0;
  return `<section class="quota-card is-bonus">
    <div class="quota-head"><span>Приз конкурса <span class="quota-chip">Бесплатно</span></span><strong>${money(prize.leftMicros)}</strong></div>
    ${quotaBar(pct, quotaLevel(pct, 'bonus'))}
    <p class="quota-meta">${escapeHtml(`Модели Amazon, списывается первым · до ${formatDate(prize.expiresAt)}`)}</p>
  </section>`;
}

// Same cards as Arni Lite 0.1.12: main 30-day limit, Amazon bonus, current short-term windows.
function planCardsHtml(
  plan: CurrentPlan,
  budget: Account['budget'] | null,
  formatDate: (iso: string | null) => string,
  remainingPct: (used: number, limit: number) => number,
) {
  const shortDate = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Qyzylorda' });
  const resetTime = (iso: string) => new Date(iso).toLocaleString('ru-RU', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Qyzylorda' });
  const periodPct = planRemainingPercent(plan);
  const periodMeta = [
    plan.periodEndsAt ? `Обновится ${formatDate(plan.periodEndsAt)}` : '',
    budget && budget.balanceMicros > 0 ? `Доп. баланс (докупка): ${money(budget.balanceMicros)}` : '',
  ].filter(Boolean).map(line => `<p class="quota-meta">${escapeHtml(line)}</p>`).join('');

  let amazon = '';
  if (plan.amazonLeftMicros > 0) {
    const granted = plan.amazonGrantedMicros ?? 0;
    const pct = granted > 0 ? Math.max(0, Math.min(100, Math.round(plan.amazonLeftMicros / granted * 100))) : null;
    amazon = `<section class="quota-card is-bonus">
      <div class="quota-head"><span>Бонус Amazon <span class="quota-chip">Бесплатно</span></span><strong>${pct !== null ? `${pct}%` : money(plan.amazonLeftMicros)}</strong></div>
      ${pct !== null ? quotaBar(pct, quotaLevel(pct, 'bonus')) : ''}
      <p class="quota-meta">Списывается первым на моделях Amazon</p>
    </section>`;
  }

  const deepseek = budget?.bonus && activeBonus(budget.bonus) && budget.enabled
    ? `<section class="quota-card">
        <div class="quota-head"><span>Бонус DeepSeek</span></div>
        <p class="quota-meta">${escapeHtml(bonusSummary())}</p>
        <p class="quota-meta">Доступно: ${money(budget.bonus.fiveHour.remainingMicros)} на 5 ч · ${money(budget.bonus.weekly.remainingMicros)} на неделю</p>
      </section>`
    : '';

  const windowRow = (title: string, window: BudgetWindow) => {
    const pct = remainingPct(window.usedMicros, window.limitMicros);
    const meta = window.resetsAt ? `сброс ${resetTime(window.resetsAt)}` : 'начнётся с первого запроса';
    return `<div class="quota-row">
      <div class="quota-head"><span>${title}</span><strong>${pct}%</strong></div>
      ${quotaBar(pct, quotaLevel(pct))}
      <p class="quota-meta">${escapeHtml(meta)}</p>
    </div>`;
  };
  const windows = budget && budget.limitsEnabled !== false
    ? `<section class="quota-card">
        <h3 class="quota-title">Текущие лимиты</h3>
        ${windowRow('5 часов', budget.fiveHour)}${windowRow('Неделя', budget.weekly)}
      </section>`
    : '';

  const access = budget && (budget.expired || !budget.enabled)
    ? `<p class="plan-access">Доступ к платным моделям: ${budget.expired ? 'срок истёк' : 'приостановлен'}</p>`
    : '';
  const steps = account ? `<p class="quota-meta plan-steps">Бесплатные шаги: ${account.freeSteps.remaining} из ${account.freeSteps.limit}</p>` : '';

  return `<div class="plan-summary">
    <div class="plan-header"><strong>Тариф «${escapeHtml(plan.title)}»</strong>${plan.paidUntil ? `<span>до ${escapeHtml(shortDate(plan.paidUntil))}</span>` : ''}</div>
    <section class="quota-card">
      <div class="quota-head"><span>Основной лимит · 30 дней</span><strong>${periodPct}%</strong></div>
      ${quotaBar(periodPct, quotaLevel(periodPct))}
      ${periodMeta}
    </section>
    ${prizeCardHtml(formatDate)}${amazon}${deepseek}${windows}${access}${steps}
  </div>`;
}

function activeBonus(bonus: Bonus) {
  return !bonus.expired && new Date() < new Date(bonus.expiresAt) && bonus.balanceMicros > 0;
}

function bonusSummary() {
  const budget = account?.budget;
  const bonus = budget?.bonus;
  if (!bonus) return '';
  if (bonus.expired || Date.now() >= Date.parse(bonus.expiresAt)) return 'срок истёк';
  if (!budget.enabled) return 'приостановлен';
  const date = new Date(bonus.expiresAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Asia/Almaty' });
  return `${money(bonus.balanceMicros)} из ${money(bonus.grantedMicros)} · до ${date} включительно`;
}

/** The substitute can be a reserve model that is not in the picker; then its id is shown. */
function servedModelName(id: string) {
  const model = models.find(item => item.id === id);
  return model ? modelName(model) : id;
}

function modelName(model: Model) {
  const name = model.name || model.id;
  return model.arni_bonus ? name.replace(/ · бонус \$[\d.]+ до \d{2}\.\d{2}$/, '') : name;
}

function accountSummary() {
  if (!account) {
    return '';
  }
  const { budget, freeSteps, tariffPlan } = account;
  if (isPlanActive(tariffPlan) && tariffPlan) {
    return `Тариф «${tariffPlan.title}» · осталось ${planRemainingPercent(tariffPlan)}%`;
  }
  if (tariffPlan) {
    return `Тариф «${tariffPlan.title}» истёк`;
  }
  if (budget?.enabled && !budget.expired && budget.balanceMicros > 0) {
    return `Баланс ${money(budget.balanceMicros)}`;
  }
  return freeSteps ? `Бесплатные шаги · ${freeSteps.remaining} из ${freeSteps.limit}` : '';
}

function accountBonusLine() {
  const prize = account?.contestPrize;
  if (prize && prize.leftMicros > 0 && new Date() < new Date(prize.expiresAt)) {
    return `Приз конкурса · ${money(prize.leftMicros)}`;
  }
  const plan = account?.tariffPlan;
  if (isPlanActive(plan) && plan && plan.amazonLeftMicros > 0) {
    if ((plan.amazonGrantedMicros ?? 0) > 0) {
      const pct = Math.max(0, Math.min(100, Math.round(plan.amazonLeftMicros / plan.amazonGrantedMicros! * 100)));
      return `Бонус Amazon · осталось ${pct}%`;
    }
    return `Бонус Amazon · ${money(plan.amazonLeftMicros)}`;
  }
  const text = bonusSummary();
  return text ? `Бонус DeepSeek · ${text}` : '';
}

function setChatsOpen(open: boolean) {
  const sidebar = document.querySelector('#sidebar');
  const trigger = document.querySelector<HTMLButtonElement>('#show-chats');
  const main = document.querySelector<HTMLElement>('.main');
  if (!sidebar || !trigger || !main) {
    return;
  }
  const wasOpen = sidebar.classList.contains('open');
  sidebar.classList.toggle('open', open);
  document.querySelector('#backdrop')?.classList.toggle('open', open);
  trigger.setAttribute('aria-expanded', String(open));
  main.inert = open;
  if (open) {
    document.querySelector<HTMLButtonElement>('#hide-chats')?.focus();
  } else if (wasOpen && narrowScreen.matches) {
    trigger.focus();
  }
}

function renderApp() {
  app!.innerHTML = `<div class="shell">
    <div class="workspace">
      <aside class="sidebar" id="sidebar">
        <div class="sidebar-header">
          <strong class="brand"><img class="logo" src="/arni-logo.png" alt="Arni" width="520" height="199" /></strong>
          <button id="hide-chats" class="icon-button menu" type="button" aria-label="Закрыть список чатов">${icon('close')}</button>
        </div>
        <button id="new-chat" class="primary new-chat" type="button">${icon('compose')} Новый чат</button>
        <nav class="history" aria-label="История чатов">
          <label class="chat-search" for="chat-search">
            ${icon('search')}<span class="sr-only">Поиск чатов по названию</span>
            <input type="search" id="chat-search" placeholder="Поиск чатов" aria-controls="chat-list" autocomplete="off" />
          </label>
          <div class="chats" id="chat-list"></div>
        </nav>
        <button id="show-account" class="account-button" type="button" aria-haspopup="dialog">
          <span class="account-details">
            <span class="account-name">${escapeHtml(account?.email || 'Аккаунт')}</span>
            <span class="account-summary" id="account-summary">${escapeHtml(accountSummary())}</span>
            <span class="account-summary account-bonus" id="account-bonus">${escapeHtml(accountBonusLine())}</span>
          </span>${icon('chevron')}
        </button>
      </aside>
      <button id="backdrop" class="backdrop" type="button" tabindex="-1" aria-label="Закрыть список чатов"></button>
      <main class="main">
        <header class="topbar">
          <div class="topbar-inner">
            <button id="show-chats" class="icon-button menu" type="button" aria-label="Чаты" aria-controls="sidebar" aria-expanded="false">${icon('menu')}</button>
            <div id="chat-title" class="chat-title" role="heading" aria-level="1" tabindex="-1">Новый чат</div>
          </div>
        </header>
        <div class="conversation" id="conversation">
          <p id="copy-status" class="sr-only" role="status"></p>
          <div class="thread" id="thread" aria-label="Сообщения"></div>
          <form class="composer" id="composer">
            <div id="attachment" class="attachment" hidden>
              <img id="file-preview" alt="" />
              <span id="file-name"></span>
              <button id="remove-background" class="attachment-action" type="button" hidden></button>
              <button id="remove-file" class="icon-button" type="button" aria-label="Убрать изображение">${icon('close')}</button>
            </div>
            <label class="sr-only" for="input">Сообщение</label>
            <textarea id="input" placeholder="Напишите сообщение…" rows="1" maxlength="16000"></textarea>
            <div class="composer-tools">
              <div class="add-tools">
                <button id="show-tools" class="icon-button add-button" type="button" aria-label="Добавить" aria-controls="tool-panel" aria-expanded="false">${icon('plus')}</button>
                <div id="tool-panel" class="tool-panel" hidden>
                  <button id="attach-image" type="button">${icon('image')} <span>Прикрепить изображение<small>PNG или JPEG · до 2,5 МБ</small></span></button>
                  <button id="draw" type="button">${icon('spark')} Создать изображение</button>
                </div>
                <input id="file" type="file" accept="image/png,image/jpeg" hidden />
              </div>
              <button id="show-models" class="model-trigger" type="button" aria-haspopup="dialog" aria-label="Выбрать модель">
                <span id="current-model">Выбрать модель</span>${icon('chevron')}
              </button>
              <button id="image-mode" class="mode-button" type="button" aria-label="Выйти из режима создания изображения" hidden>${icon('spark')} Изображение ${icon('close')}</button>
              <button id="send" class="primary send-button" type="submit" aria-label="Отправить">${icon('send')}<span>Отправить</span></button>
            </div>
            <div id="image-gen-picker" class="image-gen-picker" hidden>
              <p id="image-gen-hint" class="image-gen-hint muted"></p>
              <div id="image-gen-options" class="image-gen-options" role="radiogroup" aria-label="Модель изображения"></div>
            </div>
            <p id="status" class="composer-status" role="status" hidden></p>
          </form>
        </div>
      </main>
    </div>
    <dialog id="model-dialog" class="model-dialog" aria-labelledby="model-heading">
      <div class="dialog-header">
        <h2 id="model-heading">Выбор модели</h2>
        <form method="dialog"><button class="icon-button" aria-label="Закрыть">${icon('close')}</button></form>
      </div>
      <div class="model-filters">
        <label class="sr-only" for="model-search">Поиск по моделям</label>
        <input type="search" id="model-search" placeholder="Найти модель" autofocus />
        <label class="free-filter"><input type="checkbox" id="free-only" /> Только бесплатные</label>
      </div>
      <div id="model-list" class="model-list" aria-label="Доступные модели"></div>
    </dialog>
    <dialog id="account-dialog" aria-labelledby="account-heading">
      <div class="dialog-header">
        <h2 id="account-heading">Аккаунт</h2>
        <form method="dialog"><button class="icon-button" aria-label="Закрыть">${icon('close')}</button></form>
      </div>
      <div class="account-content">
        <div class="account-identity">
          <span class="account-email">${escapeHtml(account?.email || '')}</span>
          <button id="sign-out" type="button">Выйти</button>
        </div>
        <div class="limits" id="limits">${limitsHtml()}</div>
        <div class="account-actions">
          <button id="show-plan" type="button" class="accent">Тариф</button>
          <button id="show-topup" type="button"${canShowTopUp(account?.plansOpen, account?.tariffPlan) ? '' : ' hidden'}>Пополнить</button>
          <button id="show-expenses" type="button">Расходы</button>
        </div>
        <div class="account-links">
          <button id="show-payments" type="button">Пополнения</button>
          <button id="show-tariffs" type="button">Цены моделей</button>
          <button id="show-memory" type="button">Память</button>
        </div>
      </div>
    </dialog>
    <dialog id="billing-dialog" aria-labelledby="billing-heading">
      <div class="dialog-header">
        <h2 id="billing-heading">Тариф и баланс</h2>
        <form method="dialog"><button class="icon-button" aria-label="Закрыть">${icon('close')}</button></form>
      </div>
      <div class="account-content" id="billing-body"></div>
    </dialog>
    <dialog id="memory-dialog" aria-labelledby="memory-heading">
      <form method="dialog" class="memory-form">
        <h2 id="memory-heading">Память веб-чата</h2>
        <label for="memory" class="muted">Эти сведения доступны модели во всех ваших веб-чатах.</label>
        <textarea id="memory" maxlength="4000" placeholder="Что Арни стоит помнить?"></textarea>
        <p id="memory-status" class="muted"></p>
        <div class="actions">
          <button id="save-memory" class="primary" type="button" value="">Сохранить</button>
          <button id="close-memory" type="submit" value="cancel">Закрыть</button>
        </div>
      </form>
    </dialog>
  </div>`;
  document.querySelector('#sign-out')?.addEventListener('click', signOut);
  document.querySelector('#new-chat')?.addEventListener('click', newChat);
  document.querySelector('#show-account')?.addEventListener('click', () => document.querySelector<HTMLDialogElement>('#account-dialog')?.showModal());
  for (const section of ['plan', 'topup', 'payments', 'expenses', 'tariffs'] as const) {
    document.querySelector(`#show-${section}`)?.addEventListener('click', () => { void showBilling(section); });
  }
  document.querySelector('#billing-body')?.addEventListener('click', event => { void onBillingClick(event); });
  document.querySelector('#show-memory')?.addEventListener('click', () => void openMemory());
  document.querySelector('#save-memory')?.addEventListener('click', () => void saveMemory());
  document.querySelector('#show-chats')?.addEventListener('click', () => setChatsOpen(true));
  document.querySelector('#hide-chats')?.addEventListener('click', () => setChatsOpen(false));
  document.querySelector('#backdrop')?.addEventListener('click', () => setChatsOpen(false));
  document.querySelector('#chat-search')?.addEventListener('input', paintChats);
  document.querySelector('#thread')?.addEventListener('click', event => {
    void copyMessage(event);
    void downloadImage(event);
    void editImage(event);
  });
  document.querySelector('#remove-background')?.addEventListener('click', () => void removeBackground());
  document.querySelector<HTMLFormElement>('#composer')?.addEventListener('submit', event => {
    event.preventDefault();
    void send();
  });
  document.querySelector<HTMLTextAreaElement>('#input')?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(pointer: fine)').matches) {
      event.preventDefault();
      void send();
    }
  });
  document.querySelector<HTMLTextAreaElement>('#input')?.addEventListener('input', event => {
    activeChat.draft.text = (event.currentTarget as HTMLTextAreaElement).value;
    paintComposer();
  });
  document.querySelector('#show-tools')?.addEventListener('click', () => setToolsOpen(document.querySelector<HTMLElement>('#tool-panel')?.hidden ?? false));
  document.querySelector('#attach-image')?.addEventListener('click', () => {
    setToolsOpen(false, true);
    document.querySelector<HTMLInputElement>('#file')?.click();
  });
  document.querySelector('#draw')?.addEventListener('click', () => {
    const chat = activeChat;
    chat.draft.imageMode = true;
    setToolsOpen(false);
    setStatus('');
    paintComposer();
    void refreshImageConfig().then(() => {
      if (activeChat !== chat || !chat.draft.imageMode) {
        return;
      }
      if (imageGenEnabled === false) {
        setStatus('Генерация изображений пока недоступна для этого аккаунта.', true);
      }
      document.querySelector<HTMLTextAreaElement>('#input')?.focus();
    });
  });
  document.querySelector('#image-mode')?.addEventListener('click', () => {
    activeChat.draft.imageMode = false;
    setStatus('');
    paintComposer();
    document.querySelector<HTMLTextAreaElement>('#input')?.focus();
  });
  document.querySelector('#remove-file')?.addEventListener('click', () => {
    clearAttachment();
    setStatus('');
    paintComposer();
    document.querySelector<HTMLButtonElement>('#show-tools')?.focus();
  });
  document.querySelector<HTMLInputElement>('#file')?.addEventListener('change', attachFile);
  document.querySelector('.shell')?.addEventListener('click', event => {
    if (event.target instanceof Element && !event.target.closest('.add-tools')) {
      setToolsOpen(false);
    }
  });
  document.querySelector('.shell')?.addEventListener('keydown', event => {
    if ((event as KeyboardEvent).key === 'Escape' && !document.querySelector('dialog[open]')) {
      if (!document.querySelector<HTMLElement>('#tool-panel')?.hidden) {
        setToolsOpen(false, true);
      } else if (document.querySelector('#sidebar')?.classList.contains('open')) {
        setChatsOpen(false);
      }
    }
  });
  const modelDialog = document.querySelector<HTMLDialogElement>('#model-dialog')!;
  const modelSearch = document.querySelector<HTMLInputElement>('#model-search')!;
  const freeOnly = document.querySelector<HTMLInputElement>('#free-only')!;
  modelSearch.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      modelDialog.close();
    }
  });
  freeOnly.checked = localStorage.getItem(FREE_ONLY_KEY) === 'true';
  document.querySelector('#show-models')?.addEventListener('click', () => {
    modelSearch.value = '';
    paintModels();
    modelDialog.showModal();
  });
  modelSearch.addEventListener('input', paintModels);
  freeOnly.addEventListener('change', () => {
    localStorage.setItem(FREE_ONLY_KEY, String(freeOnly.checked));
    paintModels();
  });
  paintChats();
  paintModels();
  paintMessages();
  paintComposer();
}

function paintLimits() {
  const limits = document.querySelector('#limits');
  if (limits) {
    limits.innerHTML = limitsHtml();
  }
  const summary = document.querySelector('#account-summary');
  if (summary) {
    summary.textContent = accountSummary();
  }
  const bonus = document.querySelector('#account-bonus');
  if (bonus) {
    bonus.textContent = accountBonusLine();
  }
  const topup = document.querySelector<HTMLButtonElement>('#show-topup');
  if (topup) {
    topup.hidden = !canShowTopUp(account?.plansOpen, account?.tariffPlan);
  }
}

async function openMemory() {
  document.querySelector<HTMLDialogElement>('#account-dialog')?.close();
  const dialog = document.querySelector<HTMLDialogElement>('#memory-dialog');
  const status = document.querySelector('#memory-status');
  if (status) {
    status.textContent = '';
    status.classList.remove('error');
  }
  dialog?.showModal();
  await loadMemory();
}

function paintChats() {
  const list = document.querySelector('#chat-list');
  const heading = document.querySelector<HTMLElement>('#chat-title');
  if (!list || !heading) {
    return;
  }
  heading.textContent = activeChat.title || 'Новый чат';
  heading.title = heading.textContent;
  const query = document.querySelector<HTMLInputElement>('#chat-search')!.value.trim().toLocaleLowerCase('ru');
  const remoteIds = new Set(chats.map(chat => chat.id));
  const localRows = [...chatViews.values()].filter(chat => chat.title && !remoteIds.has(chat.key))
    .map(chat => ({ id: chat.key, title: chat.title }));
  const matching = [...localRows, ...chats].filter(chat => (chat.title || 'Новый чат').toLocaleLowerCase('ru').includes(query));
  const rows = matching.map(chat => {
    const title = escapeHtml(chat.title || 'Новый чат');
    const view = chatViews.get(chat.id);
    const progress = view?.pending ? 'В работе' : view?.unread ? 'Новое' : '';
    return `<button class="chat-row" type="button" title="${title}" data-id="${escapeHtml(chat.id)}" ${chat.id === activeChat.key ? 'aria-current="true"' : ''}><span class="chat-row-title">${title}</span>${progress ? `<small class="chat-row-status">${progress}</small>` : ''}</button>`;
  }).join('');
  let status = '';
  if (chatsError) {
    status = '<div class="empty"><p class="error" role="status">Не удалось обновить список чатов.</p><button id="retry-chats" type="button">Повторить</button></div>';
  } else if (!rows) {
    status = `<p class="muted empty" role="status">${chatsLoading ? 'Загружаем чаты…' : query ? 'Чаты не найдены' : 'Пока нет чатов'}</p>`;
  }
  list.innerHTML = rows + status;
  list.querySelectorAll<HTMLButtonElement>('[data-id]').forEach(button => button.addEventListener('click', () => void openChat(button.dataset.id!)));
  list.querySelector('#retry-chats')?.addEventListener('click', () => {
    document.querySelector<HTMLInputElement>('#chat-search')?.focus();
    void refreshChats();
  });
  const signOutButton = document.querySelector<HTMLButtonElement>('#sign-out');
  if (signOutButton) { signOutButton.disabled = [...chatViews.values()].some(chat => !!chat.pending); }
}

function paintModels() {
  const list = document.querySelector('#model-list');
  const label = document.querySelector('#current-model');
  if (!list || !label) {
    return;
  }
  const current = selectedModel();
  const chosen = models.find(model => model.id === current);
  label.textContent = chosen ? modelName(chosen) : 'Выбрать модель';
  const trigger = document.querySelector<HTMLButtonElement>('#show-models')!;
  trigger.title = label.textContent;
  trigger.setAttribute('aria-label', chosen ? `Выбрать модель. Сейчас выбрана ${label.textContent}` : 'Выбрать модель');
  if (modelsLoading || modelsError) {
    list.innerHTML = modelsLoading
      ? '<p class="model-state muted" role="status">Загружаем модели…</p>'
      : '<div class="model-state"><p class="error">Не удалось загрузить модели.</p><button id="retry-models" type="button">Повторить</button></div>';
    list.querySelector('#retry-models')?.addEventListener('click', () => void refreshModels());
    return;
  }
  const query = document.querySelector<HTMLInputElement>('#model-search')?.value.trim().toLowerCase() || '';
  const freeOnly = document.querySelector<HTMLInputElement>('#free-only')?.checked;
  const matching = models.filter(model => (!freeOnly || model.arni_free === true) && `${model.name || ''} ${model.id}`.toLowerCase().includes(query));
  if (!matching.length) {
    list.innerHTML = `<p class="model-state muted" role="status">${models.length ? 'Модели не найдены. Измените поиск или фильтр.' : 'Для вашего аккаунта пока нет доступных моделей.'}</p>`;
    return;
  }
  const hasActivePlan = isPlanActive(account?.tariffPlan);
  const amazonFunded = (model: Model) => model.arni_bonus?.kind === 'amazon' || model.arni_bonus?.kind === 'prize';
  const prizeFunded = matching.some(model => model.arni_bonus?.kind === 'prize');
  const groups = [
    { title: prizeFunded ? 'Приз конкурса (бесплатно)' : 'Бонус Amazon (бесплатно)', models: matching.filter(amazonFunded) },
    { title: 'Бесплатные', models: matching.filter(model => model.arni_free === true) },
    { title: hasActivePlan ? 'Модели тарифа' : 'Платные модели', models: matching.filter(model => model.arni_free !== true && !amazonFunded(model) && model.arni_provider !== 'near') },
    // In no plan: a plan holder pays for these from the top-up.
    { title: hasActivePlan ? 'Без цензуры (с доп. баланса)' : 'Без цензуры', models: matching.filter(model => model.arni_provider === 'near') },
  ];
  const bonus = account?.budget?.bonus;
  const showBonus = account?.budget?.enabled && bonus && activeBonus(bonus);
  list.innerHTML = groups.filter(group => group.models.length).map(group => `<section class="model-group">
    <h3>${group.title}</h3>
    ${group.models.map(model => `<button type="button" class="model-option" data-model="${escapeHtml(model.id)}" aria-pressed="${model.id === current}">
      <span><strong>${escapeHtml(modelName(model))}</strong><small>${escapeHtml(model.arni_provider === 'bedrock' ? 'Amazon Bedrock' : model.arni_provider === 'openrouter' ? 'OpenRouter' : model.arni_provider === 'near' ? 'NEAR AI' : model.id)}${supportsImage(model) ? ' · Изображения' : ''}${model.arni_bonus?.kind === 'prize' ? ' · Приз конкурса' : model.arni_bonus?.kind === 'amazon' ? ' · Бонус Amazon' : showBonus && bonus.models.includes(model.id) ? ' · Бонус' : ''}</small></span>
      ${model.id === current ? icon('check') : ''}
    </button>`).join('')}
  </section>`).join('');
  list.querySelectorAll<HTMLButtonElement>('[data-model]').forEach(button => button.addEventListener('click', () => {
    localStorage.setItem(MODEL_KEY, button.dataset.model!);
    document.querySelector<HTMLDialogElement>('#model-dialog')?.close();
    setStatus('');
    paintModels();
    paintComposer();
  }));
}

function supportsImage(model: Model) {
  return model.architecture?.input_modalities?.includes('image') === true;
}

function setToolsOpen(open: boolean, returnFocus = false) {
  const trigger = document.querySelector<HTMLButtonElement>('#show-tools')!;
  document.querySelector<HTMLElement>('#tool-panel')!.hidden = !open;
  trigger.setAttribute('aria-expanded', String(open));
  if (returnFocus) {
    trigger.focus();
  }
}

function setStatus(text: string, error = false, chat = activeChat) {
  chat.status = { text, error };
  if (chat === activeChat) { paintStatus(); }
}

function paintStatus() {
  const status = document.querySelector<HTMLElement>('#status');
  if (status) {
    const { text, error } = activeChat.status;
    status.textContent = text;
    status.hidden = !text;
    status.classList.toggle('error', error);
  }
}

function paintImageGenModels() {
  const picker = document.querySelector<HTMLElement>('#image-gen-picker');
  const options = document.querySelector('#image-gen-options');
  if (!picker || !options) {
    return;
  }
  picker.hidden = !activeChat.draft.imageMode;
  if (picker.hidden) {
    return;
  }
  document.querySelector('#image-gen-hint')!.textContent = !freeImages
    ? 'Выберите модель и проверьте цену. Для референса прикрепите PNG или JPEG через «+» и выберите «Точные картинки».'
    : freeImages.remaining ? `Осталось бесплатных картинок: ${freeImages.remaining} из ${freeImages.limit} за 7 дней.`
      : `Бесплатные картинки закончились: ${freeImages.limit} за 7 дней.`;
  if (!imageModels.length) {
    options.innerHTML = '<p class="muted">Загружаем модели изображений…</p>';
    return;
  }
  const current = selectedImageGenModel();
  options.innerHTML = imageModels.map(model => `<button type="button" class="image-gen-option" data-image-model="${escapeHtml(model.id)}" aria-pressed="${model.id === current}">
    <span><strong>${escapeHtml(model.name)}</strong><small>${escapeHtml(model.modelName || model.id)} · ${freeImages ? 'бесплатно' : money(model.costMicros)} · ${escapeHtml(model.description)}</small></span>
    ${model.id === current ? icon('check') : ''}
  </button>`).join('');
  options.querySelectorAll<HTMLButtonElement>('[data-image-model]').forEach(button => button.addEventListener('click', () => {
    localStorage.setItem(IMAGE_GEN_MODEL_KEY, button.dataset.imageModel!);
    paintComposer();
  }));
}

function paintComposer() {
  const input = document.querySelector<HTMLTextAreaElement>('#input')!;
  const { imageMode, attachment: pendingImage } = activeChat.draft;
  const sending = !!activeChat.pending;
  const opening = activeChat.loading;
  input.placeholder = imageMode ? pendingImage ? 'Опишите, что изменить' : 'Опишите изображение' : 'Напишите сообщение…';
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
  input.readOnly = sending || opening;
  document.querySelector<HTMLElement>('#image-mode')!.hidden = !imageMode;
  document.querySelector<HTMLButtonElement>('#image-mode')!.disabled = sending || opening;
  document.querySelector<HTMLElement>('#attachment')!.hidden = !pendingImage;
  document.querySelector<HTMLButtonElement>('#remove-file')!.disabled = sending || opening;
  const backgroundButton = document.querySelector<HTMLButtonElement>('#remove-background')!;
  // Older APIs and failed config requests send no price: no price, no paid button.
  backgroundButton.hidden = imageMode || !backgroundRemoval;
  backgroundButton.disabled = sending || opening;
  backgroundButton.textContent = backgroundRemoval ? `${backgroundRemoval.name} · ${money(backgroundRemoval.costMicros)}` : '';
  document.querySelector<HTMLButtonElement>('#show-tools')!.disabled = sending || opening;
  const modelTrigger = document.querySelector<HTMLButtonElement>('#show-models')!;
  modelTrigger.hidden = imageMode;
  modelTrigger.disabled = sending;
  paintImageGenModels();
  const imageCard = imageModels.find(item => item.id === selectedImageGenModel());
  const imageModelReady = !!imageCard && imageGenEnabled !== false && (!pendingImage || imageCard.supportsReference);
  const canEditImages = imageGenEnabled && imageModels.some(item => item.supportsReference);
  document.querySelectorAll<HTMLButtonElement>('[data-edit-image]').forEach(button => { button.hidden = !canEditImages; });
  document.querySelector<HTMLButtonElement>('#send')!.disabled = sending || opening || (imageMode
    ? !input.value.trim() || !imageModelReady
    : !selectedModel() || (!input.value.trim() && !pendingImage));
}

function visibleMessages(chat: ChatView) {
  return chat.pending ? [...chat.messages, chat.pending.user, chat.pending.reply] : chat.messages;
}

function nearLatestMessage(thread: HTMLElement) {
  return thread.scrollHeight - thread.clientHeight - thread.scrollTop < 64;
}

function paintMessages(followLatest = true) {
  const thread = document.querySelector('#thread');
  if (!thread) {
    return;
  }
  const messages = visibleMessages(activeChat);
  document.querySelector('#conversation')?.classList.toggle('is-empty', !messages.length && !activeChat.loading);
  if (activeChat.loading && !messages.length) {
    thread.innerHTML = '<p class="muted empty-thread" role="status">Открываем чат…</p>';
    return;
  }
  if (!messages.length) {
    thread.innerHTML = '<div class="empty-thread"><h2>Чем помочь?</h2></div>';
    return;
  }
  const scrollTop = thread.scrollTop;
  thread.innerHTML = messages.map((message, index) => {
    const user = message.role === 'user';
    const author = user ? 'Вы' : 'Arni';
    const images = message.images.map(image => {
      if (image.preview) {
        return `<img src="${escapeHtml(image.preview)}" alt="Прикреплённое изображение" />`;
      }
      const id = escapeHtml(image.id);
      const canEdit = imageGenEnabled && imageModels.some(model => model.supportsReference);
      return `<img data-image="${id}" alt="${user ? 'Прикреплённое изображение' : 'Изображение от Арни'}" />${user ? '' : `<div class="image-actions"><button type="button" data-download="${id}">Скачать PNG</button><button type="button" data-edit-image="${id}" ${canEdit ? '' : 'hidden'}>Редактировать</button></div>`}`;
    }).join('');
    const links = message.sources?.filter(hit => /^https?:\/\//i.test(hit.url));
    const sources = links?.length ? `<ol class="sources">${links.map(hit => `<li><a href="${escapeHtml(hit.url)}" target="_blank" rel="noreferrer">${escapeHtml(hit.title)}</a></li>`).join('')}</ol>` : '';
    const copy = message.text ? `<button class="icon-button copy-button" type="button" data-copy-index="${index}" aria-label="Копировать сообщение" title="Копировать сообщение">${icon('copy')}</button>` : '';
    const served = message.servedModel ?? activeChat.servedModels.get(message.id);
    const substitute = served ? `<p class="muted">Выбранная модель сейчас недоступна, ответила ${escapeHtml(servedModelName(served))}.</p>` : '';
    const pending = activeChat.pending;
    const liveReply = pending?.reply === message;
    const activity = pending?.action === 'images' ? 'Создаём изображение…' : pending?.action === 'background' ? 'Убираем фон…' : 'Арни печатает…';
    const content = liveReply && !message.text ? `<span class="turn-progress" role="status">${activity}</span>` : renderMarkdown(message.text);
    return `<article class="bubble${user ? ' user' : ''}" aria-labelledby="message-author-${index}">
      <div class="message-header"><span id="message-author-${index}">${author}</span>${copy}</div>
      <div class="message-text"${liveReply ? ' data-live-reply' : ''}>${content}</div>
      ${images}${sources}${substitute}${message.status === 'incomplete' ? '<p class="muted">Ответ оборвался.</p>' : ''}
    </article>`;
  }).join('');
  thread.querySelectorAll<HTMLImageElement>('img[data-image]').forEach(image => {
    void loadImage(image).then(() => {
      // An image has no height until it loads, so the first scroll leaves a fresh result below the fold.
      if (followLatest && image.isConnected) {
        thread.scrollTop = thread.scrollHeight;
      }
    });
  });
  thread.scrollTop = followLatest ? thread.scrollHeight : scrollTop;
}

async function copyMessage(event: Event) {
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-copy-index]') : null;
  const message = button && visibleMessages(activeChat)[Number(button.dataset.copyIndex)];
  if (!button || !message?.text) {
    return;
  }
  const status = document.querySelector('#copy-status')!;
  status.textContent = '';
  try {
    await navigator.clipboard.writeText(message.text);
    status.textContent = 'Сообщение скопировано.';
    button.innerHTML = icon('check');
    window.setTimeout(() => { button.innerHTML = icon('copy'); }, 1500);
  } catch {
    if (button.isConnected) {
      setStatus('Не удалось скопировать сообщение. Выделите и скопируйте текст вручную.', true);
    }
  }
}

async function loadImage(image: HTMLImageElement) {
  try {
    const response = await api(`/api/web/images/${image.dataset.image}`);
    if (response.ok && image.isConnected) {
      const url = URL.createObjectURL(await response.blob());
      image.src = url;
      await image.decode().catch(() => undefined);
      URL.revokeObjectURL(url);
    }
  } catch {
    // Keep the image's alternative text if the download fails.
  }
}

/** The preview's blob URL is revoked after decoding, so saving needs its own request. */
async function downloadImage(event: Event) {
  const id = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-download]')?.dataset.download : undefined;
  if (!id) {
    return;
  }
  const chat = activeChat;
  try {
    const response = await api(`/api/web/images/${id}`);
    if (!response.ok) {
      throw new Error(await errorMessage(response));
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await response.blob());
    link.download = `arni-${id.slice(0, 8)}.png`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  } catch {
    setStatus('Не удалось скачать картинку. Попробуйте ещё раз.', true, chat);
  }
}

async function editImage(event: Event) {
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-edit-image]') : null;
  const id = button?.dataset.editImage;
  const model = imageModels.find(item => item.supportsReference);
  const chat = activeChat;
  if (!button || !id || !imageGenEnabled || !model || chat.pending || chat.loading) {
    return;
  }
  const initialAttachment = chat.draft.attachment;
  button.disabled = true;
  try {
    const response = await api(`/api/web/images/${encodeURIComponent(id)}`);
    if (!response.ok) {
      throw new Error(await errorMessage(response));
    }
    const png = await response.blob();
    if (activeChat !== chat || chat.draft.attachment !== initialAttachment || chat.pending || chat.loading) {
      return;
    }
    chat.draft.imageMode = true;
    localStorage.setItem(IMAGE_GEN_MODEL_KEY, model.id);
    showAttachment(new File([png], `arni-${id.slice(0, 8)}.png`, { type: 'image/png' }));
    void refreshImageConfig();
    document.querySelector<HTMLTextAreaElement>('#input')?.focus();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Не удалось открыть картинку для редактирования.', true, chat);
  } finally {
    button.disabled = false;
  }
}

async function refreshAccount() {
  const response = await api('/api/account');
  if (response.status === 401) {
    signOut();
    return;
  }
  const body = await response.json() as { user: Account };
  account = body.user;
}

async function refreshModels() {
  modelsLoading = true;
  modelsError = false;
  paintModels();
  try {
    const response = await api('/api/models');
    if (!response.ok) {
      throw new Error('Model catalog unavailable');
    }
    const body = await response.json() as { data: Model[] };
    models = body.data || [];
  } catch {
    modelsError = true;
  } finally {
    modelsLoading = false;
    if (document.querySelector('#composer')) {
      paintModels();
      paintComposer();
    }
  }
}

async function refreshChats() {
  const request = ++chatListRequest;
  chatsLoading = true;
  chatsError = false;
  paintChats();
  try {
    const response = await api('/api/web/chats');
    if (!response.ok) {
      throw new Error('Chat list unavailable');
    }
    const body = await response.json() as { chats: Chat[] };
    if (request === chatListRequest) {
      chats = body.chats;
      for (const { id, title } of chats) {
        const view = chatViews.get(id);
        if (view && title !== 'Новый чат') { view.title = title; }
      }
    }
  } catch {
    if (request === chatListRequest) {
      chatsError = true;
    }
  } finally {
    if (request === chatListRequest) {
      chatsLoading = false;
      paintChats();
    }
  }
}

async function openChat(id: string) {
  const chat = chatViews.get(id) ?? createChatView(id, chats.find(item => item.id === id)?.title);
  chatViews.set(id, chat);
  const shouldLoad = chat.id && !chat.pending && !chat.loading;
  if (shouldLoad) { chat.loading = true; }
  selectChat(chat);
  if (!shouldLoad) { return; }
  try {
    chat.messages = await readChat(chat.id);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Не удалось открыть чат.', true, chat);
  } finally {
    chat.loading = false;
    if (activeChat === chat) {
      paintMessages();
      paintComposer();
    }
  }
}

async function readChat(id: string, requestToken = token) {
  const response = await api(`/api/web/chats/${id}/messages`, {}, requestToken);
  if (!response.ok) {
    throw new Error(await errorMessage(response));
  }
  const body = await response.json() as { messages: Message[] };
  return body.messages;
}

function createChatView(id = '', title = ''): ChatView {
  return {
    key: id || `draft-${++nextDraftId}`, id, title: title === 'Новый чат' ? '' : title,
    draft: { text: '', attachment: null, imageMode: false },
    messages: [], servedModels: new Map(), pending: null, loading: false, unread: false, status: { text: '', error: false },
  };
}

function selectChat(chat: ChatView) {
  if (activeChat !== chat && !chatViews.has(activeChat.key)) { clearAttachment(); }
  activeChat = chat;
  chat.unread = false;
  setChatsOpen(false);
  setToolsOpen(false);
  paintChats();
  paintMessages();
  paintDraft();
  paintStatus();
  if (document.activeElement === document.body) {
    document.querySelector<HTMLElement>('#chat-title')?.focus();
  }
}

function newChat() {
  selectChat(createChatView());
  document.querySelector<HTMLTextAreaElement>('#input')?.focus();
}

async function loadMemory() {
  const response = await api('/api/web/memory');
  if (!response.ok) {
    return;
  }
  const body = await response.json() as { text: string };
  const field = document.querySelector<HTMLTextAreaElement>('#memory');
  if (field) {
    field.value = body.text;
  }
}

async function saveMemory() {
  const field = document.querySelector<HTMLTextAreaElement>('#memory');
  const response = await api('/api/web/memory', { method: 'PUT', body: JSON.stringify({ text: field?.value || '' }) });
  const status = document.querySelector('#memory-status');
  if (!status) {
    return;
  }
  status.classList.toggle('error', !response.ok);
  status.textContent = response.ok ? 'Сохранено' : await errorMessage(response);
}

function clearAttachment(chat = activeChat) {
  if (chat.draft.attachment) {
    URL.revokeObjectURL(chat.draft.attachment.preview);
    chat.draft.attachment = null;
  }
  if (chat === activeChat) { paintAttachment(); }
}

function paintAttachment() {
  const preview = document.querySelector<HTMLImageElement>('#file-preview')!;
  const name = document.querySelector('#file-name')!;
  const attachment = activeChat.draft.attachment;
  if (attachment) {
    preview.src = attachment.preview;
    name.textContent = attachment.file.name;
  } else {
    preview.removeAttribute('src');
    name.textContent = '';
  }
}

function paintDraft() {
  const input = document.querySelector<HTMLTextAreaElement>('#input')!;
  if (input.value !== activeChat.draft.text) {
    input.value = activeChat.draft.text;
  }
  paintAttachment();
  paintComposer();
}

function attachFile() {
  const input = document.querySelector<HTMLInputElement>('#file')!;
  const file = input.files?.[0];
  input.value = '';
  if (!file) {
    return;
  }
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 2_500_000) {
    setStatus('Выберите PNG или JPEG размером до 2,5 МБ.', true);
    return;
  }
  showAttachment(file);
}

function showAttachment(file: File) {
  clearAttachment();
  activeChat.draft.attachment = { file, preview: URL.createObjectURL(file) };
  const model = models.find(item => item.id === selectedModel());
  setStatus(!activeChat.draft.imageMode && model && !supportsImage(model) ? 'Чтобы отправить картинку в чат, выберите модель с поддержкой изображений.' : '');
  paintDraft();
}

function readAttachment(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Не удалось прочитать изображение.'));
    reader.readAsDataURL(file);
  });
}

async function uploadImage(image: Attachment, requestToken: string) {
  if (!image.id) {
    const dataUrl = await readAttachment(image.file);
    const response = await api('/api/web/images', { method: 'POST', body: JSON.stringify({ dataUrl }) }, requestToken);
    if (!response.ok) {
      throw new Error(await errorMessage(response));
    }
    const body = await response.json() as { id: string };
    image.id = body.id;
  }
  return image.id;
}

async function ensureChat(view: ChatView, requestToken: string) {
  if (!view.id) {
    const response = await api('/api/web/chats', { method: 'POST' }, requestToken);
    if (!response.ok) {
      throw new Error(await errorMessage(response));
    }
    const chat = await response.json() as Chat;
    if (requestToken !== token) { throw new Error('Сеанс завершён.'); }
    chatViews.delete(view.key);
    view.id = view.key = chat.id;
    chatViews.set(view.key, view);
    chats.unshift({ ...chat, title: view.title });
    paintChats();
  }
  return view.id;
}

function finishRequest(chat: ChatView, requestToken: string) {
  chat.pending = null;
  if (requestToken !== token) { return; }
  if (chat === activeChat) {
    const thread = document.querySelector<HTMLElement>('#thread');
    paintMessages(!thread || nearLatestMessage(thread));
    paintDraft();
  }
  paintChats();
  void refreshChats();
  void refreshAccount().then(() => { paintLimits(); paintModels(); }).catch(() => undefined);
  void refreshImageConfig();
}

/** Needs no chat model and leaves the typed draft alone. */
function removeBackground() {
  const chat = activeChat;
  const image = chat.draft.attachment;
  const offer = backgroundRemoval;
  if (chat.pending || chat.loading || !image || !offer) {
    return;
  }
  if (imageGenEnabled === false) {
    setStatus('Чтобы убрать фон, нужен действующий баланс: пополните его в меню аккаунта.', true);
    return;
  }
  void submitTurn(chat, 'background', offer.name, async requestToken =>
    ({ imageId: await uploadImage(image, requestToken) }));
}

function send() {
  const chat = activeChat;
  if (chat.pending || chat.loading) {
    return;
  }
  const { text: input, attachment: image, imageMode: draw } = chat.draft;
  const text = input.trim();
  const model = selectedModel();
  if (draw ? !text : !model || (!text && !image)) {
    return;
  }
  const selected = models.find(item => item.id === model);
  if (!draw && image && selected && !supportsImage(selected)) {
    setStatus('Для вложения выберите модель с поддержкой изображений.', true);
    return;
  }

  const imageGenModel = draw ? selectedImageGenModel() : '';
  const imageGenCard = draw ? imageModels.find(item => item.id === imageGenModel) : undefined;
  if (draw && (!imageGenModel || imageGenEnabled === false)) {
    setStatus(imageGenEnabled === false
      ? 'Генерация изображений пока недоступна для этого аккаунта.'
      : 'Выберите модель изображения.', true);
    return;
  }
  if (draw && image && !imageGenCard?.supportsReference) {
    setStatus('Для картинки-референса выберите «Точные картинки».', true);
    return;
  }

  if (draw) {
    void submitTurn(chat, 'images', text, async () => ({
      prompt: text, aspect_ratio: '1:1', model: imageGenModel,
      ...(image ? { reference_image: await readAttachment(image.file) } : {}),
    }));
  } else {
    void submitTurn(chat, 'messages', text, async requestToken =>
      ({ text, model, imageId: image ? await uploadImage(image, requestToken) : undefined }));
  }
}

async function submitTurn(chat: ChatView, action: ChatAction, text: string, prepare: (requestToken: string) => Promise<Record<string, unknown>>) {
  const requestToken = token;
  const draft = chat.draft;
  const attachment = draft.attachment;
  const turnId = ++nextTurnId;
  const user: Message = {
    id: `outgoing-${turnId}`, role: 'user', text, status: 'complete', sources: [],
    images: attachment ? [{ id: '', mediaType: attachment.file.type, preview: attachment.preview }] : [],
  };
  const reply: Message = { id: `reply-${turnId}`, role: 'assistant', text: '', status: 'complete', sources: [], images: [] };
  const knownIds = new Set(chat.messages.map(message => message.id));
  chat.pending = { action, user, reply };
  chat.title ||= (text || 'Картинка').slice(0, 80);
  chat.draft = { ...draft, text: action === 'background' ? draft.text : '', attachment: null };
  chatViews.set(chat.key, chat);
  setToolsOpen(false);
  setStatus('', false, chat);
  paintChats();
  paintMessages();
  paintDraft();
  let submitted = false;
  let accepted = false;
  try {
    const chatId = await ensureChat(chat, requestToken);
    const payload = await prepare(requestToken);
    if (requestToken !== token) { throw new Error('Сеанс завершён.'); }
    submitted = true;
    const response = await api(`/api/web/chats/${chatId}/${action}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }, requestToken);
    if (!response.ok) {
      throw new Error(await errorMessage(response));
    }
    accepted = true;
    if (action === 'messages') {
      if (!response.body) {
        throw new Error('Не удалось получить ответ.');
      }
      await streamReply(chat, response.body, reply);
    } else {
      const result = await response.json() as { imageId?: string };
      if (result.imageId) { reply.images = [{ id: result.imageId, mediaType: 'image/png' }]; }
    }
    chat.messages = await readChat(chatId, requestToken);
    const answer = chat.messages.at(-1);
    if (reply.servedModel && answer?.role === 'assistant') { chat.servedModels.set(answer.id, reply.servedModel); }
  } catch (error) {
    // The history can already contain the turn even if the HTTP response was lost.
    const history = submitted && requestToken === token ? await readChat(chat.id, requestToken).catch(() => null) : null;
    if (history) {
      chat.messages = history;
      accepted ||= history.some(message => !knownIds.has(message.id) && message.role === 'user' &&
        (attachment?.id && action !== 'images' ? message.images.some(item => item.id === attachment.id) : message.text === text));
    } else if (accepted) {
      user.images = attachment?.id && action !== 'images' ? [{ id: attachment.id, mediaType: attachment.file.type }] : [];
      chat.messages.push(user);
      if (reply.text || reply.images.length) { chat.messages.push(reply); }
    }
    setStatus(error instanceof Error ? error.message : 'Не удалось отправить сообщение.', true, chat);
  } finally {
    if (!accepted && requestToken === token) {
      chat.draft = draft;
    } else if (attachment) {
      URL.revokeObjectURL(attachment.preview);
    }
    chat.unread = chat !== activeChat && accepted;
    finishRequest(chat, requestToken);
  }
}

async function streamReply(chat: ChatView, body: ReadableStream<Uint8Array>, draft: Message) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split('\n');
    buffer = done ? '' : lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:') || trimmed === 'data: [DONE]') {
        continue;
      }
      let event: { choices?: Array<{ delta?: { content?: string } }>; arni_sources?: Hit[]; arni_served_model?: string; error?: { message?: string } };
      try {
        event = JSON.parse(trimmed.slice(5));
      } catch {
        continue;
      }
      if (event.error) {
        await reader.cancel().catch(() => undefined);
        throw new Error(event.error.message || 'Ответ оборвался.');
      }
      draft.sources = event.arni_sources ?? draft.sources;
      draft.servedModel = event.arni_served_model ?? draft.servedModel;
      draft.text += event.choices?.[0]?.delta?.content || '';
    }
    if (chat === activeChat && draft.text) {
      const reply = document.querySelector('[data-live-reply]');
      const thread = document.querySelector<HTMLElement>('#thread')!;
      const followReply = nearLatestMessage(thread);
      if (reply) { reply.innerHTML = renderMarkdown(draft.text); }
      if (followReply) { thread.scrollTop = thread.scrollHeight; }
    }
    if (done) {
      break;
    }
  }
}

function signOut() {
  clearAttachment();
  for (const chat of chatViews.values()) {
    if (chat.draft.attachment) { URL.revokeObjectURL(chat.draft.attachment.preview); }
  }
  chatViews.clear();
  activeChat = createChatView();
  chatListRequest++;
  billingRequest++;
  billingPayload = null;
  activeBillingSection = null;
  account = null;
  chats = [];
  chatsLoading = false;
  chatsError = false;
  token = '';
  localStorage.removeItem(TOKEN_KEY);
  renderGate('');
}

narrowScreen.addEventListener('change', () => setChatsOpen(false));
void boot().catch(() => renderGate('Не удалось подключиться к Arni. Обновите страницу и попробуйте снова.'));
