import Link from 'next/link';
import type { ReactNode } from 'react';

/** Shared pieces of the admin pages: one date format, one card, one badge, one table style. */
const TIME_ZONE = 'Asia/Yekaterinburg';

export function when(date: Date): string {
	return new Intl.DateTimeFormat('ru-RU', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
}

export function dayOf(date: Date): string {
	return new Intl.DateTimeFormat('ru-RU', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

/** "5 мин", "3 ч", "12 дн" back from now. */
export function ago(date: Date | null, now = new Date()): string {
	if (!date) { return 'не заходил'; }
	const minutes = Math.max(0, Math.round((now.getTime() - date.getTime()) / 60_000));
	return minutes < 60 ? `${minutes} мин назад` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} ч назад` : `${Math.round(minutes / 1440)} дн назад`;
}

export function num(value: number): string {
	return value.toLocaleString('ru-RU');
}

export function rubles(kopecks: number): string {
	return `${(kopecks / 100).toLocaleString('ru-RU', { maximumFractionDigits: kopecks % 100 === 0 ? 0 : 2 })} ₽`;
}

export type Tone = 'red' | 'amber' | 'green' | 'blue' | 'gray';
const TONES: Record<Tone, string> = {
	red: 'bg-red-50 text-red-800', amber: 'bg-amber-50 text-amber-800', green: 'bg-emerald-50 text-emerald-800',
	blue: 'bg-indigo-50 text-indigo-800', gray: 'bg-gray-100 text-gray-700',
};

export function Badge({ tone = 'gray', children }: { tone?: Tone; children: ReactNode }) {
	return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${TONES[tone]}`}>{children}</span>;
}

export function PageTitle({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
	return (
		<div className="flex flex-wrap items-start justify-between gap-3">
			<div>
				<h1 className="text-2xl font-bold text-gray-900">{title}</h1>
				{note && <p className="mt-0.5 text-sm text-gray-500">{note}</p>}
			</div>
			{children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
		</div>
	);
}

export function Panel({ title, note, action, flush = false, children }: { title?: ReactNode; note?: ReactNode; action?: ReactNode; flush?: boolean; children: ReactNode }) {
	return (
		<section className="min-w-0 rounded-xl border border-gray-200 bg-white">
			{title && (
				<div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
					<div>
						<h2 className="text-base font-semibold text-gray-900">{title}</h2>
						{note && <p className="text-xs text-gray-500">{note}</p>}
					</div>
					{action}
				</div>
			)}
			<div className={flush ? 'overflow-x-auto' : title ? 'px-5 pb-5' : 'p-5'}>{children}</div>
		</section>
	);
}

/** Filter links that keep the page on the server: the choice lives in the URL. */
export function Chips({ items }: { items: ReadonlyArray<{ label: string; href: string; active: boolean; count?: number }> }) {
	return (
		<div className="flex flex-wrap gap-1.5">
			{items.map(item => (
				<Link key={item.label} href={item.href} aria-current={item.active ? 'true' : undefined}
					className={`rounded-full border px-3 py-1.5 text-sm transition ${item.active ? 'border-slate-900 bg-slate-900 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400'}`}>
					{item.label}{item.count !== undefined && <span className={item.active ? 'text-slate-300' : 'text-gray-400'}> {num(item.count)}</span>}
				</Link>
			))}
		</div>
	);
}

export function Problem({ children }: { children: ReactNode }) {
	return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{children}</div>;
}

export function UserLink({ id, email }: { id: string; email: string }) {
	return <Link href={`/admin/users/${id}`} className="font-medium text-indigo-700 hover:underline break-all">{email}</Link>;
}

export function Table({ head, children, empty }: { head: ReadonlyArray<string | { label: string; right?: boolean }>; children: ReactNode; empty?: string | null }) {
	return (
		<table className="min-w-full text-sm">
			<thead className="border-y border-gray-100 bg-gray-50 text-left text-xs text-gray-500">
				<tr>{head.map((item, index) => {
					const { label, right } = typeof item === 'string' ? { label: item, right: false } : item;
					return <th key={index} scope="col" className={`px-4 py-2.5 font-medium whitespace-nowrap ${right ? 'text-right' : ''}`}>{label}</th>;
				})}</tr>
			</thead>
			<tbody className="divide-y divide-gray-100">
				{empty ? <tr><td colSpan={head.length} className="px-4 py-8 text-center text-gray-500">{empty}</td></tr> : children}
			</tbody>
		</table>
	);
}

/** Refusals the user cannot fix alone, in words an admin can act on. */
export const REFUSALS: Record<string, { text: string; tone: Tone }> = {
	access_expired: { text: 'Срок доступа истёк', tone: 'red' },
	insufficient_budget: { text: 'Кончились деньги', tone: 'red' },
	weekly_limit: { text: 'Лимит на неделю', tone: 'amber' },
	five_hour_limit: { text: 'Лимит на 5 часов', tone: 'amber' },
	amazon_bonus_empty: { text: 'Кончился бонус Amazon', tone: 'amber' },
	model_not_in_plan: { text: 'Модель не в тарифе', tone: 'amber' },
	free_daily_limit: { text: 'Кончились бесплатные шаги', tone: 'gray' },
	vision_unavailable: { text: 'Модель не видит картинки', tone: 'gray' },
	account_blocked: { text: 'Аккаунт заблокирован', tone: 'red' },
};

export const PAYMENT_STATUS: Record<string, { text: string; tone: Tone }> = {
	PAID: { text: 'Оплачен', tone: 'green' }, PENDING: { text: 'В обработке', tone: 'gray' }, CANCELED: { text: 'Отказ', tone: 'gray' },
	FAILED: { text: 'Ошибка', tone: 'gray' }, REFUNDED: { text: 'Возврат', tone: 'amber' }, UNKNOWN: { text: 'Неизвестный', tone: 'gray' },
	// Paid, but no plan was opened: check the amount and open or refund by hand.
	AMOUNT_MISMATCH: { text: 'Разобрать: сумма не равна цене тарифа', tone: 'red' }, PLAN_HIDDEN: { text: 'Разобрать: тарифы не включены', tone: 'red' },
	PLAN_NOT_FOR_SALE: { text: 'Разобрать: тариф не продаётся', tone: 'red' },
};

export const CLIENT_NAMES: Record<string, string> = { web: 'Веб-чат', arni: 'Arni', 'arni-code': 'Arni Code', unknown: 'Не указан' };
