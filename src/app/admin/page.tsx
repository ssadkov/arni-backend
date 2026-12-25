import Link from 'next/link';
import { Suspense, type ReactNode } from 'react';
import { formatBillingRub } from '@/lib/billingCurrency';
import { DASHBOARD_RANGE_OPTIONS, loadAdminDashboard, parseDashboardDays, type AdminDashboardData } from '@/lib/adminDashboard';
import { freeBedrockReport, loadAttention, topSpenders } from '@/lib/adminOverview';
import { tariffPlan } from '@/lib/tariffs';
import DashboardCharts from './DashboardCharts';
import OpenRouterStatusStrip, { OpenRouterStatusFallback } from './OpenRouterStatusStrip';
import { ago, Badge, Chips, dayOf, num, PageTitle, Panel, PAYMENT_STATUS, Problem, REFUSALS, rubles, UserLink, when, type Tone } from './ui';

export const dynamic = 'force-dynamic';

type Money = (micros: number, digits?: number) => string;

function seconds(ms: number | null): string {
	return ms === null ? '—' : `${(ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с`;
}

function percent(value: number | null): string {
	return value === null ? '—' : `${value.toLocaleString('ru-RU')}%`;
}

/** Growth against the previous window. `good` says whether more is better; without it the badge stays neutral. */
function Delta({ value, good }: { value: number | null; good?: boolean }) {
	if (value === null) { return null; }
	const tone: Tone = value === 0 || good === undefined ? 'gray' : value > 0 === good ? 'green' : 'amber';
	return <Badge tone={tone}>{value > 0 ? '+' : ''}{num(value)}%</Badge>;
}

function Kpi({ title, value, delta, href, children }: { title: string; value: string; delta?: ReactNode; href: string; children: ReactNode }) {
	return (
		<Link href={href} className="block rounded-xl border border-gray-200 bg-white p-5 transition hover:border-gray-400">
			<div className="flex items-center justify-between gap-2 text-sm text-gray-600">{title}{delta}</div>
			<p className="mt-1 text-3xl font-bold text-gray-900 tabular-nums">{value}</p>
			<div className="mt-2 space-y-0.5 text-xs text-gray-500">{children}</div>
		</Link>
	);
}

function Row({ badge, tone, who, detail, at }: { badge: string; tone: Tone; who?: { userId: string; email: string }; detail?: ReactNode; at?: string }) {
	return (
		<li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
			<Badge tone={tone}>{badge}</Badge>
			{who && <UserLink id={who.userId} email={who.email} />}
			{detail && <span className="text-gray-600">{detail}</span>}
			{at && <span className="ml-auto text-xs whitespace-nowrap text-gray-400">{at}</span>}
		</li>
	);
}

/** People and payments that wait for an admin, then what happened last. */
async function People({ alerts, money, now }: { alerts: AdminDashboardData['alerts']; money: Money; now: Date }) {
	const data = await loadAttention(now);
	const rows: ReactNode[] = [
		...data.review.map(row => <Row key={row.idAccount} badge="Платёж" tone="red" who={row} detail={<>{rubles(row.amountKopecks)} · <Link href="/admin/payments?show=review" className="underline">{(PAYMENT_STATUS[row.status]?.text ?? row.status).replace('Разобрать: ', '')}</Link></>} at={when(row.at)} />),
		alerts.errorRate24h !== null && alerts.errorRate24h >= 5 && alerts.requests24h >= 10
			&& <Row key="5xx" badge="Сбои" tone="red" detail={<Link href="/admin/traffic?show=errors" className="underline">{percent(alerts.errorRate24h)} запросов за сутки упали с ошибкой сервера</Link>} />,
		...data.stopped.map(row => <Row key={`stop-${row.userId}`} badge={REFUSALS[row.reason]?.text ?? row.reason} tone={REFUSALS[row.reason]?.tone ?? 'amber'} who={row} detail={row.times > 1 ? `${row.times} отказов за сутки` : undefined} at={ago(row.last, now)} />),
		...data.expired.filter(row => !data.stopped.some(item => item.userId === row.userId)).map(row => <Row key={`exp-${row.userId}`} badge="Срок истёк" tone="amber" who={row} detail={`на счёте осталось ${money(row.balanceMicros, 0)}`} at={dayOf(row.since)} />),
		...data.expiring.map(row => <Row key={`plan-${row.userId}`} badge="Тариф кончается" tone="blue" who={row} detail={`«${tariffPlan(row.planId)?.title ?? row.planId}» до ${dayOf(row.until)}`} />),
		...data.stale.map(row => <Row key={`stale-${row.userId}`} badge="Завис резерв" tone="amber" who={row} detail={`${row.count} шт., закройте в карточке`} />),
		alerts.unpricedPaid7d > 0 && <Row key="unpriced" badge="Нет цены" tone="amber" detail={`${num(alerts.unpricedPaid7d)} платных запросов за неделю без стоимости`} />,
		alerts.telegramErrors24h > 0 && <Row key="telegram" badge="Telegram" tone="amber" detail={`${num(alerts.telegramErrors24h)} сообщений не доставлено за сутки`} />,
	].filter(Boolean);
	return (
		<div className="grid gap-4 xl:grid-cols-[3fr_2fr]">
			<Panel title={rows.length ? `Требует внимания: ${rows.length}` : 'Требует внимания'} note="Кто остановился и какие платежи не прошли до конца">
				{data.failed.length > 0 && <Problem>Не загрузилось: {data.failed.join(', ')}.</Problem>}
				{rows.length ? <ul className="max-h-[31rem] divide-y divide-gray-100 overflow-y-auto">{rows}</ul> : data.failed.length === 0 && <p className="py-6 text-sm text-gray-500">Всё спокойно: никто не упёрся в лимиты, платежи разобраны.</p>}
			</Panel>
			<div className="grid content-start gap-4 sm:grid-cols-2 xl:grid-cols-1">
				<Panel title="Последние оплаты" action={<Link href="/admin/payments" className="text-sm text-indigo-700 hover:underline">Все</Link>}>
					{data.payments.length ? <ul className="divide-y divide-gray-100">{data.payments.map(row => (
						<li key={row.idAccount} className="flex items-baseline gap-3 py-1.5 text-sm">
							<UserLink id={row.userId} email={row.email} />
							<span className={`ml-auto font-semibold whitespace-nowrap tabular-nums ${row.status === 'REFUNDED' ? 'text-amber-700' : ''}`}>{row.status === 'REFUNDED' ? 'возврат ' : ''}{rubles(row.amountKopecks)}</span>
							<span className="text-xs whitespace-nowrap text-gray-400">{when(row.at)}</span>
						</li>))}</ul> : <p className="text-sm text-gray-500">Оплат пока нет.</p>}
				</Panel>
				<Panel title="Новые пользователи" action={<Link href="/admin/users" className="text-sm text-indigo-700 hover:underline">Все</Link>}>
					<ul className="divide-y divide-gray-100">{data.signups.map(row => (
						<li key={row.userId} className="flex items-baseline gap-3 py-1.5 text-sm">
							<UserLink id={row.userId} email={row.email} />
							<span className={`ml-auto text-xs whitespace-nowrap ${row.requests ? 'text-gray-500' : 'text-amber-700'}`}>{row.requests ? `запросов: ${num(row.requests)}` : 'ничего не спросил'}</span>
							<span className="text-xs whitespace-nowrap text-gray-400">{ago(row.createdAt, now)}</span>
						</li>))}</ul>
				</Panel>
			</div>
		</div>
	);
}

function Meter({ label, used, limit, text }: { label: string; used: number; limit: number; text: string }) {
	const share = limit > 0 ? Math.min(100, Math.round(100 * used / limit)) : 0;
	return (
		<div>
			<div className="flex justify-between gap-3 text-xs"><span className="text-gray-600">{label}</span><span className="tabular-nums text-gray-900">{text}</span></div>
			<div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100"><div className={`h-full rounded-full ${share >= 80 ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${share}%` }} /></div>
		</div>
	);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
	return <div className="flex justify-between gap-3 py-1 text-sm"><dt className="text-gray-500">{label}</dt><dd className="text-right font-medium tabular-nums">{children}</dd></div>;
}

export default async function AdminDashboard({ searchParams }: { searchParams: Promise<{ days?: string | string[] }> }) {
	const days = parseDashboardDays((await searchParams).days);
	const now = new Date();
	const [data, spenders, gift] = await Promise.all([loadAdminDashboard(days, now), topSpenders(new Date(now.getTime() - days * 86_400_000)), freeBedrockReport(now)]);
	const money: Money = (micros, digits = 0) => formatBillingRub(micros, data.rubPerUsd, digits).replaceAll(' ', '\u00a0');
	const { revenue, economics, users, plans, reliability, bonuses } = data;

	return (
		<div className="space-y-4">
			<PageTitle title="Дашборд" note={<>За {days} дней, сравнение с предыдущими {days}. Время UTC+5{data.rubPerUsd ? `, курс ${data.rubPerUsd.toLocaleString('ru-RU')} ₽ за $` : ', курс рубля недоступен'}</>}>
				<Chips items={DASHBOARD_RANGE_OPTIONS.map(option => ({ label: `${option} дней`, href: option === 30 ? '/admin' : `/admin?days=${option}`, active: option === days }))} />
				<a href="/api/admin/usage/export" className="rounded-full border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-700 hover:border-gray-400">Скачать CSV за 30 дней</a>
			</PageTitle>

			{data.dbError && <Problem>Часть запросов к базе не прошла, цифры ниже могут быть неполными.</Problem>}

			<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
				<Kpi title="Получили от клиентов" value={rubles(revenue.netKopecks)} delta={<Delta value={revenue.deltaPercent} good />} href="/admin/payments">
					<p>Тарифы {rubles(revenue.planKopecks)}, пополнения {rubles(revenue.topupKopecks)}</p>
					<p>Оплат: {num(revenue.paidCount)}{revenue.refundCount ? `, возвратов: ${num(revenue.refundCount)} на ${rubles(revenue.refundedKopecks)}` : ''}</p>
				</Kpi>
				<Kpi title="Себестоимость моделей" value={money(economics.providerMicros)} delta={<Delta value={economics.providerDeltaPercent} good={false} />} href="#costs">
					<p>Деньгами {money(economics.openRouterProviderMicros + economics.otherProviderMicros)}, кредитами AWS {money(economics.bedrockProviderMicros)}</p>
					<p>С клиентов списано {money(economics.chargedMicros)}{economics.effectiveMarkup !== null ? `, в ${economics.effectiveMarkup.toLocaleString('ru-RU')} раза больше` : ''}</p>
				</Kpi>
				<Kpi title="Активные пользователи" value={num(users.activeInRange)} href="/admin/users?sort=active">
					<p>За сутки {num(users.dau)}, за неделю {num(users.wau)}, за месяц {num(users.mau)}</p>
					<p>Новых {num(users.newInRange)} (раньше {num(users.prevNewInRange)}), всего {num(users.total)}</p>
				</Kpi>
				<Kpi title="Действующие тарифы" value={num(plans.activeTotal)} delta={plans.expiringIn7d > 0 ? <Badge tone="amber">кончается: {plans.expiringIn7d}</Badge> : undefined} href="/admin/users?show=plan">
					<p>{plans.byPlan.map(plan => `${plan.title} ${plan.count}`).join(', ')}</p>
					<p>На балансах {money(plans.totalTopupBalanceMicros)}, в тарифах {money(plans.activePeriodBalanceMicros)}</p>
				</Kpi>
			</div>

			<Suspense fallback={<Panel title="Требует внимания"><p className="py-6 text-sm text-gray-500">Загрузка…</p></Panel>}>
				<People alerts={data.alerts} money={money} now={now} />
			</Suspense>

			<Suspense fallback={<OpenRouterStatusFallback />}><OpenRouterStatusStrip /></Suspense>

			<div id="costs" className="scroll-mt-4">
				<DashboardCharts currencySymbol={data.rubPerUsd ? '₽' : '$'} finance={data.series.finance} activity={data.series.activity} reliability={data.series.reliability} topModels={data.series.topModels} />
			</div>

			<div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
				<Panel title="Кто тратит больше всех" note="Наша себестоимость за период">
					{spenders.length ? <ol className="divide-y divide-gray-100">{spenders.map(row => (
						<li key={row.userId} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
							<UserLink id={row.userId} email={row.email} />
							<span className="font-medium whitespace-nowrap tabular-nums">{money(row.providerMicros)}</span>
						</li>))}</ol> : <p className="text-sm text-gray-500">Платных запросов не было.</p>}
				</Panel>
				<Panel title="Кредиты AWS" note="Бонусы и бесплатная модель">
					<div className="space-y-3">
						{gift ? <>
							<Meter label="Бесплатная модель, всего" used={gift.total} limit={gift.limits.allTimeMicros} text={`$${(gift.total / 1e6).toFixed(2)} из $${gift.limits.allTimeMicros / 1e6}`} />
							<Meter label="Бесплатная модель, сегодня" used={gift.today} limit={gift.limits.allDayMicros} text={`$${(gift.today / 1e6).toFixed(2)} из $${gift.limits.allDayMicros / 1e6}`} />
							<Meter label="Занято мест" used={gift.users} limit={gift.limits.maxUsers} text={`${num(gift.users)} из ${num(gift.limits.maxUsers)}`} />
						</> : <p className="text-sm text-gray-500">Бесплатная модель выключена.</p>}
						<Meter label="Бонус Amazon по тарифам" used={bonuses.amazon.spentMicros} limit={bonuses.amazon.grantedMicros} text={`${money(bonuses.amazon.spentMicros)} из ${money(bonuses.amazon.grantedMicros)}`} />
						<p className="text-xs text-gray-500">Остаток самих кредитов виден только в AWS: Billing → Credits.</p>
					</div>
				</Panel>
				<Panel title="Запас тарифов" note="Сколько потратили из суммы за 30 дней">
					<div className="space-y-3">{plans.utilization.buckets.map(bucket => <Meter key={bucket.label} label={bucket.label} used={bucket.count} limit={plans.utilization.activeSliders} text={num(bucket.count)} />)}</div>
					<p className="mt-3 text-xs text-gray-500">{plans.utilization.nearLimitCount > 0 ? `Скоро кончится у ${plans.utilization.nearLimitCount}: им можно предложить тариф выше.` : 'Близко к концу никого нет.'}</p>
				</Panel>
				<Panel title="Качество ответов" action={<Link href="/admin/traffic" className="text-sm text-indigo-700 hover:underline">Подробно</Link>}>
					<dl className="divide-y divide-gray-100">
						<Fact label="Успешных за неделю">{percent(reliability.successRate7d)}</Fact>
						<Fact label="Ответила замена">{num(reliability.routedFallback7d)}</Fact>
						<Fact label="Обычно ждут">{seconds(reliability.p50Ms7d)}</Fact>
						<Fact label="Самые долгие 5%">от {seconds(reliability.p95Ms7d)}</Fact>
						<Fact label="Вход из кэша">{percent(reliability.cacheHitRate)}</Fact>
						<Fact label="Картинок">{num(economics.imageCount)}</Fact>
						<Fact label="Бесплатных шагов сегодня">{num(bonuses.freeStepsToday)}</Fact>
					</dl>
				</Panel>
			</div>
		</div>
	);
}
