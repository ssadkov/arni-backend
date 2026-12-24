/**
 * The client-facing answer when OpenRouter refuses Arni's own account for lack of money, or null for any other error.
 * The user's balance is not involved. An empty account is a 400, which the apps show once; other statuses are retried
 * and end as a bare "502". A refusal caused by parallel requests may pass on a retry, so it stays retryable.
 */
export function providerCreditError(source: string, status: number, text: string): { status: number; body: string } | null {
	if (source !== 'openrouter' || status !== 402) { return null; }
	const busy = text.includes('in_flight_budget_exhausted');
	return {
		status: busy ? 503 : 400,
		body: JSON.stringify({ error: {
			code: busy ? 'provider_busy' : 'provider_unavailable',
			message: busy
				? 'Модель сейчас перегружена на стороне Arni. Повторите запрос через минуту или выберите другую модель.'
				: 'Модель временно недоступна: закончились средства на стороне Arni. Ваш баланс ни при чём. Выберите другую модель или повторите позже.',
		} }),
	};
}
