import type { Metadata } from 'next';
import { ReactNode } from 'react';
import { countPaymentsToReview } from '@/lib/adminOverview';
import AdminNav from './AdminNav';

export const metadata: Metadata = { title: 'Админка' };

export default async function AdminLayout({ children }: { children: ReactNode }) {
	return (
		<div className="flex h-dvh flex-col bg-gray-50 font-sans text-gray-900 lg:flex-row">
			<aside className="shrink-0 bg-slate-900 lg:w-56 lg:overflow-y-auto">
				<div className="flex items-center gap-3 px-4 py-3 lg:block lg:space-y-3 lg:border-b lg:border-slate-800 lg:py-4">
					<div className="text-lg font-bold whitespace-nowrap text-white">Arni Admin</div>
					<form action="/admin/users" role="search" className="min-w-0 flex-1">
						<input name="q" type="search" aria-label="Найти пользователя" placeholder="Почта или ID"
							className="w-full rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white placeholder:text-slate-400 focus:border-slate-400 focus:outline-none" />
					</form>
				</div>
				<AdminNav paymentsToReview={await countPaymentsToReview()} />
			</aside>
			<main className="min-w-0 flex-1 overflow-y-auto">
				<div className="mx-auto max-w-[90rem] p-4 lg:p-6">{children}</div>
			</main>
		</div>
	);
}
