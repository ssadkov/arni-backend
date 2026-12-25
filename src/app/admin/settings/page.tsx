import prisma from '@/lib/prisma';
import { AMAZON_BONUS_KEY_PREFIX } from '@/lib/amazonBonusModels';
import { PageTitle, Panel, Problem } from '../ui';
import MarkupForm from './MarkupForm';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
	let rows: { id: string; percent: number }[] = [];
	let dbError = false;
	try {
		rows = await prisma.billingMarkup.findMany({
			where: { NOT: { id: { startsWith: AMAZON_BONUS_KEY_PREFIX } } },
			orderBy: { id: 'asc' },
			select: { id: true, percent: true },
		});
	} catch {
		dbError = true;
	}
	return (
		<div className="space-y-4">
			<PageTitle title="Наценка" />
			{dbError && <Problem>Таблица наценки ещё не создана. Примените SQL биллинга.</Problem>}
			{!dbError && <Panel><MarkupForm rows={rows} /></Panel>}
			<div className="text-sm text-gray-500">
				Секрет уведомления об оплате, id товара и адрес страницы оплаты задаются переменными окружения: BILLING_WEBHOOK_SECRET, BILLING_CHECKOUT_PRODUCT_TOPUP, BILLING_CHECKOUT_BASE_URL, BILLING_CHECKOUT_EMAIL_SECRET.
			</div>
		</div>
	);
}
