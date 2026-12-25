import { billingRates, formatBillingRub } from '@/lib/billingCurrency';
import { listUsers, USER_FILTERS, USER_SORTS, USERS_PER_PAGE, type UserFilter, type UserRow, type UserSort } from '@/lib/adminOverview';
import { deepSeekBonusConfig, deepSeekBonusReport } from '@/lib/deepSeekBonus';
import { freeStepSnapshot } from '@/lib/freeSteps';
import { tariffPlan } from '@/lib/tariffs';
import DeepSeekBonusGrant from './DeepSeekBonusGrant';
import { ago, Badge, Chips, dayOf, num, PageTitle, Panel, Problem, Table, UserLink } from '../ui';

export const dynamic = 'force-dynamic';

const FILTER_LABELS: Record<UserFilter, string> = { all: 'Все', plan: 'С тарифом', balance: 'С балансом', expired: 'Срок истёк', free: 'Бесплатно', banned: 'Заблокированы' };
const SORT_LABELS: Record<UserSort, string> = { new: 'Новые', active: 'Недавно заходили', spend: 'Больше тратят', balance: 'Больше остаток' };

type Params = { q?: string | string[]; show?: string | string[]; sort?: string | string[]; page?: string | string[] };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

function Access({ user, now, money }: { user: UserRow; now: Date; money: (micros: number) => string }) {
	const plan = user.planId && user.paidUntil && user.paidUntil > now ? tariffPlan(user.planId)?.title ?? user.planId : null;
	const left = user.balanceMicros ?? 0;
	const expired = user.validUntil !== null && user.validUntil <= now;
	return (
		<div className="space-y-0.5">
			{user.isBanned && <Badge tone="red">Заблокирован</Badge>}
			{plan && <div><Badge tone="blue">{plan}</Badge> <span className="text-xs text-gray-500">до {dayOf(user.paidUntil!)}</span></div>}
			{user.validUntil && (left !== 0 || !plan) && <div className="whitespace-nowrap">
				<span className="font-medium tabular-nums">{money(left)}</span>{' '}
				{user.enabled === false ? <Badge tone="amber">пауза</Badge> : expired && !plan ? <Badge tone="red">срок истёк {dayOf(user.validUntil)}</Badge>
					: !plan && <span className="text-xs text-gray-500">{user.validUntil.getUTCFullYear() >= 2099 ? 'без срока' : `до ${dayOf(user.validUntil)}`}</span>}
			</div>}
			{!user.validUntil && !user.isBanned && <span className="text-gray-500">Бесплатно</span>}
			{user.proWaitlistAt && !plan && <div><Badge tone="amber">ждёт тариф</Badge></div>}
		</div>
	);
}

export default async function UsersPage({ searchParams }: { searchParams: Promise<Params> }) {
	const params = await searchParams;
	const q = one(params.q).trim().slice(0, 200);
	const filter = USER_FILTERS.find(item => item === one(params.show)) ?? 'all';
	const sort = USER_SORTS.find(item => item === one(params.sort)) ?? 'new';
	const page = Math.min(10_000, Math.max(1, Math.floor(Number(one(params.page))) || 1));
	const now = new Date();
	const [list, rates, bonus] = await Promise.all([listUsers({ q, filter, sort, page }, now).catch(() => null), billingRates(), deepSeekBonusReport().catch(() => null)]);
	const money = (micros: number) => formatBillingRub(micros, rates.RUB, 0);
	const link = (change: { show?: UserFilter; sort?: UserSort; page?: number }) => {
		const next = { show: filter, sort, page: 1, ...change };
		const query = new URLSearchParams({ ...(q && { q }), ...(next.show !== 'all' && { show: next.show }), ...(next.sort !== 'new' && { sort: next.sort }), ...(next.page > 1 && { page: String(next.page) }) });
		return `/admin/users${query.size ? `?${query}` : ''}`;
	};
	const total = list?.counts[filter] ?? 0;
	const pages = Math.max(1, Math.ceil(total / USERS_PER_PAGE));
	const campaign = deepSeekBonusConfig();

	return (
		<div className="space-y-4">
			<PageTitle title="Пользователи" note={q ? `Поиск: «${q}», найдено ${num(list?.counts.all ?? 0)}` : 'Нажмите на почту, чтобы открыть карточку: баланс, тариф, ошибки'}>
				<form action="/admin/users" role="search" className="flex gap-2">
					{filter !== 'all' && <input type="hidden" name="show" value={filter} />}
					{sort !== 'new' && <input type="hidden" name="sort" value={sort} />}
					<input name="q" type="search" key={q} defaultValue={q} aria-label="Почта или ID" placeholder="Почта или ID" className="w-56 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm" />
					<button className="rounded-md bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-700">Найти</button>
				</form>
			</PageTitle>

			{!list && <Problem>Список не загрузился: запрос к базе не прошёл.</Problem>}

			<div className="flex flex-wrap items-center justify-between gap-3">
				<Chips items={USER_FILTERS.map(item => ({ label: FILTER_LABELS[item], href: link({ show: item }), active: item === filter, count: list?.counts[item] }))} />
				<div className="flex flex-wrap items-center gap-2 text-sm text-gray-500">Сначала: <Chips items={USER_SORTS.map(item => ({ label: SORT_LABELS[item], href: link({ sort: item }), active: item === sort }))} /></div>
			</div>

			<Panel flush>
				<Table head={['Пользователь', 'Доступ', 'Последний запрос', { label: 'Запросов за 30 дней', right: true }, { label: 'Себестоимость', right: true }, { label: 'Бесплатные шаги', right: true }]}
					empty={list && list.rows.length === 0 ? (q ? 'Никого не нашли. Проверьте почту или уберите фильтр.' : 'Здесь пока никого нет.') : null}>
					{list?.rows.map(user => {
						const steps = freeStepSnapshot(user, now);
						return (
							<tr key={user.id} className="align-top hover:bg-gray-50">
								<td className="min-w-52 px-4 py-3"><UserLink id={user.id} email={user.email} /><div className="text-xs text-gray-500">{user.providers ?? 'вход не привязан'}, с {dayOf(user.createdAt)}</div></td>
								<td className="px-4 py-3"><Access user={user} now={now} money={money} /></td>
								<td className="px-4 py-3 whitespace-nowrap text-gray-600">{ago(user.lastAt, now)}</td>
								<td className="px-4 py-3 text-right tabular-nums">{num(user.requests)}</td>
								<td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">{user.providerMicros ? money(user.providerMicros) : '—'}</td>
								<td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">{steps.used} из {steps.limit}<div className="text-xs text-gray-500">всего {num(steps.total)}</div></td>
							</tr>
						);
					})}
				</Table>
			</Panel>

			{pages > 1 && <div className="flex items-center gap-3 text-sm text-gray-600">
				<Chips items={[...(page > 1 ? [{ label: 'Назад', href: link({ page: page - 1 }), active: false }] : []), ...(page < pages ? [{ label: 'Дальше', href: link({ page: page + 1 }), active: false }] : [])]} />
				Страница {page} из {pages}
			</div>}

			{bonus && campaign && campaign.expiresAt > now && <Panel title="Бонус DeepSeek">
				<p className="mb-2 text-sm text-gray-600">Начислено {money(bonus.grantedMicros)}, потрачено {money(bonus.spentMicros)}, осталось {money(bonus.remainingMicros)}. Пользовались {bonus.spendingAccounts} из {bonus.accounts}.</p>
				<DeepSeekBonusGrant />
			</Panel>}
		</div>
	);
}
