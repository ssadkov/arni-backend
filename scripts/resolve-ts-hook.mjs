import { extname } from 'node:path';

/** Lets `node --test` load extensionless TypeScript imports under src/. */
export async function resolve(specifier, context, nextResolve) {
	const parent = context.parentURL ?? '';
	const relative = specifier.startsWith('./') || specifier.startsWith('../');
	if (relative && !extname(specifier) && parent.includes('/src/')) {
		return nextResolve(`${specifier}.ts`, context);
	}
	return nextResolve(specifier, context);
}
