const DEFAULT_ORIGIN = 'https://chat.arnion.kz';

export function allowedWebOrigins(): Set<string> {
	const configured = (process.env.WEB_APP_ORIGIN || DEFAULT_ORIGIN)
		.split(',')
		.map(origin => origin.trim())
		.filter(Boolean);
	const origins = new Set(configured);
	origins.add(DEFAULT_ORIGIN);
	if (process.env.NODE_ENV !== 'production') {
		origins.add('http://localhost:5173');
		origins.add('http://127.0.0.1:5173');
	}
	return origins;
}

/**
 * The web client origin to send the user back to after sign-in.
 * Only an exact match from the CORS allowlist is accepted, so a login can't be steered to another site.
 */
export function allowedReturnOrigin(candidate: string | null | undefined): string | null {
	if (!candidate) {
		return null;
	}
	const origin = candidate.trim().replace(/\/$/, '');
	return allowedWebOrigins().has(origin) ? origin : null;
}
