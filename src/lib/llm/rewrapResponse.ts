const originals = new WeakMap<Response, Response>();

/**
 * Copies a fetched response with new headers. Once a fetched Response is garbage collected, Node cancels its
 * body, and reading the copy then fails with "Body has already been read" (43 requests on 2026-12-24).
 * The original therefore lives as long as the copy.
 */
export function rewrapResponse(original: Response, headers: Headers, body: BodyInit | null = original.body): Response {
	const copy = new Response(body, { status: original.status, headers });
	originals.set(copy, original);
	return copy;
}
