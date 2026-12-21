import { NextRequest, NextResponse } from 'next/server';
import { allowedWebOrigins } from '@/lib/webOrigins';

export { allowedReturnOrigin, allowedWebOrigins } from '@/lib/webOrigins';

export function webCorsHeaders(req: NextRequest, extraExpose = ''): Record<string, string> {
	const origin = req.headers.get('origin');
	if (!origin || !allowedWebOrigins().has(origin)) {
		return {};
	}
	const expose = ['X-Arni-Sources', extraExpose].filter(Boolean).join(', ');
	return {
		'Access-Control-Allow-Origin': origin,
		'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
		'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-Arni-Client',
		'Access-Control-Expose-Headers': expose,
		Vary: 'Origin',
	};
}

export function webOptions(req: NextRequest) {
	return new NextResponse(null, { status: 204, headers: webCorsHeaders(req) });
}

export function webJson(req: NextRequest, body: unknown, status = 200) {
	return NextResponse.json(body, { status, headers: { ...webCorsHeaders(req), 'Cache-Control': 'private, no-store' } });
}
