/**
 * Promotional OpenRouter models offered at $0 without the `:free` suffix.
 * `stealth/tinsel-alpha` is a temporary stealth model (reviewed 2026-12-08).
 * An id here is free only while `zeroPrice` still sees a zero catalog price.
 * These models do not spend the daily :free step counter.
 * CommonJS so Node's test runner, the script transpiler, and the Next bundler all load it.
 */

/** @type {readonly string[]} */
const PROMO_FREE_MODELS = ['stealth/tinsel-alpha'];

/** @param {string} id */
function isPromoFreeId(id) {
	return PROMO_FREE_MODELS.includes(id);
}

/** `:free` variants and reviewed promotional models. Promo ids still need a live $0 catalog price. */
/** @param {string} id */
function isFreeRouterId(id) {
	return id.endsWith(':free') || isPromoFreeId(id);
}

module.exports = { PROMO_FREE_MODELS, isPromoFreeId, isFreeRouterId };
