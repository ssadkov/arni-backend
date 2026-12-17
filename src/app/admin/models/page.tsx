import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { AMAZON_IMAGE_BONUS_MODELS, readAmazonBonusModelIds } from '@/lib/amazonBonusModels';
import { IMAGE_MODELS } from '@/lib/imageModels';
import prisma from '@/lib/prisma';
import { billingRates, formatBillingRub } from '@/lib/billingCurrency';
import type { CatalogRow } from '@/lib/llm/bedrockAccess';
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
		<div className="space-y-6">
			<div className="flex justify-between items-center gap-4">
				<div>
					<h2 className="text-2xl font-bold text-gray-800">Модели Bedrock</h2>
					<p className="text-sm text-gray-500 mt-1">
						Цены on-demand за 1 млн токенов, регион us-east-1. Выключенная модель недоступна всем, пока её не включат конкретному человеку.
					</p>
				</div>
				<ImportCatalog />
			</div>

			{dbError && (
				<div className="bg-red-50 border-l-4 border-red-500 p-4 text-red-700">
					База данных не подключена.
				</div>
			)}

			{missing.length > 0 && (
				<div className="bg-amber-50 border-l-4 border-amber-500 p-4 text-amber-800">
					В каталоге выпуска есть модели, которых нет в базе ({missing.length}): {missing.map(row => row.name).join(', ')}.
					Нажмите «Загрузить каталог», чтобы их можно было выдать пользователям.
				</div>
			)}

			{!dbError && models.length === 0 && (
				<div className="bg-amber-50 border-l-4 border-amber-500 p-4 text-amber-800">
					Каталог пуст. Сначала выполните <code>node scripts/bedrock-models.mjs</code>, затем нажмите «Загрузить каталог».
				</div>
			)}

			<div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
				<table className="min-w-full divide-y divide-gray-200">
					<thead className="bg-gray-50">
						<tr>
							<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Модель</th>
							<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Доступ AWS</th>
							<th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Вход / 1 млн</th>
							<th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Выход / 1 млн</th>
							<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Для всех</th>
							<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Бонус Amazon</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-gray-200">
						{models.map((model) => (
							<tr key={model.id} className="hover:bg-gray-50">
								<td className="px-4 py-3">
									<div className="text-sm font-medium text-gray-900">{model.name}</div>
									<div className="text-xs text-gray-500 font-mono">{model.id}</div>
								</td>
								<td className="px-4 py-3 text-xs text-gray-600">{accessLabel(model)}</td>
								<td className="px-4 py-3 text-right text-sm font-mono">{money(model.inputPerMillion)}</td>
								<td className="px-4 py-3 text-right text-sm font-mono">{money(model.outputPerMillion)}</td>
								<td className="px-4 py-3">
									<ModelToggle id={model.id} enabled={model.enabled} />
								</td>
								<td className="px-4 py-3">
									<AmazonBonusToggle id={model.id} enabled={bonusIds.has(model.id)} />
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>

			<div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5 space-y-3">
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
