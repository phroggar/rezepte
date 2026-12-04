// Cross-checks the places a screenshot name lives:
//   <Screenshot name="…"/> in content/**/*.mdx, `shot: '…'` in the landing
//   page (app/page.tsx, components/landing-*.tsx), test('…') in screenshots/*.spec.ts, and PNGs
//   in public/screenshots. A name used in a page without a test, or without
//   its PNGs, fails the check: the page would publish a broken image. PNGs no
//   page uses, missing or unused, are only reported.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const VARIANTS = ['desktop-light', 'desktop-dark', 'mobile-light', 'mobile-dark'];

function walk(dir: string, ext: string): string[] {
	return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f));
}

const referenced = new Map<string, string[]>();
for (const f of walk('content', '.mdx')) {
	for (const m of readFileSync(f, 'utf8').matchAll(/<Screenshot\s[^>]*?name="([^"]+)"/g)) {
		referenced.set(m[1], [...(referenced.get(m[1]) ?? []), f]);
	}
}
// The landing page builds its image paths from these names itself, so a
// renamed test would otherwise leave a broken picture on the front page.
const landing = ['app/page.tsx', ...readdirSync('components').filter((f) => /^landing-.+\.tsx$/.test(f)).map((f) => path.join('components', f))];
for (const f of landing) {
	for (const m of readFileSync(f, 'utf8').matchAll(/\bshot: '([^']+)'/g)) {
		referenced.set(m[1], [...(referenced.get(m[1]) ?? []), f]);
	}
}
// A test that skips one project (`test.skip(!isMobile(testInfo), …)` for a
// phone-only screen, `test.skip(isMobile(testInfo), …)` for a desktop-only
// one) never writes the other project's PNGs, so they are not expected.
// Only these two exact skips narrow the set; anything else expects all four.
const tested = new Map<string, string[]>();
for (const f of walk('screenshots', '.spec.ts')) {
	const src = readFileSync(f, 'utf8');
	const tests = [...src.matchAll(/test\('([^']+)'/g)];
	tests.forEach((m, i) => {
		const body = src.slice(m.index, tests[i + 1]?.index ?? src.length);
		const only = /test\.skip\(\s*!isMobile\(/.test(body)
			? 'mobile'
			: /test\.skip\(\s*isMobile\(/.test(body)
				? 'desktop'
				: null;
		tested.set(m[1], only ? VARIANTS.filter((v) => v.startsWith(only)) : VARIANTS);
	});
}
const pngs = new Set(readdirSync('public/screenshots').filter((f) => f.endsWith('.png')));

let failed = false;
for (const [name, files] of referenced) {
	if (!/^[a-z0-9-]+$/.test(name)) {
		console.error(`invalid screenshot name "${name}" in ${files.join(', ')} (use a-z, 0-9, -)`);
		failed = true;
	}
	if (!tested.has(name)) {
		console.error(`"${name}" is referenced in ${files.join(', ')} but has no test('${name}') in screenshots/`);
		failed = true;
	}
}
for (const [name, variants] of tested) {
	const absent = variants.map((v) => `${name}-${v}.png`).filter((png) => !pngs.has(png));
	if (!referenced.has(name)) {
		console.warn(`test('${name}') is not referenced by any page`);
		continue;
	}
	if (absent.length > 0) {
		console.error(
			`"${name}" is referenced in ${referenced.get(name)!.join(', ')} but ${absent.join(', ')} is missing (run: mise run //docs/user:screenshots -- --grep ${name})`
		);
		failed = true;
	}
}
for (const png of pngs) {
	const name = png.replace(/-(desktop|mobile)-(light|dark)\.png$/, '');
	if (!tested.has(name)) console.warn(`unused screenshot file: ${png}`);
}
if (failed) process.exit(1);
console.log(`screenshots: ${referenced.size} referenced, ${tested.size} tested, ${pngs.size} files on disk`);
