import { NextRequest, NextResponse } from 'next/server';
import { DESKTOP_RENDERER_ORIGIN } from './desktopCors';
import { webCorsHeaders } from './webCors';

export function telegramHeaders(req: NextRequest): Record<string, string> {
	const headers: Record<string, string> = { 'Cache-Control': 'private, no-store', ...webCorsHeaders(req) };
	if (req.headers.get('origin') === DESKTOP_RENDERER_ORIGIN) {
		headers['Access-Control-Allow-Origin'] = DESKTOP_RENDERER_ORIGIN;
		headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
		headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
		headers.Vary = 'Origin';
	}
	return headers;
}

export function telegramOptions(req: NextRequest) {
	return new NextResponse(null, { status: 204, headers: telegramHeaders(req) });
}
