'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

type Props = {
	userId: string;
	currentPlanId: string | null;
	limitsEnabled: boolean;
};

export default function UserPlan({ userId, currentPlanId, limitsEnabled }: Props) {
	const router = useRouter();
	const pending = useRef<{ key: string; payload: string } | null>(null);
	const [planId, setPlanId] = useState<string>(currentPlanId || 'main');
	const [term, setTerm] = useState<'month' | 'year'>('month');
	const [limits, setLimits] = useState(limitsEnabled);
	const [note, setNote] = useState('Тариф сотруднику');
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState('');

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const targetPlan = planId === 'none' ? null : planId;
		const payload = JSON.stringify({ planId: targetPlan, term, limitsEnabled: limits, note: note.trim() });
		if (!pending.current || pending.current.payload !== payload) {
			pending.current = { key: crypto.randomUUID(), payload };
		}
		setBusy(true);
		setMessage('');
		try {
			const response = await fetch(`/api/admin/users/${userId}/plan`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...JSON.parse(payload), key: pending.current.key }),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) {
				setMessage(result.error || 'Не удалось назначить тариф.');
				return;
			}
			pending.current = null;
			setMessage(targetPlan ? `Тариф «${result.title || targetPlan}» назначен.` : 'Тариф снят.');
			router.refresh();
		} catch {
			setMessage('Не удалось подтвердить результат. Повторите без изменения полей.');
		} finally {
			setBusy(false);
		}
	}

	return (
		<form onSubmit={submit} className="bg-white border border-gray-100 rounded-xl p-5 space-y-4">
			<div>
				<h3 className="font-semibold text-gray-800">Тариф сотруднику</h3>
				<p className="text-sm text-gray-500">
					Открывает модели выбранного тарифа, 30-дневный период и бонус Amazon без оплаты через кассу. Текущий доп. баланс сотрудника сохраняется.
				</p>
			</div>
			<fieldset disabled={busy} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 disabled:opacity-50">
				<label className="text-sm">
					Тариф
					<select value={planId} onChange={e => setPlanId(e.target.value)} className="block border rounded-md p-2 w-full bg-white">
						<option value="entry">Старт (990 ₽/мес)</option>
						<option value="main">Профи (2 990 ₽/мес)</option>
						<option value="programmer">Программист (9 990 ₽/мес)</option>
						<option value="none">Снять тариф</option>
					</select>
				</label>
				<label className="text-sm">
					Срок
					<select
						value={term}
						disabled={planId === 'none'}
						onChange={e => setTerm(e.target.value as 'month' | 'year')}
						className="block border rounded-md p-2 w-full bg-white disabled:bg-gray-50"
					>
						<option value="month">30 дней (1 период)</option>
						<option value="year">Год (12 периодов)</option>
					</select>
				</label>
				<label className="text-sm sm:col-span-2">
					Основание
					<input
						value={note}
						onChange={e => setNote(e.target.value)}
						maxLength={300}
						required
						className="block border rounded-md p-2 w-full"
					/>
				</label>
				<label className="text-sm flex items-center gap-2 sm:col-span-2">
					<input type="checkbox" checked={limits} onChange={e => setLimits(e.target.checked)} disabled={planId === 'none'} />
					Лимиты 5 часов и недели (15% / 40% от тарифа)
				</label>
			</fieldset>
			<button type="submit" disabled={busy} className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-md disabled:opacity-50">
				{busy ? 'Сохранение…' : 'Назначить тариф'}
			</button>
			<p role="status" className="text-sm text-gray-700">{message}</p>
		</form>
	);
}
