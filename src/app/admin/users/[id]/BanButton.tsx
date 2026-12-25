'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function BanButton({ userId, email, isBanned }: { userId: string; email: string; isBanned: boolean }) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);

	async function toggle() {
		if (!window.confirm(isBanned ? `Разблокировать ${email}?` : `Заблокировать ${email}? Все запросы этого человека перестанут работать.`)) { return; }
		setBusy(true);
		try {
			const response = await fetch(`/api/admin/users/${userId}/ban`, { method: 'POST' });
			if (!response.ok) { window.alert('Не получилось. Обновите страницу и попробуйте ещё раз.'); return; }
			router.refresh();
		} catch { window.alert('Нет ответа от сервера. Обновите страницу и проверьте статус.'); }
		finally { setBusy(false); }
	}

	return (
		<button type="button" disabled={busy} onClick={toggle}
			className={`rounded-md border px-3 py-1.5 text-sm disabled:opacity-50 ${isBanned ? 'border-gray-300 bg-white text-gray-800 hover:border-gray-500' : 'border-red-200 bg-white text-red-700 hover:border-red-500'}`}>
			{isBanned ? 'Разблокировать' : 'Заблокировать'}
		</button>
	);
}
