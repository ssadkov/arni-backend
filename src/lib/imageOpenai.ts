import { BudgetError } from './budget';
import type { ImageQuality } from './tariffs';
import { SUNBURST_MODEL } from './imageOffers';

export type OpenAiImageReference = { bytes: Buffer; format: 'png' | 'jpeg' };

/** One PNG from GPT Image. A 4xx is attached as `$metadata.httpStatusCode` so the reserve is returned. */
export async function openAiImagePng(input: { prompt: string; quality: ImageQuality; size: string; reference?: OpenAiImageReference }): Promise<Buffer> {
	const key = process.env.OPENAI_API_KEY?.trim();
	if (!key) {
		throw new BudgetError('image_generation_disabled', 'Генерация точных картинок пока не включена.', 503);
	}
	const params = { model: SUNBURST_MODEL, prompt: input.prompt, size: input.size, quality: input.quality, n: 1, output_format: 'png' };
	const headers = new Headers({ Authorization: `Bearer ${key}` });
	let path = 'generations';
	let body: string | FormData;
	if (input.reference) {
		path = 'edits';
		const { bytes, format } = input.reference;
		const form = new FormData();
		for (const [name, value] of Object.entries(params)) { form.set(name, String(value)); }
		form.set('image[]', new Blob([new Uint8Array(bytes)], { type: `image/${format}` }), `reference.${format}`);
		body = form;
	} else {
		headers.set('Content-Type', 'application/json');
		body = JSON.stringify(params);
	}
	const response = await fetch(`https://api.openai.com/v1/images/${path}`, {
		method: 'POST',
		headers,
		body,
		signal: AbortSignal.timeout(180_000),
	});
	const payload = await response.json().catch(() => null) as { data?: Array<{ b64_json?: string }> } | null;
	const encoded = payload?.data?.[0]?.b64_json;
	if (!response.ok || typeof encoded !== 'string' || !encoded) {
		const error = new Error('openai_image_failed');
		(error as { $metadata?: { httpStatusCode?: number } }).$metadata = { httpStatusCode: response.ok ? 422 : response.status };
		throw error;
	}
	return Buffer.from(encoded, 'base64');
}
