import { BudgetError } from './budget';
import type { ImageQuality } from './tariffs';
import { SUNBURST_MODEL } from './imageOffers';

/** One PNG from GPT Image. A 4xx is attached as `$metadata.httpStatusCode` so the reserve is returned. */
export async function openAiImagePng(input: { prompt: string; quality: ImageQuality; size: string }): Promise<Buffer> {
	const key = process.env.OPENAI_API_KEY?.trim();
	if (!key) {
		throw new BudgetError('image_generation_disabled', 'Генерация точных картинок пока не включена.', 503);
	}
	const response = await fetch('https://api.openai.com/v1/images/generations', {
		method: 'POST',
		headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: SUNBURST_MODEL,
			prompt: input.prompt,
			size: input.size,
			quality: input.quality,
			n: 1,
			output_format: 'png',
		}),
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
