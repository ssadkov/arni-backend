import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { AMAZON_IMAGE_BONUS_MODELS, readAmazonBonusModelIds } from '@/lib/amazonBonusModels';
import { IMAGE_MODELS } from '@/lib/imageModels';
import prisma from '@/lib/prisma';
import { billingRates, formatBillingRub } from '@/lib/billingCurrency';
import type { CatalogRow } from '@/lib/llm/bedrockAccess';
import { Badge, PageTitle, Problem } from '../ui';
import FilterableTable from './FilterableTable';
import { AmazonBonusToggle, ImportCatalog, ModelToggle } from './ModelControls';

/** Models shipped in data/bedrock-models.json that the database has not imported yet. */
async function catalogMissingFromDatabase(known: Set<string>): Promise<CatalogRow[]> {
	try {
		const rows = JSON.parse(await readFile(path.join(process.cwd(), 'data', 'bedrock-models.json'), 'utf8')) as CatalogRow[];
		return rows.filter(row => !known.has(row.id));
	} catch {
		return [];
	}
}

export const dynamic = 'force-dynamic';

function accessLabel(model: { agreementStatus: string | null; authorizationStatus: string | null; regionAvailability: string | null }) {
	return [model.agreementStatus, model.authorizationStatus, model.regionAvailability].filter(Boolean).join(' / ') || '—';
}

function isAvailable(model: { agreementStatus: string | null; authorizationStatus: string | null; regionAvailability: string | null }): boolean {
	return model.agreementStatus === 'AVAILABLE' && model.authorizationStatus === 'AUTHORIZED' && model.regionAvailability === 'AVAILABLE';
}

export default async function ModelsPage() {
	const ratesPromise = billingRates();
	let models: Awaited<ReturnType<typeof prisma.bedrockModel.findMany>> = [];
	let dbError = false;
	try {
		models = await prisma.bedrockModel.findMany();
		models.sort((a, b) => {
			if (a.outputPerMillion == null && b.outputPerMillion == null) {
				return a.name.localeCompare(b.name);
			}
			if (a.outputPerMillion == null) {
				return 1;
			}
			if (b.outputPerMillion == null) {
				return -1;
			}
			return a.outputPerMillion - b.outputPerMillion || a.name.localeCompare(b.name);
		});
	} catch {
		dbError = true;
	}
	const [missing, rates, bonusIds] = await Promise.all([
		dbError ? Promise.resolve([]) : catalogMissingFromDatabase(new Set(models.map(model => model.id))),
		ratesPromise,
		dbError ? Promise.resolve(new Set<string>()) : readAmazonBonusModelIds(),
	]);
	const money = (usd: number | null) => formatBillingRub(usd === null ? null : usd * 1_000_000, rates.RUB);

	return (
		<div className="space-y-4">
			<PageTitle title="Модели Bedrock" note="Цены за 1 млн токенов, регион us-east-1. Выключенную модель можно открыть отдельному человеку в его карточке.">
				<ImportCatalog />
			</PageTitle>

			{dbError && <Problem>База данных не подключена.</Problem>}

			{missing.length > 0 && (
				<div className="bg-amber-50 rounded-lg border border-amber-200 px-4 py-3 text-sm text-amber-800">
					В каталоге выпуска есть модели, которых нет в базе ({missing.length}): {missing.map(row => row.name).join(', ')}.
					Нажмите «Загрузить каталог», чтобы их можно было выдать пользователям.
				</div>
			)}

			{!dbError && models.length === 0 && (
				<div className="bg-amber-50 rounded-lg border border-amber-200 px-4 py-3 text-sm text-amber-800">
					Каталог пуст. Сначала выполните <code>node scripts/bedrock-models.mjs</code>, затем нажмите «Загрузить каталог».
				</div>
			)}

			<FilterableTable
				head={<tr>
					<th className="px-4 py-2.5 font-medium">Модель</th><th className="px-4 py-2.5 font-medium">Доступ AWS</th>
					<th className="px-4 py-2.5 text-right font-medium">Вход, 1 млн</th><th className="px-4 py-2.5 text-right font-medium">Выход, 1 млн</th>
					<th className="px-4 py-2.5 font-medium">Для всех</th><th className="px-4 py-2.5 font-medium">Бонус Amazon</th>
				</tr>}
				rows={models.map(model => ({
					id: model.id, name: model.name, enabled: model.enabled, available: isAvailable(model),
					cells: <>
						<td className="px-4 py-3"><div className="font-medium text-gray-900">{model.name}</div><div className="font-mono text-xs text-gray-500">{model.id}</div></td>
						<td className="px-4 py-3" title={accessLabel(model)}><Badge tone={isAvailable(model) ? 'green' : 'gray'}>{isAvailable(model) ? 'Есть' : 'Нет'}</Badge></td>
						<td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">{money(model.inputPerMillion)}</td>
						<td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">{money(model.outputPerMillion)}</td>
						<td className="px-4 py-3"><ModelToggle id={model.id} enabled={model.enabled} /></td>
						<td className="px-4 py-3"><AmazonBonusToggle id={model.id} enabled={bonusIds.has(model.id)} /></td>
					</>,
				}))}
			/>

			<div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
				<div>
					<h3 className="text-base font-semibold text-gray-800">Картинки Stability в бонусе Amazon</h3>
					<p className="text-sm text-gray-500">Владельцы тарифов тратят на них сначала бонус Amazon, а не основной лимит.</p>
				</div>
				<div className="divide-y divide-gray-100">
					{IMAGE_MODELS.filter(model => (AMAZON_IMAGE_BONUS_MODELS as readonly string[]).includes(model.id)).map(model => (
						<div key={model.id} className="py-2 flex items-center justify-between gap-4">
							<div>
								<div className="text-sm font-medium text-gray-900">{model.modelName} ({model.name})</div>
								<div className="text-xs text-gray-500 font-mono">{model.id}</div>
							</div>
							<AmazonBonusToggle id={model.id} enabled={bonusIds.has(model.id)} />
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
