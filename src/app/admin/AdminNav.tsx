'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const ITEMS = [
	['/admin', 'Дашборд'],
	['/admin/users', 'Пользователи'],
	['/admin/payments', 'Платежи'],
	['/admin/traffic', 'Запросы и ошибки'],
	['/admin/models', 'Модели Bedrock'],
	['/admin/waitlist', 'Лист ожидания'],
	['/admin/settings', 'Наценка'],
] as const;

/** A column on wide screens, a scrolling row of links on a phone. */
export default function AdminNav({ paymentsToReview }: { paymentsToReview: number }) {
	const path = usePathname();
	return (
		<nav aria-label="Разделы админки" className="flex gap-1 overflow-x-auto px-3 pb-2 lg:flex-col lg:py-4">
			{ITEMS.map(([href, label]) => {
				const active = href === '/admin' ? path === href : path.startsWith(href);
				return (
					<Link key={href} href={href} aria-current={active ? 'page' : undefined}
						className={`flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm whitespace-nowrap transition ${active ? 'bg-slate-700 font-medium text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'}`}>
						{label}
						{href === '/admin/payments' && paymentsToReview > 0 && <span className="rounded-full bg-red-500 px-1.5 text-xs font-semibold text-white" title="Нужно разобрать">{paymentsToReview}</span>}
					</Link>
				);
			})}
		</nav>
	);
}
