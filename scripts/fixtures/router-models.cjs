// Keep in sync with PROMO_FREE_MODELS in src/lib/llm/freeModels.js.
const PROMO_FREE = new Set(['stealth/tinsel-alpha']);
const zeroListed = id => id.endsWith(':free') || PROMO_FREE.has(id);
module.exports = ['test:free', 'test/vision:free', 'test/text:free', 'test/paid', 'deepseek/deepseek-v4.1-flash-1214', 'stealth/tinsel-alpha',
	// Paid plan models (src/lib/tariffs.ts): listed and routed only for plan holders.
	'openai/gpt-6-luna', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5', 'openai/gpt-6.2-sol'].map(id => ({
	id, name: id, supported_parameters: ['tools'], context_length: 131072,
	architecture: { input_modalities: id.includes('text') ? ['text'] : ['text', 'image'] },
	pricing: { prompt: zeroListed(id) ? '0' : '0.000001', completion: zeroListed(id) ? '0' : '0.000002', request: '0' },
	top_provider: { max_completion_tokens: 4096 },
}));
