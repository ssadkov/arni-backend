import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { paymentsWithEmail } from '@/lib/adminOverview';
import { freeStepSnapshot } from '@/lib/freeSteps';
import { ago, Badge, CLIENT_NAMES, dayOf, num, PageTitle, Panel, PAYMENT_STATUS, Problem, REFUSALS, rubles, Table, when } from '../../ui';
import BanButton from './BanButton';
import UserModels from './UserModels';
import UserBudget, { ReconcileReservation } from './UserBudget';
import UserPlan from './UserPlan';
import UserPrize from './UserPrize';
import DeepSeekBonusGrant from '../DeepSeekBonusGrant';
import { budgetSnapshot } from '@/lib/budget';
import { deepSeekBonusConfig, DEEPSEEK_BONUS_LEDGER, readDeepSeekBonus } from '@/lib/deepSeekBonus';
import { AMAZON_BONUS_KIND, TARIFF_PERIOD_KIND } from '@/lib/tariffPeriod';
import { tariffPlan } from '@/lib/tariffs';
import { CONTEST_PRIZE_DEFAULT_DAYS, CONTEST_PRIZE_KIND } from '@/lib/contestPrizeLogic';
import { billingRates, formatBillingRub } from '@/lib/billingCurrency';

export const dynamic = 'force-dynamic';

async function readUserCard(id: string) {
	try {
		const user = await prisma.user.findUnique({
			where: { id },
			include: { modelAccess: true, identities: { select: { provider: true } }, budget: { include: {
				entries: { where: { NOT: [{ key: { startsWith: `${DEEPSEEK_BONUS_LEDGER}:` } }, { note: { startsWith: `${DEEPSEEK_BONUS_LEDGER}:` } }] },
					orderBy: { createdAt: 'desc' }, take: 20 },
				reservations: { orderBy: { createdAt: 'desc' }, take: 30 },
			} } },
		});
		if (!user) {
			return null;
		}
		const [models, spent, apiUsage, rates, wallet, periodWallet, amazonWallet, prizeWallet, problems, payments, last, month] = await Promise.all([
			prisma.bedrockModel.findMany(),
			prisma.usageLog.aggregate({
				where: { userId: id, NOT: { model: { endsWith: ':free' } }, OR: [{ accounting: null }, { accounting: 'legacy' }] },
				_sum: { promptTokens: true, completionTokens: true },
			}),
			prisma.usageLog.aggregate({ where: { userId: id, accounting: { in: ['reported', 'estimated'] } }, _sum: { costMicros: true, promptTokens: true, completionTokens: true } }),
			billingRates(),
			user.budget ? readDeepSeekBonus(id) : null,
			user.budget ? prisma.budgetWallet.findUnique({ where: { userId_kind: { userId: id, kind: TARIFF_PERIOD_KIND } } }) : null,
			user.budget ? prisma.budgetWallet.findUnique({ where: { userId_kind: { userId: id, kind: AMAZON_BONUS_KIND } } }) : null,
			user.budget ? prisma.budgetWallet.findUnique({ where: { userId_kind: { userId: id, kind: CONTEST_PRIZE_KIND } } }) : null,
			prisma.modelRequest.findMany({ where: { userId: id, statusCode: { gte: 400 } }, orderBy: { createdAt: 'desc' }, take: 8 }),
			paymentsWithEmail(Prisma.sql`p."userId" = ${id}`, 20),
			prisma.modelRequest.findFirst({ where: { userId: id }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, client: true } }),
			prisma.usageLog.aggregate({ where: { userId: id, createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }, _count: { _all: true }, _sum: { costMicros: true, providerCostMicros: true } }),
		]);
		const bonusSpends = wallet ? await prisma.usageLog.findMany({
			where: { userId: id, walletMicros: { gt: 0 }, createdAt: { gte: wallet.createdAt } },
			orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, createdAt: true, walletMicros: true },
		}) : [];
		return { user, models, spent, apiUsage, rates, wallet, periodWallet, amazonWallet, prizeWallet, bonusSpends, problems, payments, last, month };
	} catch {
		return 'error' as const;
	}
}

const RESERVATION_STATUS: Record<string, string> = { pending: 'ждёт сверки', reported: 'по данным провайдера', estimated: 'по оценке', refunded: 'возвращено' };

function Balance({ title, value, note, share }: { title: string; value: string; note: ReactNode; share?: number }) {
	return (
		<div className="rounded-xl border border-gray-200 bg-white p-4">
			<div className="text-sm text-gray-600">{title}</div>
			<div className="mt-0.5 text-2xl font-bold tabular-nums">{value}</div>
			{share !== undefined && <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-100"><div className={`h-full rounded-full ${share >= 80 ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${Math.min(100, Math.max(0, share))}%` }} /></div>}
			<div className="mt-1.5 text-xs text-gray-500">{note}</div>
		</div>
	);
}

/** Forms and history that are rarely needed stay folded, so the state of the account fits on one screen. */
function Fold({ title, note, children }: { title: string; note: string; children: ReactNode }) {
	return (
		<details className="group rounded-xl border border-gray-200 bg-white">
			<summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 hover:bg-gray-50">
				<span><span className="font-semibold">{title}</span><span className="block text-xs text-gray-500">{note}</span></span>
				<span aria-hidden className="text-gray-400 transition group-open:rotate-90">›</span>
			</summary>
			<div className="overflow-x-auto border-t border-gray-100 p-5">{children}</div>
		</details>
	);
}

function Back() {
	return <Link href="/admin/users" className="text-sm text-indigo-700 hover:underline">← Пользователи</Link>;
}

export default async function UserAccessPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const card = await readUserCard(id);
	if (card === 'error') {
		return <div className="space-y-4"><Back /><Problem>Карточка не открылась: запрос к базе не прошёл. Обновите страницу.</Problem></div>;
	}
	if (!card) {
		notFound();
	}
	const { user, models, spent, apiUsage, rates, wallet, periodWallet, amazonWallet, prizeWallet, bonusSpends, problems, payments, last, month } = card;

	const spentTokens = (spent._sum.promptTokens || 0) + (spent._sum.completionTokens || 0);
	const grants = new Map(user.modelAccess.map((grant) => [grant.modelId, grant.enabled]));
	const budget = user.budget ? budgetSnapshot(user.budget, new Date(), wallet) : null;
	const bonus = budget?.bonus;
	const campaign = deepSeekBonusConfig();
	const money = (micros: number) => formatBillingRub(micros, rates.RUB);
	const modelPrice = (usd: number | null) => formatBillingRub(usd === null ? null : usd * 1_000_000, rates.RUB);
	models.sort((a, b) => {
		if (a.outputPerMillion == null && b.outputPerMillion == null) {
			return a.name.localeCompare(b.name);
		}
		if (a.outputPerMillion == null) {
			return 1;
		}
		if (b.outputPerMillion == null) {
			return -1;
		}
		return a.outputPerMillion - b.outputPerMillion || a.name.localeCompare(b.name);
	});

	const now = new Date();
	const planTitle = user.budget?.planId ? (tariffPlan(user.budget.planId)?.title ?? user.budget.planId) : null;
	const planActive = Boolean(planTitle && user.budget?.paidUntil && user.budget.paidUntil > now);
	const noExpiry = budget ? new Date(budget.validUntil).getUTCFullYear() >= 2099 : false;
	const steps = freeStepSnapshot(user, now);
	const until = (date: Date) => date <= now ? `срок истёк ${dayOf(date)}` : `до ${when(date)}`;
	// Whole rubles on the cards and an unbreakable "≈ 700 ₽"; the tables below keep the exact sums.
	const about = (micros: number) => formatBillingRub(micros, rates.RUB, 0).replaceAll(' ', '\u00a0');
	const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;
	const usedShare = (used: number, limit: number) => limit > 0 ? Math.round(100 * used / limit) : 0;

	return (
		<div className="space-y-4">
			<Back />
			<PageTitle title={user.email} note={<>
				{[...new Set(user.identities.map(item => item.provider))].join(', ') || 'вход не привязан'}, с {dayOf(user.createdAt)}, последний запрос {ago(last?.createdAt ?? null, now)}{last?.client ? ` (${CLIENT_NAMES[last.client] ?? last.client})` : ''}
				<span className="block font-mono text-xs break-all">{user.id}</span>
			</>}>
				<BanButton userId={user.id} email={user.email} isBanned={user.isBanned} />
			</PageTitle>

			<div className="flex flex-wrap gap-1.5">
				{user.isBanned && <Badge tone="red">Заблокирован</Badge>}
				{planTitle && <Badge tone={planActive ? 'blue' : 'red'}>{planActive ? `Тариф «${planTitle}» до ${dayOf(user.budget!.paidUntil!)}` : `Тариф «${planTitle}» закончился`}</Badge>}
				{budget && !budget.enabled && <Badge tone="amber">Доступ приостановлен</Badge>}
				{budget?.enabled && budget.expired && <Badge tone="red">Срок доступа истёк</Badge>}
				{budget?.limitsEnabled === false && <Badge tone="green">Лимиты сняты</Badge>}
				{!budget && <Badge>Только бесплатные модели</Badge>}
				{user.proWaitlistAt && !planActive && <Badge tone="amber">В листе ожидания{user.proWaitlistContact ? `: ${user.proWaitlistContact}` : ''}</Badge>}
			</div>

			<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
				{periodWallet && <Balance title="Осталось в тарифе" value={`${Math.round(100 * periodWallet.balanceMicros / Math.max(1, periodWallet.grantedMicros))}%`} share={usedShare(periodWallet.grantedMicros - periodWallet.balanceMicros, periodWallet.grantedMicros)} note={`${about(periodWallet.balanceMicros)} из ${about(periodWallet.grantedMicros)}, ${until(periodWallet.expiresAt)}`} />}
				{budget && <Balance title="Баланс" value={about(budget.balanceMicros)} note={noExpiry ? 'без срока' : until(new Date(budget.validUntil))} />}
				{budget && ([['Потратил за 5 часов', budget.fiveHour], ['Потратил за неделю', budget.weekly]] as const).map(([label, window]) => (
					<Balance key={label} title={label} value={about(window.usedMicros)} share={budget.limitsEnabled === false ? undefined : Math.max(usedShare(window.usedMicros, window.limitMicros), usedShare(window.requests, window.requestLimit))}
						note={budget.limitsEnabled === false ? `Без лимита, запросов ${num(window.requests)}` : <>из {about(window.limitMicros)}, запросов {num(window.requests)} из {num(window.requestLimit)}. {window.resetsAt ? `Сброс ${when(new Date(window.resetsAt))}` : 'Отсчёт пойдёт с первого запроса'}</>} />
				))}
				{amazonWallet && <Balance title="Бонус Amazon" value={about(amazonWallet.balanceMicros)} note={`из ${about(amazonWallet.grantedMicros)}, ${until(amazonWallet.expiresAt)}`} />}
				{prizeWallet && <Balance title="Приз конкурса" value={usd(prizeWallet.balanceMicros)} note={`из ${usd(prizeWallet.grantedMicros)}, ${until(prizeWallet.expiresAt)}`} />}
				{bonus && <Balance title="Бонус DeepSeek" value={about(bonus.balanceMicros)} note={`из ${about(bonus.grantedMicros)}, ${until(new Date(bonus.expiresAt))}`} />}
				<Balance title="Запросов за 30 дней" value={num(month._count._all)} note={`списано ${about(month._sum.costMicros ?? 0)}, нам стоило ${about(month._sum.providerCostMicros ?? 0)}`} />
				<Balance title="Бесплатные шаги сегодня" value={`${steps.used} из ${steps.limit}`} note={`всего ${num(steps.total)}`} />
			</div>

			<div className="grid items-start gap-4 xl:grid-cols-2">
				<Panel title="Последние сбои и отказы" action={<Link href={`/admin/traffic?user=${encodeURIComponent(user.id)}`} className="text-sm text-indigo-700 hover:underline">Все запросы</Link>} flush>
					<Table head={['Когда', 'Модель', 'Причина']} empty={problems.length === 0 ? 'Ошибок не было.' : null}>
						{problems.map(row => {
							const refusal = row.error ? REFUSALS[row.error] : undefined;
							return <tr key={row.id}>
								<td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{when(row.createdAt)}</td>
								<td className="px-4 py-2.5 break-all">{row.model.split('/').pop()}</td>
								<td className="px-4 py-2.5"><Badge tone={refusal?.tone ?? (row.statusCode >= 500 ? 'red' : 'amber')}>{refusal?.text ?? `Ошибка ${row.statusCode}`}</Badge>{row.error && !refusal && <span className="mt-1 block text-xs break-words text-gray-500">{row.error}</span>}</td>
							</tr>;
						})}
					</Table>
				</Panel>
				<Panel title="Платежи" flush>
					<Table head={['Когда', { label: 'Сумма', right: true }, 'Статус', 'Счёт']} empty={payments.length === 0 ? 'Не платил.' : null}>
						{payments.map(row => <tr key={row.idAccount}>
							<td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{when(row.at)}</td>
							<td className="px-4 py-2.5 text-right font-medium whitespace-nowrap tabular-nums">{rubles(row.amountKopecks)}</td>
							<td className="px-4 py-2.5"><Badge tone={PAYMENT_STATUS[row.status]?.tone}>{PAYMENT_STATUS[row.status]?.text ?? row.status}</Badge>{row.testMode && <> <Badge>тест</Badge></>}</td>
							<td className="px-4 py-2.5 text-gray-500">{row.accountNumber || row.idAccount}</td>
						</tr>)}
					</Table>
				</Panel>
			</div>

			<Fold title="Начислить деньги, срок, лимиты" note="Пополнить баланс, продлить доступ, изменить или снять лимиты">
				<UserBudget key={rates.RUB ?? 'USD'} userId={user.id} rubRate={rates.RUB} budget={user.budget ? { enabled: user.budget.enabled, limitsEnabled: user.budget.limitsEnabled, fiveHourLimitMicros: user.budget.fiveHourLimitMicros, weeklyLimitMicros: user.budget.weeklyLimitMicros, fiveHourRequestLimit: user.budget.fiveHourRequestLimit, weeklyRequestLimit: user.budget.weeklyRequestLimit } : null} />
			</Fold>
			<Fold title="Назначить или снять тариф" note="Без оплаты через кассу">
				<UserPlan userId={user.id} currentPlanId={user.budget?.planId ?? null} limitsEnabled={user.budget?.limitsEnabled ?? true} />
			</Fold>
			<Fold title="Начислить приз конкурса" note="Отдельный баланс на модели бонуса Amazon">
				<UserPrize userId={user.id} defaultDays={CONTEST_PRIZE_DEFAULT_DAYS} />
			</Fold>
			{!bonus && campaign && campaign.expiresAt > now && budget?.enabled && !budget.expired && !user.isBanned && <Fold title="Начислить бонус DeepSeek" note="По действующей акции"><DeepSeekBonusGrant userId={user.id} /></Fold>}

			{user.budget && <Fold title={`Расходы и журнал баланса${user.budget.reservations.some(row => row.status === 'pending') ? ', есть незакрытый резерв' : ''}`} note={`Всего списано ${money(apiUsage._sum.costMicros || 0)}, токенов на входе ${num(apiUsage._sum.promptTokens || 0)}, на выходе ${num(apiUsage._sum.completionTokens || 0)}`}>
				<p className="mb-3 text-xs text-gray-500">«Ждёт сверки»: запрос идёт или оборвался. Через 10 минут такой резерв можно закрыть: у чата Bedrock деньги вернутся, у OpenRouter и картинок останутся списанными. «По оценке»: провайдер не прислал расход, удержан резерв.</p>
				<Table head={['Когда', 'Модель', { label: 'Вход / выход', right: true }, { label: 'Стоимость', right: true }, 'Учёт']} empty={user.budget.reservations.length === 0 ? 'Расходов пока нет.' : null}>
					{user.budget.reservations.map(row => <tr key={row.id}>
						<td className="px-4 py-2 whitespace-nowrap text-gray-600" title={row.id}>{when(row.createdAt)}</td>
						<td className="px-4 py-2 break-all">{row.model}</td>
						<td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">{row.promptTokens === null ? '—' : num(row.promptTokens)} / {row.completionTokens === null ? '—' : num(row.completionTokens)}</td>
						<td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">{money(row.costMicros ?? row.reservedMicros)}</td>
						<td className="px-4 py-2">{RESERVATION_STATUS[row.status] ?? row.status}{row.status === 'pending' && <ReconcileReservation userId={user.id} reservationId={row.id} />}</td>
					</tr>)}
				</Table>
				<h3 className="mt-6 mb-2 font-semibold">Журнал баланса</h3>
				<Table head={['Когда', 'Запись', { label: 'Сумма', right: true }]} empty={user.budget.entries.length === 0 ? 'Записей нет.' : null}>
					{user.budget.entries.map(entry => <tr key={entry.id}>
						<td className="px-4 py-2 whitespace-nowrap text-gray-600">{when(entry.createdAt)}</td>
						<td className="px-4 py-2">{entry.note} <span className="text-xs text-gray-400">{entry.kind}</span></td>
						<td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">{money(entry.amountMicros)}</td>
					</tr>)}
				</Table>
				{bonusSpends.length > 0 && <>
					<h3 className="mt-6 mb-2 font-semibold">Траты бонуса DeepSeek</h3>
					<ul className="text-sm">{bonusSpends.map(row => <li key={row.id}>{when(row.createdAt)}: {money(row.walletMicros)}</li>)}</ul>
				</>}
			</Fold>}

			<Fold title="Модели этого человека" note="Открыть или закрыть модель Bedrock только для него">
				<UserModels
					userId={user.id}
					selected={user.bedrockModelId}
					rows={models.map(model => {
						const grant = grants.get(model.id);
						return {
							id: model.id,
							name: model.name,
							inputPrice: modelPrice(model.inputPerMillion),
							outputPrice: modelPrice(model.outputPerMillion),
							globalEnabled: model.enabled,
							mode: grant === undefined ? 'default' as const : grant ? 'on' as const : 'off' as const,
						};
					})}
				/>
			</Fold>
			<Fold title="Старый баланс в токенах" note="Только история: новые запросы его не тратят, если есть баланс в деньгах">
				<p className="text-sm">Выделено {num(user.tokenBalance + spentTokens)}, потрачено {num(spentTokens)}, осталось {num(user.tokenBalance)}.</p>
			</Fold>
		</div>
	);
}
