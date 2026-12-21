'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

type Props = {
	userId: string;
	defaultDays: number;
};

/** Credits a contest prize: USD on the Amazon bonus models with its own expiry, untouched by plans. */
export default function UserPrize({ userId, defaultDays }: Props) {
	const router = useRouter();
	const pending = useRef<{ key: string; payload: string } | null>(null);
	const [usd, setUsd] = useState('100');
	const [days, setDays] = useState(String(defaultDays));
	const [note, setNote] = useState('Победитель конкурса презентаций, декабрь 2026');
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState('');

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const payload = JSON.stringify({ usd: Number(usd), days: Number(days), note: note.trim() });
		if (!pending.current || pending.current.payload !== payload) {
			pending.current = { key: crypto.randomUUID(), payload };
		}
		setBusy(true);
		setMessage('');
		try {
			const response = await fetch(`/api/admin/users/${userId}/prize`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...JSON.parse(payload), key: pending.current.key }),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) {
				setMessage(result.error || 'Не удалось начислить приз.');
				return;
			}
			pending.current = null;
			const until = result.prize?.expiresAt ? new Date(result.prize.expiresAt).toLocaleDateString('ru-RU') : '';
			setMessage(`Приз начислен${until ? `, действует до ${until}` : ''}.`);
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
				<h3 className="font-semibold text-gray-800">Приз конкурса</h3>
				<p className="text-sm text-gray-500">
					Отдельный баланс в USD на модели бонуса Amazon. Списывается первым, тарифы его не трогают, сгорает в указанный срок. Повторный приз добавляется к остатку.
				</p>
			</div>
			<fieldset disabled={busy} className="grid grid-cols-1 sm:grid-cols-4 gap-4 disabled:opacity-50">
				<label className="text-sm">
					Сумма, $
					<input type="number" min="1" max="1000" step="1" value={usd} onChange={e => setUsd(e.target.value)} required className="block border rounded-md p-2 w-full" />
				</label>
				<label className="text-sm">
					Срок, дней
					<input type="number" min="1" max="366" step="1" value={days} onChange={e => setDays(e.target.value)} required className="block border rounded-md p-2 w-full" />
				</label>
				<label className="text-sm sm:col-span-2">
					Основание
					<input value={note} onChange={e => setNote(e.target.value)} maxLength={300} required className="block border rounded-md p-2 w-full" />
				</label>
			</fieldset>
			<button type="submit" disabled={busy} className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-md disabled:opacity-50">
				{busy ? 'Начисление…' : 'Начислить приз'}
			</button>
			<p role="status" className="text-sm text-gray-700">{message}</p>
		</form>
	);
}
