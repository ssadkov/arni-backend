import { Prisma } from '@prisma/client';
import { classifyPaymentProduct } from '@/lib/adminDashboardLogic';
import { paymentsWithEmail, REVIEW_PAYMENT_STATUSES } from '@/lib/adminOverview';
import { billingRates, formatBillingRub } from '@/lib/billingCurrency';
import { Badge, Chips, num, PageTitle, Panel, PAYMENT_STATUS, Problem, rubles, Table, UserLink, when } from '../ui';

export const dynamic = 'force-dynamic';

const LIMIT = 200;
const PRODUCTS = { plan: 'Тариф', topup: 'Пополнение', other: 'Другое' };
const VIEWS = {
	all: { label: 'Все', where: Prisma.sql`true` },
	review: { label: 'Разобрать', where: Prisma.sql`p."status" IN (${Prisma.join(REVIEW_PAYMENT_STATUSES)}) AND NOT p."testMode"` },
	paid: { label: 'Оплачены', where: Prisma.sql`p."status" = 'PAID' AND NOT p."testMode"` },
	refunded: { label: 'Возвраты', where: Prisma.sql`p."status" = 'REFUNDED'` },
	unpaid: { label: 'Не дошли до оплаты', where: Prisma.sql`p."status" IN ('PENDING', 'CANCELED', 'FAILED', 'UNKNOWN')` },
};

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ show?: string | string[] }> }) {
	const { show } = await searchParams;
	const view = Object.keys(VIEWS).find(key => key === show) as keyof typeof VIEWS | undefined ?? 'all';
	const [rows, rates] = await Promise.all([paymentsWithEmail(VIEWS[view].where, LIMIT).catch(() => null), billingRates()]);
	const paid = rows?.filter(row => row.status === 'PAID' && !row.testMode) ?? [];
	return (
		<div className="space-y-4">
			<PageTitle title="Платежи" note={rows && paid.length ? `Оплачено на экране: ${num(paid.length)} на ${rubles(paid.reduce((sum, row) => sum + row.amountKopecks, 0))}` : undefined} />
			{!rows && <Problem>Платежи не загрузились: запрос к базе не прошёл.</Problem>}
			<Chips items={Object.entries(VIEWS).map(([key, item]) => ({ label: item.label, href: key === 'all' ? '/admin/payments' : `/admin/payments?show=${key}`, active: key === view }))} />
			{view === 'review' && <p className="text-sm text-gray-600">Деньги пришли, но тариф не открылся. Откройте карточку человека и назначьте тариф вручную или оформите возврат в АвтоОфисе.</p>}
			<Panel flush>
				<Table head={['Когда', 'Пользователь', 'Что купил', 'Статус', { label: 'Сумма', right: true }, { label: 'Начислено', right: true }, 'Счёт']} empty={rows?.length === 0 ? (view === 'review' ? 'Разбирать нечего.' : 'Платежей здесь пока нет.') : null}>
					{rows?.map(row => {
						const status = PAYMENT_STATUS[row.status] ?? { text: row.status, tone: 'gray' as const };
						return (
							<tr key={row.idAccount} className="hover:bg-gray-50">
								<td className="px-4 py-3 whitespace-nowrap text-gray-600">{when(row.at)}</td>
								<td className="px-4 py-3"><UserLink id={row.userId} email={row.email} /></td>
								<td className="px-4 py-3">{PRODUCTS[classifyPaymentProduct(row.idRate)]}</td>
								<td className="px-4 py-3"><Badge tone={status.tone}>{status.text}</Badge>{row.testMode && <> <Badge>тест</Badge></>}</td>
								<td className="px-4 py-3 text-right font-medium whitespace-nowrap tabular-nums">{rubles(row.amountKopecks)}</td>
								<td className="px-4 py-3 text-right whitespace-nowrap text-gray-600 tabular-nums">{row.creditedMicros ? formatBillingRub(row.creditedMicros, rates.RUB, 0) : '—'}</td>
								<td className="px-4 py-3 text-gray-500">{row.accountNumber || row.idAccount}</td>
							</tr>
						);
					})}
				</Table>
			</Panel>
			{rows?.length === LIMIT && <p className="text-sm text-gray-500">Показаны последние {LIMIT}.</p>}
		</div>
	);
}
