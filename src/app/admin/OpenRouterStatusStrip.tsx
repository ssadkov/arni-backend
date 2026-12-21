import Link from 'next/link';
import {
	cachedEndpointStatus,
	fetchOpenRouterKeyStatus,
	modelTrafficLight,
	WATCHED_FREE_MODELS,
	type TrafficLight,
} from '@/lib/openRouterStatus';

const DOT_CLASS: Record<TrafficLight, string> = {
	green: 'bg-emerald-500',
	yellow: 'bg-amber-400',
	red: 'bg-red-500',
	unknown: 'bg-gray-300',
};

function shortName(model: string): string {
	const slug = model.split('/').pop() ?? model;
	return slug.replace(/:free$/, '');
}

export function OpenRouterStatusFallback() {
	return (
		<div className="bg-white rounded-xl border border-gray-100 px-4 py-3 text-xs text-gray-400 flex items-center justify-between">
			<span>Checking OpenRouter key & default free model…</span>
			<Link href="/admin/traffic" className="text-indigo-600 hover:text-indigo-800 font-medium">
				Open traffic →
			</Link>
		</div>
	);
}

export default async function OpenRouterStatusStrip() {
	const [key, statuses] = await Promise.all([
		fetchOpenRouterKeyStatus(),
		Promise.all(WATCHED_FREE_MODELS.map(model => cachedEndpointStatus(model))),
	]);

	const ranked = WATCHED_FREE_MODELS.map((model, index) => {
		const status = statuses[index];
		return { model, index, light: modelTrafficLight(status), status };
	});
	const active = ranked.find(item => item.light === 'green' || item.light === 'yellow') ?? ranked[0];
	const fallbackActive = active.index > 0;

	const lowCredit = key.limitRemaining !== null && key.limitRemaining < 20;
	const lowFreePool = key.freeDailyRemaining !== null && key.freeDailyRemaining < 200;
	const needsAttention = !key.ok || lowCredit || lowFreePool || active.light === 'red' || fallbackActive;

	return (
		<div
			className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm ${
				needsAttention
					? 'bg-amber-50 border-amber-200 text-amber-950'
					: 'bg-white border-gray-100 text-gray-700'
			}`}
		>
			<div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
				<span className="inline-flex items-center gap-2 font-medium text-gray-900">
					<span className={`h-2.5 w-2.5 rounded-full ${DOT_CLASS[active.light]}`} />
					{fallbackActive
						? `Free traffic routed to ${shortName(active.model)}`
						: `Default free: ${shortName(active.model)}`}
				</span>
				<span className="text-xs text-gray-600">
					OpenRouter credit:{' '}
					<strong className={lowCredit || !key.ok ? 'text-red-700' : 'text-gray-900'}>
						{!key.ok
							? 'Unavailable'
							: key.limitRemaining === null
								? 'n/a'
								: `$${key.limitRemaining.toFixed(2)}`}
					</strong>
				</span>
				<span className="text-xs text-gray-600">
					Free pool left today:{' '}
					<strong className={lowFreePool ? 'text-red-700' : 'text-gray-900'}>
						{key.freeDailyRemaining === null
							? 'n/a'
							: `${key.freeDailyRemaining.toLocaleString('en-US')}${key.freeDailyLimit !== null ? ` / ${key.freeDailyLimit.toLocaleString('en-US')}` : ''}`}
					</strong>
				</span>
			</div>
			<Link href="/admin/traffic" className="text-xs font-medium text-indigo-600 hover:text-indigo-800 whitespace-nowrap">
				Open traffic →
			</Link>
		</div>
	);
}
