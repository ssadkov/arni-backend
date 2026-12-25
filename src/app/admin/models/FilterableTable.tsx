'use client';

import { useState, type ReactNode } from 'react';

type Row = { id: string; name: string; enabled: boolean; available: boolean; cells: ReactNode };
const VIEWS = { enabled: 'Включены', available: 'Доступны в AWS', all: 'Все' };

/** The catalog has about a hundred models, so it opens on the ones that are on. */
export default function FilterableTable({ head, rows }: { head: ReactNode; rows: Row[] }) {
	const [view, setView] = useState<keyof typeof VIEWS>(rows.some(row => row.enabled) ? 'enabled' : 'all');
	const [query, setQuery] = useState('');
	// Decided once, so a model does not vanish from under the cursor when it is switched off.
	const [enabledAtOpen] = useState(() => new Set(rows.filter(row => row.enabled).map(row => row.id)));
	const inView = (row: Row, key: keyof typeof VIEWS) => key === 'all' || (key === 'enabled' ? row.enabled || enabledAtOpen.has(row.id) : row.available);
	const needle = query.trim().toLowerCase();
	const shown = rows.filter(row => inView(row, view) && (!needle || `${row.name} ${row.id}`.toLowerCase().includes(needle)));
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-1.5">
				{(Object.keys(VIEWS) as Array<keyof typeof VIEWS>).map(key => (
					<button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}
						className={`rounded-full border px-3 py-1.5 text-sm ${view === key ? 'border-slate-900 bg-slate-900 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400'}`}>
						{VIEWS[key]} <span className={view === key ? 'text-slate-300' : 'text-gray-400'}>{rows.filter(row => inView(row, key)).length}</span>
					</button>
				))}
				<input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label="Найти модель" placeholder="Название модели"
					className="w-56 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm sm:ml-auto" />
			</div>
			<div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
				<table className="min-w-full text-sm">
					<thead className="border-b border-gray-100 bg-gray-50 text-left text-xs text-gray-500">{head}</thead>
					<tbody className="divide-y divide-gray-100">
						{shown.map(row => <tr key={row.id} className="hover:bg-gray-50">{row.cells}</tr>)}
						{shown.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-500">Таких моделей нет. Измените поиск или фильтр.</td></tr>}
					</tbody>
				</table>
			</div>
		</div>
	);
}
