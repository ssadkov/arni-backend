/** How many other free models are tried after the first one refuses. */
export const MAX_FREE_HOPS = 3;

/** No new free model is tried after this long: the user is still waiting for the first word. */
export const FREE_HOP_WINDOW_MS = 30_000;

/**
 * The client-facing answer when no free model accepted the request. The log keeps the provider's own text.
 * ArniCode decides by the code: "overloaded" is retried automatically, "free-models-per-day" is not.
 */
export function freeModelsBusyBody(dailyCap: boolean): string {
	return JSON.stringify({ error: dailyCap
		? { code: 'free-models-per-day', message: 'Общий дневной лимит бесплатных моделей исчерпан. Ваш запрос не списан. Попробуйте позже или выберите модель по тарифу.' }
		: { code: 'free_models_overloaded', message: 'Бесплатные модели сейчас перегружены. Ваш запрос не списан. Повторите через минуту или выберите другую модель.' } });
}
