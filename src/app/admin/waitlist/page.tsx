import prisma from '@/lib/prisma';
import { num, PageTitle, Panel, Problem, Table, UserLink, when } from '../ui';

export const dynamic = 'force-dynamic';

export default async function WaitlistPage() {
	const data = await Promise.all([
		prisma.user.findMany({ where: { proWaitlistAt: { not: null } }, select: { id: true, email: true, proWaitlistContact: true, proWaitlistAt: true, createdAt: true, budget: { select: { paidUntil: true } } } }),
		prisma.waitlistEntry.findMany(),
	]).catch(() => null);
	const now = new Date();
	const rows = data ? [
		...data[0].map(user => ({
			key: `user-${user.id}`, userId: user.id as string | null,
			// VK accounts without an email hold a placeholder there; the real contact is stored apart.
			contact: user.proWaitlistContact ?? user.email, source: 'приложение', joinedAt: user.proWaitlistAt ?? user.createdAt,
			paid: Boolean(user.budget?.paidUntil && user.budget.paidUntil > now),
		})),
		...data[1].map(entry => ({ key: `entry-${entry.id}`, userId: null, contact: entry.contact, source: entry.source, joinedAt: entry.createdAt, paid: false })),
	].sort((a, b) => b.joinedAt.getTime() - a.joinedAt.getTime()) : [];
	return (
		<div className="space-y-4">
			<PageTitle title="Лист ожидания" note={`Ждут тариф: ${num(rows.filter(row => !row.paid).length)} из ${num(rows.length)}`} />
			{!data && <Problem>Список не загрузился: запрос к базе не прошёл.</Problem>}
			<Panel flush>
				<Table head={['Контакт', 'Откуда', 'Когда', 'Тариф']} empty={data && rows.length === 0 ? 'Пока никто не записался.' : null}>
					{rows.map(row => (
						<tr key={row.key} className="hover:bg-gray-50">
							<td className="px-4 py-3">{row.userId ? <UserLink id={row.userId} email={row.contact} /> : <span className="font-medium">{row.contact}</span>}</td>
							<td className="px-4 py-3 text-gray-600">{row.source}</td>
							<td className="px-4 py-3 whitespace-nowrap text-gray-600">{when(row.joinedAt)}</td>
							<td className="px-4 py-3">{row.paid ? 'уже есть' : '—'}</td>
						</tr>
					))}
				</Table>
			</Panel>
		</div>
	);
}
