'use client';

import { useState } from 'react';
import {
	Bar,
	BarChart,
	CartesianGrid,
	ComposedChart,
	Legend,
	Line,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from 'recharts';
import type {
	DailyActivityPoint,
	DailyFinancePoint,
	DailyReliabilityPoint,
	TopModelPoint,
} from '@/lib/adminDashboard';

interface DashboardChartsProps {
	currencySymbol: string;
	finance: DailyFinancePoint[];
	activity: DailyActivityPoint[];
	reliability: DailyReliabilityPoint[];
	topModels: TopModelPoint[];
}

function formatMoneyValue(value: number, symbol: string): string {
	const formatted = new Intl.NumberFormat('ru-RU', {
		maximumFractionDigits: value >= 100 ? 0 : 2,
	}).format(value);
	return symbol === '$' ? `$${formatted}` : `${formatted} ${symbol}`;
}

function formatAxisCompact(value: number): string {
	if (Math.abs(value) >= 1_000_000) { return `${(value / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн`; }
	if (Math.abs(value) >= 1_000) { return `${(value / 1_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} тыс.`; }
	return String(value);
}

function TogglePill<T extends string>({
	value,
	options,
	onChange,
}: {
	value: T;
	options: ReadonlyArray<{ id: T; label: string }>;
	onChange: (next: T) => void;
}) {
	return (
		<div className="inline-flex rounded-lg bg-gray-100 p-0.5 text-xs">
			{options.map(option => (
				<button
					key={option.id}
					type="button"
					onClick={() => onChange(option.id)}
					className={`px-2.5 py-1 rounded-md font-medium transition ${
						value === option.id
							? 'bg-white text-gray-900 shadow-xs'
							: 'text-gray-600 hover:text-gray-900'
					}`}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

function EmptyState({ text }: { text: string }) {
	return (
		<div className="h-56 flex items-center justify-center text-sm text-gray-400">
			{text}
		</div>
	);
}

export default function DashboardCharts({
	currencySymbol,
	finance,
	activity,
	reliability,
	topModels,
}: DashboardChartsProps) {
	const [financeMode, setFinanceMode] = useState<'overview' | 'providers'>('overview');
	const [activityMode, setActivityMode] = useState<'segment' | 'client'>('segment');
	const [modelMetric, setModelMetric] = useState<'cost' | 'requests'>('cost');

	const hasFinance = finance.some(row => row.revenueRub > 0 || row.chargedRub > 0 || row.providerRub > 0);
	const hasActivity = activity.some(row => row.dauPaid > 0 || row.dauFree > 0 || row.signups > 0);
	const hasReliability = reliability.some(row => row.okDirect > 0 || row.okRouted > 0 || row.err4xx > 0 || row.err5xx > 0);
	const sortedModels = [...topModels].sort((a, b) =>
		modelMetric === 'cost'
			? b.providerRub - a.providerRub || b.requests - a.requests
			: b.requests - a.requests || b.providerRub - a.providerRub,
	);

	return (
		<div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
			{/* 1. Revenue vs API Cost */}
			<section className="bg-white rounded-xl border border-gray-200 p-5 min-w-0">
				<div className="flex flex-wrap items-center justify-between gap-2 mb-4">
					<div>
						<h3 className="text-base font-semibold text-gray-900">Деньги по дням</h3>
						<p className="text-xs text-gray-500">
							{financeMode === 'overview'
								? 'Оплаты клиентов, их расход и наша себестоимость.'
								: 'Себестоимость: OpenRouter и NEAR платим деньгами, Bedrock кредитами AWS.'}
						</p>
					</div>
					<TogglePill
						value={financeMode}
						onChange={setFinanceMode}
						options={[
							{ id: 'overview', label: 'Всё вместе' },
							{ id: 'providers', label: 'Кому платим' },
						]}
					/>
				</div>
				{!hasFinance ? (
					<EmptyState text="За этот период не было оплат и платных запросов." />
				) : (
					<div className="h-60 w-full">
						<ResponsiveContainer width="100%" height="100%">
							{financeMode === 'overview' ? (
								<ComposedChart data={finance} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
									<CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
									<XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={18} />
									<YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={formatAxisCompact} width={58} />
									<Tooltip
										formatter={(val, name) => [
											formatMoneyValue(Number(val ?? 0), currencySymbol),
											String(name),
										]}
										contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#e2e8f0' }}
									/>
									<Legend wrapperStyle={{ fontSize: 12 }} />
									<Bar dataKey="revenueRub" name="Оплаты" fill="#10b981" radius={[3, 3, 0, 0]} maxBarSize={20} />
									<Line type="monotone" dataKey="chargedRub" name="Расход клиентов" stroke="#6366f1" strokeWidth={2} dot={false} />
									<Line type="monotone" dataKey="providerRub" name="Себестоимость" stroke="#f59e0b" strokeWidth={2} dot={false} />
								</ComposedChart>
							) : (
								<BarChart data={finance} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
									<CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
									<XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={18} />
									<YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={formatAxisCompact} width={58} />
									<Tooltip
										formatter={(val, name) => [
											formatMoneyValue(Number(val ?? 0), currencySymbol),
											String(name),
										]}
										contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#e2e8f0' }}
									/>
									<Legend wrapperStyle={{ fontSize: 12 }} />
									<Bar dataKey="openRouterRub" stackId="prov" name="OpenRouter" fill="#f59e0b" maxBarSize={22} />
									<Bar dataKey="bedrockRub" stackId="prov" name="Bedrock (AWS)" fill="#3b82f6" maxBarSize={22} />
									<Bar dataKey="otherRub" stackId="prov" name="NEAR и другие" fill="#8b5cf6" radius={[3, 3, 0, 0]} maxBarSize={22} />
								</BarChart>
							)}
						</ResponsiveContainer>
					</div>
				)}
			</section>

			{/* 2. Daily Active Users & Signups */}
			<section className="bg-white rounded-xl border border-gray-200 p-5 min-w-0">
				<div className="flex flex-wrap items-center justify-between gap-2 mb-4">
					<div>
						<h3 className="text-base font-semibold text-gray-900">Люди по дням</h3>
						<p className="text-xs text-gray-500">
							{activityMode === 'segment'
								? 'Кто получал ответы: с платными запросами и только с бесплатными.'
								: 'По приложениям. Один человек может быть в нескольких.'}
						</p>
					</div>
					<TogglePill
						value={activityMode}
						onChange={setActivityMode}
						options={[
							{ id: 'segment', label: 'Платно / бесплатно' },
							{ id: 'client', label: 'Приложения' },
						]}
					/>
				</div>
				{!hasActivity ? (
					<EmptyState text="За этот период никто не пользовался." />
				) : (
					<div className="h-60 w-full">
						<ResponsiveContainer width="100%" height="100%">
							<ComposedChart data={activity} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
								<CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
								<XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={18} />
								<YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} width={36} />
								<Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#e2e8f0' }} />
								<Legend wrapperStyle={{ fontSize: 12 }} />
								{activityMode === 'segment' ? (
									<>
										<Bar dataKey="dauPaid" stackId="dau" name="Платно" fill="#4f46e5" maxBarSize={20} />
										<Bar dataKey="dauFree" stackId="dau" name="Бесплатно" fill="#cbd5e1" radius={[3, 3, 0, 0]} maxBarSize={20} />
									</>
								) : (
									<>
										<Bar dataKey="dauArni" stackId="cli" name="Arni" fill="#4f46e5" maxBarSize={20} />
										<Bar dataKey="dauArniCode" stackId="cli" name="Arni Code" fill="#0ea5e9" maxBarSize={20} />
										<Bar dataKey="dauWeb" stackId="cli" name="Веб-чат" fill="#10b981" maxBarSize={20} />
										<Bar dataKey="dauOtherClient" stackId="cli" name="Другое" fill="#cbd5e1" radius={[3, 3, 0, 0]} maxBarSize={20} />
									</>
								)}
								<Line type="monotone" dataKey="signups" name="Регистрации" stroke="#10b981" strokeWidth={2} dot={false} />
							</ComposedChart>
						</ResponsiveContainer>
					</div>
				)}
			</section>

			{/* 3. Requests & Latency */}
			<section className="bg-white rounded-xl border border-gray-200 p-5 min-w-0">
				<div className="mb-4">
					<h3 className="text-base font-semibold text-gray-900">Запросы и ожидание</h3>
					<p className="text-xs text-gray-500">Все попытки, включая сбои и ответы запасных моделей. Линия: дольше неё ждали 5% ответов.</p>
				</div>
				{!hasReliability ? (
					<EmptyState text="За этот период запросов не было." />
				) : (
					<div className="h-60 w-full">
						<ResponsiveContainer width="100%" height="100%">
							<ComposedChart data={reliability} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
								<CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
								<XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={18} />
								<YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={formatAxisCompact} width={58} />
								<YAxis
									yAxisId="right"
									orientation="right"
									tick={{ fontSize: 11, fill: '#94a3b8' }}
									tickFormatter={v => `${Math.round(Number(v) / 1000)} с`}
									width={36}
								/>
								<Tooltip
									formatter={(val, name) => {
										if (String(name) === 'Долгие ответы') {
											return [`${Number(val ?? 0).toLocaleString('ru-RU')} мс`, String(name)];
										}
										return [Number(val ?? 0).toLocaleString('ru-RU'), String(name)];
									}}
									contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#e2e8f0' }}
								/>
								<Legend wrapperStyle={{ fontSize: 12 }} />
								<Bar yAxisId="left" dataKey="okDirect" stackId="req" name="Успешно" fill="#10b981" maxBarSize={20} />
								<Bar yAxisId="left" dataKey="okRouted" stackId="req" name="Ответила замена" fill="#38bdf8" maxBarSize={20} />
								<Bar yAxisId="left" dataKey="err4xx" stackId="req" name="Отказ" fill="#f59e0b" maxBarSize={20} />
								<Bar yAxisId="left" dataKey="err5xx" stackId="req" name="Сбой" fill="#ef4444" radius={[3, 3, 0, 0]} maxBarSize={20} />
								<Line yAxisId="right" type="monotone" dataKey="p95Ms" name="Долгие ответы" stroke="#64748b" strokeWidth={1.75} dot={false} />
							</ComposedChart>
						</ResponsiveContainer>
					</div>
				)}
			</section>

			{/* 4. Top Models by Cost / Requests */}
			<section className="bg-white rounded-xl border border-gray-200 p-5 min-w-0">
				<div className="flex flex-wrap items-center justify-between gap-2 mb-4">
					<div>
						<h3 className="text-base font-semibold text-gray-900">Модели</h3>
						<p className="text-xs text-gray-500">
							{modelMetric === 'cost'
								? 'По себестоимости. Наведите, чтобы увидеть расход клиентов и долю кэша.'
								: 'По числу ответов.'}
						</p>
					</div>
					<TogglePill
						value={modelMetric}
						onChange={setModelMetric}
						options={[
							{ id: 'cost', label: 'По деньгам' },
							{ id: 'requests', label: 'По запросам' },
						]}
					/>
				</div>
				{sortedModels.length === 0 ? (
					<EmptyState text="За этот период ответов не было." />
				) : (
					<div className="h-60 w-full">
						<ResponsiveContainer width="100%" height="100%">
							<BarChart
								data={sortedModels}
								layout="vertical"
								margin={{ top: 4, right: 16, left: 4, bottom: 0 }}
							>
								<CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" horizontal={false} />
								<XAxis
									type="number"
									tick={{ fontSize: 11, fill: '#64748b' }}
									tickFormatter={formatAxisCompact}
								/>
								<YAxis
									type="category"
									dataKey="label"
									width={140}
									tick={{ fontSize: 11, fill: '#334155' }}
								/>
								<Tooltip
									content={({ active, payload }) => {
										if (!active || !payload?.length) { return null; }
										const item = payload[0].payload as TopModelPoint;
										return (
											<div className="bg-white border border-gray-200 rounded-lg shadow-sm px-3 py-2 text-xs space-y-1">
												<p className="font-mono font-semibold text-gray-900">{item.model}</p>
												<p className="text-gray-600">
													Себестоимость: <strong className="text-gray-900">{formatMoneyValue(item.providerRub, currencySymbol)}</strong>
												</p>
												<p className="text-gray-600">
													Расход клиентов: <strong className="text-gray-900">{formatMoneyValue(item.chargedRub, currencySymbol)}</strong>
												</p>
												<p className="text-gray-600">
													Запросов: <strong className="text-gray-900">{item.requests.toLocaleString('ru-RU')}</strong>
													{item.images > 0 ? ` · картинок: ${item.images}` : ''}
												</p>
												{item.cacheHitRate !== null && (
													<p className="text-gray-600">
														Из кэша: <strong className="text-emerald-700">{item.cacheHitRate.toFixed(1)}%</strong>
													</p>
												)}
											</div>
										);
									}}
								/>
								<Bar
									dataKey={modelMetric === 'cost' ? 'providerRub' : 'requests'}
									name={modelMetric === 'cost' ? 'Себестоимость' : 'Запросы'}
									fill={modelMetric === 'cost' ? '#6366f1' : '#0ea5e9'}
									radius={[0, 4, 4, 0]}
									maxBarSize={18}
								/>
							</BarChart>
						</ResponsiveContainer>
					</div>
				)}
			</section>
		</div>
	);
}
