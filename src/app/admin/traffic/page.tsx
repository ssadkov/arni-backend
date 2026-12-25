import Link from 'next/link';
import { Suspense } from 'react';
import type { Prisma } from '@prisma/client';
import { billingRates, formatBillingRub } from '@/lib/billingCurrency';
import { isFreeRouterId } from '@/lib/llm/freeModels.js';
import {
	fetchModelEndpointStatus, fetchOpenRouterKeyStatus, modelTrafficLight, probeModel, WATCHED_FREE_MODELS,
	type ModelEndpointStatus, type TrafficLight,
} from '@/lib/openRouterStatus';
import prisma from '@/lib/prisma';
import { Badge, Chips, CLIENT_NAMES, num, PageTitle, Panel, Problem, REFUSALS, Table, UserLink, when, type Tone } from '../ui';

export const dynamic = 'force-dynamic';

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT = 60;
const MODEL_ID = /^[\w.:-]{1,80}\/[\w.:-]{1,160}$/;
const DOTS: Record<TrafficLight, string> = { green: 'bg-emerald-500', yellow: 'bg-amber-400', red: 'bg-red-500', unknown: 'bg-gray-300' };
const VIEWS: Record<string, { label: string; where: Prisma.ModelRequestWhereInput }> = {
	all: { label: 'Все', where: {} },
	errors: { label: 'Сбои', where: { statusCode: { gte: 500 } } },
	refusals: { label: 'Отказы', where: { statusCode: { gte: 400, lt: 500 } } },
};

type Search = Record<'probe' | 'show' | 'user', string | string[] | undefined>;
const one = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;

function shortName(model: string): string {
	return (model.split('/').pop() ?? model).replace(/:free$/, '');
}

function uptime(value: number | null | undefined): string {
	return value === null || value === undefined ? '—' : `${value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`;
}

function availability(status: ModelEndpointStatus): { label: string; tone: Tone } {
	if (!status.ok || (status.endpointCount > 0 && status.bestStatus === null)) { return { label: 'Нет данных', tone: 'gray' }; }
	if (status.endpointCount === 0) { return { label: 'Нет провайдеров', tone: 'red' }; }
	const code = status.bestStatus ?? 0;
	return code === 0 ? { label: 'Работает', tone: 'green' } : code < 0 ? { label: `Лежит (${code})`, tone: 'red' } : { label: `Сбоит (${code})`, tone: 'amber' };
}

/** Everything that waits for OpenRouter, streamed after the page so its delays do not hold back our own data. */
async function LiveStatus({ watched, requestedProbe }: { watched: string[]; requestedProbe?: string }) {
	// A probe costs one request from the shared free pool, so only listed free models can be probed.
	const canProbe = requestedProbe !== undefined && MODEL_ID.test(requestedProbe) && isFreeRouterId(requestedProbe) && watched.includes(requestedProbe);
	const [key, live, probe] = await Promise.all([
		fetchOpenRouterKeyStatus(), Promise.all(watched.map(model => fetchModelEndpointStatus(model))), canProbe ? probeModel(requestedProbe) : null,
	]);
	const preferred = WATCHED_FREE_MODELS.map((model, index) => {
		const status = live.find(item => item.model === model);
		return { model, index, status, light: status ? modelTrafficLight(status) : 'unknown' as const };
	});
	const current = preferred.find(item => item.light === 'green' || item.light === 'yellow') ?? preferred[0];
	return (
		<>
			{probe && <div role="status" className={`rounded-lg border px-4 py-3 text-sm ${probe.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
				<p className="font-medium">Проверка {requestedProbe}: ответ {probe.status || 'не получен'}</p>
				<p>{probe.error || probe.reply || 'Модель приняла запрос.'}</p>
			</div>}
			<Panel title={current.index > 0 ? `Бесплатные запросы идут на ${shortName(current.model)}` : `Бесплатная модель: ${shortName(current.model)}`}
				note="Запрос уходит на первую модель, которая не красная">
				<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
					{preferred.map(item => (
						<div key={item.model} className="flex items-center gap-3 rounded-lg border border-gray-100 px-3 py-2.5">
							<span className={`h-3 w-3 shrink-0 rounded-full ${DOTS[item.light]}`} />
							<div className="min-w-0">
								<p className="truncate text-sm font-medium">{shortName(item.model)}</p>
								<p className="text-xs text-gray-500">{item.index === 0 ? 'основная' : `запасная ${item.index}`}, за 5 минут {uptime(item.status?.uptimeLast5m)}</p>
							</div>
						</div>
					))}
				</div>
				<p className="mt-3 text-sm text-gray-600">
					{key.ok ? <>Бесплатных запросов на сегодня: <b>{key.freeDailyRemaining === null ? 'нет данных' : num(key.freeDailyRemaining)}</b>{key.freeDailyLimit !== null && ` из ${num(key.freeDailyLimit)}, обновится в 05:00`}.
						{' '}На счёте OpenRouter: <b>{key.limitRemaining === null ? 'нет данных' : `$${key.limitRemaining.toFixed(2)}`}</b>{key.usage !== null && `, потрачено $${key.usage.toFixed(2)}`}.</>
						: <span className="text-red-700">Ключ OpenRouter не отвечает{key.error ? `: ${key.error}` : ''}.</span>}
				</p>
			</Panel>
			<Panel title="Доступность моделей" note="Лучший провайдер на OpenRouter. Проверка отправляет один короткий бесплатный запрос." flush>
				<Table head={['Модель', 'Состояние', 'Провайдер', { label: '5 минут', right: true }, { label: '30 минут', right: true }, { label: 'Сутки', right: true }, '']}>
					{live.map(status => {
						const state = availability(status);
						return (
							<tr key={status.model}>
								<td className="px-4 py-2.5 font-mono text-xs">{status.model}</td>
								<td className="px-4 py-2.5"><Badge tone={state.tone}>{state.label}</Badge>{status.error && <p className="mt-1 max-w-xs text-xs text-red-700">{status.error}</p>}</td>
								<td className="px-4 py-2.5 text-gray-600">{status.bestProvider || '—'}</td>
								<td className="px-4 py-2.5 text-right tabular-nums">{uptime(status.uptimeLast5m)}</td>
								<td className="px-4 py-2.5 text-right tabular-nums">{uptime(status.uptimeLast30m)}</td>
								<td className="px-4 py-2.5 text-right tabular-nums">{uptime(status.uptimeLast1d)}</td>
								<td className="px-4 py-2.5 text-right">{isFreeRouterId(status.model) && <form><input type="hidden" name="probe" value={status.model} /><button className="text-indigo-700 hover:underline">Проверить</button></form>}</td>
							</tr>
						);
					})}
				</Table>
			</Panel>
		</>
	);
}

async function loadTraffic(view: string, userId: string | undefined) {
	const since24h = new Date(Date.now() - DAY_MS);
	const since7d = new Date(Date.now() - 7 * DAY_MS);
	const failed = () => null;
	const [attempts, completions, recent, clients, clientSpend, rates] = await Promise.all([
		prisma.modelRequest.groupBy({ by: ['model', 'statusCode'], where: { createdAt: { gte: since24h } }, _count: { _all: true } }).catch(failed),
		prisma.usageLog.groupBy({ by: ['model'], where: { createdAt: { gte: since7d } }, _count: { _all: true } }).catch(failed),
		prisma.modelRequest.findMany({ where: { ...VIEWS[view].where, ...(userId && { userId }) }, orderBy: { createdAt: 'desc' }, take: RECENT, include: { user: { select: { email: true } } } }).catch(failed),
		prisma.modelRequest.groupBy({ by: ['client'], where: { createdAt: { gte: since7d } }, _count: { _all: true } }).catch(failed),
		prisma.usageLog.groupBy({ by: ['client'], where: { createdAt: { gte: since7d } }, _count: { _all: true }, _sum: { costMicros: true } }).catch(failed),
		billingRates(),
	]);
	return {
		attempts: attempts ?? [], completions: completions ?? [], recent: recent ?? [], clients: clients ?? [], clientSpend: clientSpend ?? [], rates,
		dbError: [attempts, completions, recent, clients, clientSpend].includes(null),
	};
}

export default async function TrafficPage({ searchParams }: { searchParams: Promise<Search> }) {
	const params = await searchParams;
	const view = Object.hasOwn(VIEWS, one(params.show) ?? '') ? one(params.show)! : 'all';
	const userId = one(params.user)?.slice(0, 200);
	const { attempts, completions, recent, clients, clientSpend, rates, dbError } = await loadTraffic(view, userId);

	const stats = new Map<string, { model: string; ok: number; failed: number; refused: number; answers: number }>();
	const ensure = (model: string) => {
		const item = stats.get(model) ?? { model, ok: 0, failed: 0, refused: 0, answers: 0 };
		stats.set(model, item);
		return item;
	};
	for (const row of attempts) {
		ensure(row.model)[row.statusCode >= 500 ? 'failed' : row.statusCode >= 400 ? 'refused' : 'ok'] += row._count._all;
	}
	for (const row of completions) { ensure(row.model).answers = row._count._all; }
	const models = [...stats.values()].sort((a, b) => (b.ok + b.failed + b.refused + b.answers) - (a.ok + a.failed + a.refused + a.answers));
	const watched = [...new Set<string>([...WATCHED_FREE_MODELS, ...models.map(row => row.model)])].filter(model => model.includes('/')).slice(0, 12);
	const clientRows = [...new Set([...clients.map(row => row.client), ...clientSpend.map(row => row.client)])].map(name => {
		const spend = clientSpend.find(row => row.client === name);
		return { name, requests: clients.find(row => row.client === name)?._count._all ?? 0, answers: spend?._count._all ?? 0, micros: spend?._sum.costMicros ?? 0 };
	}).sort((a, b) => b.requests - a.requests);
	const link = (show: string, user = userId) => {
		const query = new URLSearchParams({ ...(show !== 'all' && { show }), ...(user && { user }) });
		return `/admin/traffic${query.size ? `?${query}` : ''}`;
	};

	return (
		<div className="space-y-4">
			<PageTitle title="Запросы и ошибки" note="Тексты запросов не хранятся. Время UTC+5." />
			{dbError && <Problem>Часть истории запросов не загрузилась, цифры могут быть неполными.</Problem>}

			<Panel title={userId ? <>Запросы: {recent[0]?.user.email ?? 'один пользователь'}</> : 'Последние запросы'}
				note={userId ? <Link href={link(view, '')} className="text-indigo-700 hover:underline">Показать всех</Link> : 'Сбой: не ответил сервер. Отказ: не пустил лимит, срок или тариф.'}
				action={<Chips items={Object.entries(VIEWS).map(([key, item]) => ({ label: item.label, href: link(key), active: key === view }))} />} flush>
				<div className="max-h-[32rem] overflow-y-auto">
					<Table head={['Когда', 'Пользователь', 'Приложение', 'Модель', 'Итог', { label: 'Ждали', right: true }]} empty={recent.length === 0 ? 'Таких запросов нет.' : null}>
						{recent.map(row => {
							const refusal = row.error ? REFUSALS[row.error] : undefined;
							const ok = row.statusCode < 400;
							return (
								<tr key={row.id} className="align-top">
									<td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{when(row.createdAt)}</td>
									<td className="px-4 py-2.5"><UserLink id={row.userId} email={row.user.email} /></td>
									<td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{CLIENT_NAMES[row.client ?? 'unknown'] ?? row.client}</td>
									<td className="px-4 py-2.5" title={row.model}>{shortName(row.model)}{row.routedFrom && <span className="block text-xs text-gray-500">вместо {shortName(row.routedFrom)}</span>}</td>
									<td className="px-4 py-2.5"><Badge tone={ok ? 'green' : refusal?.tone ?? (row.statusCode >= 500 ? 'red' : 'amber')}>{ok ? 'Ответила' : refusal?.text ?? `Ошибка ${row.statusCode}`}</Badge>
										{row.error && !refusal && <span className="mt-1 block max-w-md text-xs break-words text-gray-500">{row.error}</span>}</td>
									<td className="px-4 py-2.5 text-right whitespace-nowrap text-gray-600 tabular-nums">{(row.durationMs / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с</td>
								</tr>
							);
						})}
					</Table>
				</div>
			</Panel>

			<div className="grid items-start gap-4 xl:grid-cols-[3fr_2fr]">
				<Panel title="По моделям" note="Попытки за сутки, ответы за 7 дней" flush>
					<Table head={['Модель', { label: 'Успешно', right: true }, { label: 'Сбои', right: true }, { label: 'Отказы', right: true }, { label: 'Ответов за 7 дней', right: true }]} empty={models.length === 0 ? 'За неделю запросов не было.' : null}>
						{models.map(row => (
							<tr key={row.model}>
								<td className="px-4 py-2.5 font-mono text-xs break-all">{row.model}</td>
								<td className="px-4 py-2.5 text-right tabular-nums">{num(row.ok)}</td>
								<td className={`px-4 py-2.5 text-right tabular-nums ${row.failed ? 'font-semibold text-red-700' : 'text-gray-400'}`}>{num(row.failed)}</td>
								<td className={`px-4 py-2.5 text-right tabular-nums ${row.refused ? 'text-amber-700' : 'text-gray-400'}`}>{num(row.refused)}</td>
								<td className="px-4 py-2.5 text-right tabular-nums">{num(row.answers)}</td>
							</tr>
						))}
					</Table>
				</Panel>
				<Panel title="По приложениям" note="За 7 дней" flush>
					<Table head={['Приложение', { label: 'Запросов', right: true }, { label: 'Ответов', right: true }, { label: 'Списано', right: true }]} empty={clientRows.length === 0 ? 'За неделю запросов не было.' : null}>
						{clientRows.map(row => (
							<tr key={row.name ?? 'earlier'}>
								<td className="px-4 py-2.5">{row.name === null ? 'Старые версии' : CLIENT_NAMES[row.name] ?? row.name}</td>
								<td className="px-4 py-2.5 text-right tabular-nums">{num(row.requests)}</td>
								<td className="px-4 py-2.5 text-right tabular-nums">{num(row.answers)}</td>
								<td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">{formatBillingRub(row.micros, rates.RUB, 0)}</td>
							</tr>
						))}
					</Table>
				</Panel>
			</div>

			<Suspense fallback={<Panel title="Бесплатная модель"><p className="text-sm text-gray-500">Спрашиваем OpenRouter…</p></Panel>}>
				<LiveStatus watched={watched} requestedProbe={one(params.probe)} />
			</Suspense>
		</div>
	);
}
