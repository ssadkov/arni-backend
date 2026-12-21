import Link from 'next/link';
import { Suspense } from 'react';
import { formatBillingRub } from '@/lib/billingCurrency';
import {
	DASHBOARD_RANGE_OPTIONS,
	loadAdminDashboard,
	parseDashboardDays,
} from '@/lib/adminDashboard';
import type { PlanId } from '@/lib/tariffs';
import DashboardCharts from './DashboardCharts';
import OpenRouterStatusStrip, { OpenRouterStatusFallback } from './OpenRouterStatusStrip';

export const dynamic = 'force-dynamic';

const PLAN_LABELS: Record<PlanId, string> = {
	entry: 'Entry',
	main: 'Pro',
	programmer: 'Programmer',
};

function formatRubKopecks(kopecks: number): string {
	return new Intl.NumberFormat('en-US', {
		maximumFractionDigits: kopecks % 100 === 0 ? 0 : 2,
	}).format(kopecks / 100) + ' ₽';
}

function formatCompactTokens(tokens: number): string {
	if (tokens >= 1_000_000_000) { return `${(tokens / 1_000_000_000).toFixed(2)}B`; }
	if (tokens >= 1_000_000) { return `${(tokens / 1_000_000).toFixed(1)}M`; }
	if (tokens >= 1_000) { return `${(tokens / 1_000).toFixed(1)}k`; }
	return String(Math.round(tokens));
}

function formatLatency(ms: number | null): string {
	if (ms === null) { return 'n/a'; }
	return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function DeltaBadge({ value, invertColor = false }: { value: number | null; invertColor?: boolean }) {
	if (value === null) { return null; }
	const positive = value > 0;
	const neutral = value === 0;
	const tone = neutral
		? 'bg-gray-100 text-gray-600'
		: (positive !== invertColor)
			? 'bg-emerald-50 text-emerald-700'
			: 'bg-amber-50 text-amber-700';
	return (
		<span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${tone}`}>
			{positive ? `+${value}%` : `${value}%`}
		</span>
	);
}

export default async function AdminDashboard({
	searchParams,
}: {
	searchParams: Promise<{ days?: string | string[] }>;
}) {
	const params = await searchParams;
	const days = parseDashboardDays(params.days);
	const data = await loadAdminDashboard(days);
	const money = (micros: number, digits = 2) => formatBillingRub(micros, data.rubPerUsd, digits);
	const currencySymbol = data.rubPerUsd ? '₽' : '$';

	const alertItems: Array<{ label: string; href?: string; severity: 'red' | 'amber' }> = [];
	if (data.alerts.paymentsNeedingReview > 0) {
		alertItems.push({
			label: `${data.alerts.paymentsNeedingReview} paid invoice${data.alerts.paymentsNeedingReview > 1 ? 's' : ''} need manual review`,
			href: '/admin/payments',
			severity: 'red',
		});
	}
	if (data.alerts.staleReservations > 0) {
		alertItems.push({
			label: `${data.alerts.staleReservations} stale pending reservation${data.alerts.staleReservations > 1 ? 's' : ''} (>10m)`,
			href: '/admin/users',
			severity: 'amber',
		});
	}
	if (data.alerts.errorRate24h !== null && data.alerts.errorRate24h >= 5 && data.alerts.requests24h >= 10) {
		alertItems.push({
			label: `High 5xx rate in last 24h: ${data.alerts.errorRate24h.toFixed(1)}% (${data.alerts.requests24h} req)`,
			href: '/admin/traffic',
			severity: 'red',
		});
	}
	if (data.alerts.unpricedPaid7d > 0) {
		alertItems.push({
			label: `${data.alerts.unpricedPaid7d} unpriced paid log${data.alerts.unpricedPaid7d > 1 ? 's' : ''} in 7d`,
			href: '/admin/traffic',
			severity: 'amber',
		});
	}
	if (data.alerts.telegramErrors24h > 0) {
		alertItems.push({
			label: `${data.alerts.telegramErrors24h} Telegram delivery error${data.alerts.telegramErrors24h > 1 ? 's' : ''} in 24h`,
			severity: 'amber',
		});
	}

	const cacheTone = data.reliability.cacheHitRate === null
		? 'text-gray-700'
		: data.reliability.cacheHitRate >= 80
			? 'text-emerald-700'
			: data.reliability.cacheHitRate >= 50
				? 'text-amber-700'
				: 'text-red-700';

	const maxUtilBucket = Math.max(1, ...data.plans.utilization.buckets.map(b => b.count));

	return (
		<div className="space-y-5">
			{/* Header & range selector */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h2 className="text-2xl font-bold text-gray-900">Dashboard</h2>
					<p className="text-xs text-gray-500 mt-0.5">
						Last {days} days (UTC+5) · deltas vs previous {days} days
						{data.rubPerUsd ? ` · FX ${data.rubPerUsd.toFixed(2)} ₽/$` : ''}
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-3">
					<div className="inline-flex rounded-lg bg-white border border-gray-200 p-0.5 text-xs">
						{DASHBOARD_RANGE_OPTIONS.map(option => (
							<Link
								key={option}
								href={option === 30 ? '/admin' : `/admin?days=${option}`}
								className={`px-3 py-1.5 rounded-md font-medium transition ${
									days === option
										? 'bg-slate-900 text-white'
										: 'text-gray-600 hover:text-gray-900'
								}`}
							>
								{option}d
							</Link>
						))}
					</div>
					<a
						href="/api/admin/usage/export"
						className="text-xs font-medium px-3 py-2 rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 transition"
					>
						Export 30d CSV
					</a>
				</div>
			</div>

			{data.dbError && (
				<div className="bg-red-50 border-l-4 border-red-500 p-4 text-sm text-red-700 rounded-r-lg">
					<p className="font-semibold">Database connection error</p>
					<p className="mt-0.5">Some dashboard queries failed. Verify Postgres connectivity and schema migrations.</p>
				</div>
			)}

			{/* Operational Alerts */}
			{alertItems.length > 0 && (
				<div className="flex flex-wrap gap-2">
					{alertItems.map(alert => {
						const cls = alert.severity === 'red'
							? 'bg-red-50 border-red-200 text-red-800 hover:bg-red-100'
							: 'bg-amber-50 border-amber-200 text-amber-900 hover:bg-amber-100';
						const inner = (
							<span className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium transition ${cls}`}>
								<span className={`h-2 w-2 rounded-full ${alert.severity === 'red' ? 'bg-red-500' : 'bg-amber-500'}`} />
								{alert.label}
								{alert.href ? <span aria-hidden="true">→</span> : null}
							</span>
						);
						return alert.href ? <Link key={alert.label} href={alert.href}>{inner}</Link> : <div key={alert.label}>{inner}</div>;
					})}
				</div>
			)}

			{/* Live OpenRouter Key & Free Model Strip (streamed via Suspense) */}
			<Suspense fallback={<OpenRouterStatusFallback />}>
				<OpenRouterStatusStrip />
			</Suspense>

			{/* 4 Primary KPI Cards */}
			<div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
				{/* Net Revenue */}
				<div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
					<div className="flex items-center justify-between gap-2">
						<h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Net Revenue ({days}d)</h3>
						<DeltaBadge value={data.revenue.deltaPercent} />
					</div>
					<p className="mt-2 text-2xl font-bold text-emerald-600">
						{formatRubKopecks(data.revenue.netKopecks)}
					</p>
					<p className="text-xs text-gray-500 mt-1.5">
						Plans {formatRubKopecks(data.revenue.planKopecks)} · Top-ups {formatRubKopecks(data.revenue.topupKopecks)}
					</p>
					<p className="text-xs text-gray-400 mt-0.5">
						{data.revenue.paidCount} paid
						{data.revenue.refundCount > 0
							? ` · ${data.revenue.refundCount} refunded (${formatRubKopecks(data.revenue.refundedKopecks)})`
							: ' · no refunds'}
					</p>
				</div>

				{/* API Economics */}
				<div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
					<div className="flex items-center justify-between gap-2">
						<h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Provider Cost ({days}d)</h3>
						<DeltaBadge value={data.economics.providerDeltaPercent} invertColor />
					</div>
					<p className="mt-2 text-2xl font-bold text-gray-900">
						{money(data.economics.providerMicros, 0)}
					</p>
					<p className="text-xs text-gray-500 mt-1.5">
						OpenRouter {money(data.economics.openRouterProviderMicros, 0)} · Bedrock {money(data.economics.bedrockProviderMicros, 0)}
					</p>
					<p className="text-xs text-gray-400 mt-0.5">
						Charged {money(data.economics.chargedMicros, 0)}
						{data.economics.effectiveMarkup !== null ? ` · ${data.economics.effectiveMarkup.toFixed(2)}× markup` : ''}
						{data.economics.bonusMicros > 0 ? ` · bonus ${money(data.economics.bonusMicros, 0)}` : ''}
					</p>
				</div>

				{/* Active Users & Growth */}
				<div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
					<div className="flex items-center justify-between gap-2">
						<h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Active Users ({days}d)</h3>
						<DeltaBadge value={data.users.newDeltaPercent} />
					</div>
					<p className="mt-2 text-2xl font-bold text-indigo-600">
						{data.users.activeInRange.toLocaleString('en-US')}
					</p>
					<p className="text-xs text-gray-500 mt-1.5">
						DAU {data.users.dau} · WAU {data.users.wau} · MAU {data.users.mau}
					</p>
					<p className="text-xs text-gray-400 mt-0.5">
						+{data.users.newInRange} new · Total {data.users.total.toLocaleString('en-US')} · Waitlist {data.users.waitlistTotal}
					</p>
				</div>

				{/* Paid Plans & Balances */}
				<div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
					<div className="flex items-center justify-between gap-2">
						<h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Active Paid Plans</h3>
						{data.plans.expiringIn7d > 0 && (
							<span className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700">
								{data.plans.expiringIn7d} exp 7d
							</span>
						)}
					</div>
					<p className="mt-2 text-2xl font-bold text-gray-900">
						{data.plans.activeTotal.toLocaleString('en-US')}
					</p>
					<p className="text-xs text-gray-500 mt-1.5">
						{data.plans.byPlan.map(plan => `${PLAN_LABELS[plan.id]}: ${plan.count}`).join(' · ')}
					</p>
					<p className="text-xs text-gray-400 mt-0.5">
						Top-up liability {money(data.plans.totalTopupBalanceMicros, 0)} ({data.plans.topupHolders} accts) · Sliders {money(data.plans.activePeriodBalanceMicros, 0)}
					</p>
				</div>
			</div>

			{/* 3 Compact Operational & Tariff Blocks */}
			<div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
				{/* Reliability & Cache */}
				<section className="bg-white p-5 rounded-xl shadow-sm border border-gray-100 space-y-3">
					<div className="flex items-center justify-between">
						<h3 className="text-sm font-semibold text-gray-900">Reliability & Cache</h3>
						<Link href="/admin/traffic" className="text-xs text-indigo-600 hover:text-indigo-800">Details →</Link>
					</div>
					<div className="grid grid-cols-2 gap-3 text-xs">
						<div className="rounded-lg bg-gray-50 px-3 py-2">
							<p className="text-gray-500">Success rate (7d)</p>
							<p className="text-lg font-bold text-gray-900 mt-0.5">
								{data.reliability.successRate7d === null ? 'n/a' : `${data.reliability.successRate7d.toFixed(1)}%`}
							</p>
							<p className="text-gray-400">
								{data.reliability.requests7d.toLocaleString('en-US')} req · {data.reliability.err5xx7d} 5xx
							</p>
						</div>
						<div className="rounded-lg bg-gray-50 px-3 py-2">
							<p className="text-gray-500">Prompt cache ({days}d)</p>
							<p className={`text-lg font-bold mt-0.5 ${cacheTone}`}>
								{data.reliability.cacheHitRate === null ? 'n/a' : `${data.reliability.cacheHitRate.toFixed(1)}%`}
							</p>
							<p className="text-gray-400">
								{formatCompactTokens(data.reliability.promptTokens + data.reliability.completionTokens)} tokens
							</p>
						</div>
					</div>
					<div className="flex flex-wrap items-center justify-between text-xs text-gray-500 pt-1 border-t border-gray-100 gap-2">
						<span>Latency 7d: p50 {formatLatency(data.reliability.p50Ms7d)} · p95 {formatLatency(data.reliability.p95Ms7d)}</span>
						<span>Fallback: {data.reliability.routedFallback7d} · Images: {data.economics.imageCount}</span>
					</div>
				</section>

				{/* Plan Period Utilization */}
				<section className="bg-white p-5 rounded-xl shadow-sm border border-gray-100 space-y-3">
					<div className="flex items-center justify-between">
						<h3 className="text-sm font-semibold text-gray-900">Plan Period Utilization</h3>
						<span className="text-xs text-gray-500">
							{data.plans.utilization.activeSliders} active slider{data.plans.utilization.activeSliders === 1 ? '' : 's'}
						</span>
					</div>
					{data.plans.utilization.activeSliders === 0 ? (
						<p className="text-xs text-gray-400 py-4">No active 30-day tariff sliders yet.</p>
					) : (
						<>
							<div className="space-y-1.5">
								{data.plans.utilization.buckets.map((bucket, idx) => (
									<div key={bucket.label} className="flex items-center gap-2 text-xs">
										<span className="w-14 text-gray-500 font-mono shrink-0">{bucket.label}</span>
										<div className="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden">
											<div
												className={`h-full rounded-full ${idx === 3 ? 'bg-amber-500' : 'bg-indigo-500'}`}
												style={{ width: `${Math.round((bucket.count / maxUtilBucket) * 100)}%` }}
											/>
										</div>
										<span className="w-6 text-right font-mono text-gray-700">{bucket.count}</span>
									</div>
								))}
							</div>
							<div className="flex items-center justify-between text-xs text-gray-500 pt-1 border-t border-gray-100">
								<span>Avg used: <strong className="text-gray-800">{data.plans.utilization.averageUsedPercent}%</strong></span>
								<span>
									Near cap (80%+):{' '}
									<strong className={data.plans.utilization.nearLimitCount > 0 ? 'text-amber-700' : 'text-gray-800'}>
										{data.plans.utilization.nearLimitCount}
									</strong>
								</span>
							</div>
						</>
					)}
				</section>

				{/* Amazon Bonus & Free Steps */}
				<section className="bg-white p-5 rounded-xl shadow-sm border border-gray-100 space-y-3">
					<div className="flex items-center justify-between">
						<h3 className="text-sm font-semibold text-gray-900">Amazon Bonus & Free Pool</h3>
						<Link href="/admin/users" className="text-xs text-indigo-600 hover:text-indigo-800">Users →</Link>
					</div>
					<div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
						<div>
							<span className="text-gray-500">Granted:</span>{' '}
							<strong className="text-gray-900">{money(data.bonuses.amazon.grantedMicros, 0)}</strong>
						</div>
						<div>
							<span className="text-gray-500">Spent:</span>{' '}
							<strong className="text-gray-900">{money(data.bonuses.amazon.spentMicros, 0)}</strong>
						</div>
						<div>
							<span className="text-gray-500">Active left:</span>{' '}
							<strong className="text-emerald-700">{money(data.bonuses.amazon.activeRemainingMicros, 0)}</strong>
						</div>
						<div>
							<span className="text-gray-500">Burned:</span>{' '}
							<strong className="text-gray-700">{money(data.bonuses.amazon.burnedMicros, 0)}</strong>
						</div>
					</div>
					<p className="text-xs text-gray-500">
						AWS credit cost: <strong className="text-gray-800">{money(data.bonuses.amazon.awsProviderMicros, 2)}</strong>
						{' · '}
						{data.bonuses.amazon.spendingAccounts} / {data.bonuses.amazon.accounts} accounts used
					</p>
					{data.bonuses.deepSeek && (
						<p className="text-xs text-gray-400">
							DeepSeek bonus: spent {money(data.bonuses.deepSeek.spentMicros, 0)} / {money(data.bonuses.deepSeek.grantedMicros, 0)} ({data.bonuses.deepSeek.spendingAccounts}/{data.bonuses.deepSeek.accounts})
						</p>
					)}
					<div className="flex items-center justify-between text-xs text-gray-500 pt-1 border-t border-gray-100">
						<span>
							Free steps today: <strong className="text-gray-900">{data.bonuses.freeStepsToday.toLocaleString('en-US')}</strong>
							{' '}(cap {data.bonuses.freeDailyLimit}/user)
						</span>
						<span className="text-gray-400">Total {data.bonuses.freeStepsTotal.toLocaleString('en-US')}</span>
					</div>
				</section>
			</div>

			{/* 4 Interactive Charts (2x2 grid) */}
			<DashboardCharts
				days={days}
				currencySymbol={currencySymbol}
				finance={data.series.finance}
				activity={data.series.activity}
				reliability={data.series.reliability}
				topModels={data.series.topModels}
			/>
		</div>
	);
}
