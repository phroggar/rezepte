// Builds every logo file the app, the docs site and the README load from the
// masters in assets/brand. Run `mise run //frontend:brand:export` after
// changing a master; `brand:check` fails when the committed files drift from
// it.
//
// The mascot is a painting, so every lockup embeds it as a WebP inside the
// SVG, on a cream box of its own: a lockup looks the same in both themes and
// needs no dark variant. The favicon is its own painting, a close-up of the
// face in a circle, because the whole figure turns to a smudge at tab size.
import { generateAssets } from '@vite-pwa/assets-generator/api/generate-assets';
import { instructions } from '@vite-pwa/assets-generator/api/instructions';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { EDGE, GROUND, PAGE } from './brand-palette';

const brand = new URL('../../assets/brand/', import.meta.url);
const lockups = new URL('lockups/', brand);
const statics = new URL('../static/', import.meta.url);

/** A wordmark or lockup SVG, reduced to what placing it needs. */
export type Art = { width: number; height: number; body: string };

export function parseWordmark(svg: string): Art {
	const [, width, height] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/) ?? [];
	const body = svg.replace(/^<svg[^>]*>|<\/svg>\s*$/g, '');
	return { width: Number(width), height: Number(height), body };
}

/** The mascot, placed by its height; its aspect comes from the master. */
export type Mascot = { href: string; aspect: number };

const f = (n: number) => Number(n.toFixed(1));

function place(word: Art, x: number, y: number, height: number): string {
	const width = (height * word.width) / word.height;
	return `<svg x="${f(x)}" y="${f(y)}" width="${f(width)}" height="${f(height)}" viewBox="0 0 ${word.width} ${word.height}">${word.body}</svg>`;
}

function image(m: Mascot, x: number, y: number, height: number): string {
	return `<image x="${f(x)}" y="${f(y)}" width="${f(height * m.aspect)}" height="${f(height)}" href="${m.href}"/>`;
}

// The box: cream with a hairline, so it still reads on the app's own cream.
function box(width: number, height: number, radius: number): string {
	const stroke = f(Math.max(height, width) * 0.004 + 0.6);
	return `<rect x="${stroke / 2}" y="${stroke / 2}" width="${f(width - stroke)}" height="${f(height - stroke)}" rx="${f(radius)}" fill="${GROUND}" stroke="${EDGE}" stroke-width="${stroke}"/>`;
}

const svg = (width: number, height: number, inner: string) =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(width)} ${f(height)}">${inner}</svg>\n`;

/** Mascot left of the wordmark: the top bar, the docs navigation, the share page. */
export function horizontal(m: Mascot, word: Art): string {
	const h = 100;
	const mascotWidth = 80 * m.aspect;
	const wordWidth = (44 * word.width) / word.height;
	const width = 10 + mascotWidth + 12 + wordWidth + 22;
	return svg(
		width,
		h,
		box(width, h, 24) + image(m, 10, 10, 80) + place(word, 10 + mascotWidth + 12, 29, 44)
	);
}

// The social preview: the mascot large on the left, the wordmark beside it,
// centered as a group on 1280x640.
const SOCIAL = { width: 1280, height: 640, mascot: 540, word: 125, gap: 48 };

function socialLayout(aspect: number, word: Art) {
	const mascotWidth = SOCIAL.mascot * aspect;
	const wordWidth = (SOCIAL.word * word.width) / word.height;
	const x = (SOCIAL.width - mascotWidth - SOCIAL.gap - wordWidth) / 2;
	return {
		mascot: { x, y: (SOCIAL.height - SOCIAL.mascot) / 2 + 20 },
		word: { x: x + mascotWidth + SOCIAL.gap, y: (SOCIAL.height - SOCIAL.word) / 2 }
	};
}

export function manifest(locale: string): string {
	const t: Record<string, string> = JSON.parse(
		readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8')
	);
	const icon = [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }];
	const body = {
		id: '/',
		name: 'Rezepte',
		short_name: 'Rezepte',
		description: t.app_description,
		lang: locale,
		start_url: '/',
		scope: '/',
		display: 'standalone',
		// No theme_color: Chrome paints an installed app's navigation bar
		// with it, and a manifest holds one color for both themes, so a dark
		// phone got a light bar. Without it the bar follows the phone; the
		// status bar follows the theme-color metas in app.html.
		background_color: GROUND,
		icons: [
			{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
			{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
			{ src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
		],
		shortcuts: [
			{ name: t.app_shortcut_import, url: '/import', icons: icon },
			{ name: t.app_shortcut_new, url: '/recipes/new', icons: icon },
			{ name: t.app_shortcut_favorites, url: '/?favorites=true', icons: icon }
		],
		share_target: {
			action: '/import',
			method: 'GET',
			params: { title: 'title', text: 'text', url: 'url' }
		},
		launch_handler: { client_mode: 'focus-existing' }
	};
	return `${JSON.stringify(body, null, '\t')}\n`;
}

async function readLfs(path: string): Promise<Buffer> {
	const file = Bun.file(new URL(path, brand));
	const head = await file.slice(0, 40).text();
	if (head.startsWith('version https://git-lfs')) {
		throw new Error(
			`assets/brand/${path} is a Git LFS pointer; run \`git lfs pull --include="assets/brand/**"\``
		);
	}
	return Buffer.from(await file.arrayBuffer());
}

// The login screen's backdrop: the kitchen scene, wide enough to cover a
// 1280px window on a 2x screen.
async function kitchen(): Promise<Buffer> {
	const master = await readLfs('scenes/kitchen.jpg');
	return sharp(master).resize({ width: 2560 }).webp({ quality: 78, effort: 6 }).toBuffer();
}

// The mascot's poses (the error page's two, the dead public link's, one each
// for the empty shopping lists, the empty recipe overview and the empty week
// plan):
// each painting square, at twice the 320px a page shows it at, its ground
// moved onto the app's background so the box around it melts into the page
// and only its hairline shows.
export const POSES = [
	'not-found',
	'error',
	'link-expired',
	'shopping',
	'first-recipe',
	'plan'
] as const;
export const POSE_SIZE = 640;

async function pose(name: string): Promise<Buffer> {
	const master = await readLfs(`mascot/rezepte-mascot-${name}-original.jpg`);
	const { data, info } = await sharp(master)
		.resize({ width: POSE_SIZE })
		.removeAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return sharp(reground(data, info.width, PAGE), {
		raw: { width: info.width, height: info.height, channels: 3 }
	})
		.webp({ quality: 80, effort: 6 })
		.toBuffer();
}

/**
 * Moves a painting's ground onto `ground`: every pixel close to the color
 * of its corners shifts towards the target, the closer the further, so the
 * soft edges and floor shadows go along and the figure stays as painted.
 * The generator paints each pose on a slightly different cream.
 */
export function reground(rgb: Buffer, width: number, ground: string, reach = 48): Buffer {
	const height = rgb.length / 3 / width;
	const corners = [0, width - 1, (height - 1) * width, height * width - 1];
	const from = [0, 1, 2].map(
		(c) => corners.reduce((sum, i) => sum + rgb[i * 3 + c], 0) / corners.length
	);
	const to = [1, 3, 5].map((i) => parseInt(ground.slice(i, i + 2), 16));
	const out = Buffer.from(rgb);
	for (let i = 0; i < rgb.length; i += 3) {
		const d = Math.hypot(rgb[i] - from[0], rgb[i + 1] - from[1], rgb[i + 2] - from[2]);
		const w = Math.max(0, 1 - d / reach);
		for (let c = 0; c < 3; c++) out[i + c] = Math.round(rgb[i + c] + (to[c] - from[c]) * w);
	}
	return out;
}

// The cut-out poses, against the page's own ground in both themes rather
// than as a card: the chef's-hat pose on "Who's cooking?". Each master is
// cut out like `rezepte-mascot.png` (prompts.md); the output drops the pose's
// qualifier.
export const CUTOUTS = { switch: 'switch-hat' } as const;

async function cutout(name: string): Promise<Buffer> {
	return sharp(await readLfs(`mascot/rezepte-mascot-${name}.png`))
		.resize({ width: POSE_SIZE, height: POSE_SIZE, fit: 'inside' })
		.webp({ quality: 82, alphaQuality: 90, effort: 6 })
		.toBuffer();
}

async function webp(master: Buffer, height: number): Promise<Buffer> {
	return sharp(master)
		.resize({ height })
		.webp({ quality: 82, alphaQuality: 90, effort: 6 })
		.toBuffer();
}

async function embedded(master: Buffer, aspect: number, height: number): Promise<Mascot> {
	return {
		href: `data:image/webp;base64,${(await webp(master, height)).toString('base64')}`,
		aspect
	};
}

// The home screen icons: the mascot on its own ground, filling `share` of the
// square. The maskable icon keeps it inside the central safe zone.
async function icon(master: Buffer, size: number, share: number): Promise<Buffer> {
	const art = await sharp(master)
		.resize({ width: Math.round(size * share), height: Math.round(size * share), fit: 'inside' })
		.toBuffer();
	return sharp({ create: { width: size, height: size, channels: 3, background: GROUND } })
		.composite([{ input: art, gravity: 'center' }])
		.png({ compressionLevel: 9, palette: true, quality: 92 })
		.toBuffer();
}

async function socialPreview(
	master: Buffer,
	aspect: number,
	wordmark: string,
	word: Art
): Promise<Buffer> {
	const at = socialLayout(aspect, word);
	const art = await sharp(master).resize({ height: SOCIAL.mascot }).toBuffer();
	const letters = await sharp(Buffer.from(wordmark), { density: 400 })
		.resize({ height: SOCIAL.word })
		.toBuffer();
	return sharp({
		create: { width: SOCIAL.width, height: SOCIAL.height, channels: 3, background: GROUND }
	})
		.composite([
			{ input: art, left: Math.round(at.mascot.x), top: Math.round(at.mascot.y) },
			{ input: letters, left: Math.round(at.word.x), top: Math.round(at.word.y) }
		])
		.png({ compressionLevel: 9, palette: true, quality: 92 })
		.toBuffer();
}

// The favicon: the close-up painting cut to the circle it was painted in. The
// generator paints it on white, so the white is trimmed and the circle drawn a
// hair inside the painted one, leaving no light fringe on a dark tab bar.
export const FAVICON_SIZE = 96;

async function faviconPng(size: number): Promise<Buffer> {
	const master = await readLfs('mascot/rezepte-mascot-favicon-original.jpg');
	const disc = await sharp(master).trim({ background: '#ffffff', threshold: 40 }).toBuffer();
	const r = size / 2;
	const mask = Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${r}" cy="${r}" r="${r * 0.97}"/></svg>`
	);
	return sharp(disc)
		.resize(size, size, { fit: 'cover' })
		.ensureAlpha()
		.composite([{ input: mask, blend: 'dest-in' }])
		.png()
		.toBuffer();
}

// favicon.svg wraps a WebP, like the lockups: one file every modern browser
// scales to its tab, at three times the 32px a sharp screen draws.
export function faviconSvg(webp: Buffer): string {
	const href = `data:image/webp;base64,${webp.toString('base64')}`;
	return svg(
		FAVICON_SIZE,
		FAVICON_SIZE,
		`<image width="${FAVICON_SIZE}" height="${FAVICON_SIZE}" href="${href}"/>`
	);
}

// favicon.ico, through @vite-pwa/assets-generator, which writes ICO files.
async function faviconIco(png: Buffer) {
	const plan = await instructions({
		imageResolver: async () => png,
		imageName: 'rezepte-favicon.png',
		preset: {
			transparent: { sizes: [], padding: 0, favicons: [[32, 'favicon.ico']] },
			maskable: { sizes: [] },
			apple: { sizes: [] }
		},
		faviconPreset: '2023',
		htmlLinks: { xhtml: false, includeId: false },
		basePath: '/',
		resolveSvgName: (name) => name
	});
	await generateAssets(plan, true, statics.pathname);
}

async function main() {
	const master = await readLfs('mascot/rezepte-mascot.png');
	const { width = 1, height = 1 } = await sharp(master).metadata();
	const aspect = width / height;
	const wordmark = await Bun.file(new URL('rezepte-wordmark.svg', lockups)).text();
	const word = parseWordmark(wordmark);

	await Bun.write(
		new URL('rezepte-lockup-horizontal.svg', lockups),
		horizontal(await embedded(master, aspect, 240), word)
	);
	await Bun.write(new URL('rezepte-mascot.webp', lockups), await webp(master, 144));
	await Bun.write(new URL('rezepte-kitchen.webp', lockups), await kitchen());
	for (const name of POSES) {
		await Bun.write(new URL(`rezepte-mascot-${name}.webp`, lockups), await pose(name));
	}
	for (const [name, master] of Object.entries(CUTOUTS)) {
		await Bun.write(new URL(`rezepte-mascot-${name}.webp`, lockups), await cutout(master));
	}

	const favicon = await faviconPng(FAVICON_SIZE * 2);
	const faviconWebp = await sharp(favicon)
		.resize(FAVICON_SIZE)
		.webp({ quality: 85, alphaQuality: 90, effort: 6 })
		.toBuffer();
	await Bun.write(new URL('favicon.svg', statics), faviconSvg(faviconWebp));
	await faviconIco(favicon);
	// The docs site's raster tab icon, for search results: a multiple of 48px.
	await Bun.write(
		new URL('rezepte-favicon-192.png', lockups),
		await sharp(await faviconPng(192))
			.png({ palette: true, quality: 92 })
			.toBuffer()
	);
	await Bun.write(new URL('apple-touch-icon.png', statics), await icon(master, 180, 0.84));
	await Bun.write(new URL('icon-192.png', statics), await icon(master, 192, 0.84));
	await Bun.write(new URL('icon-512.png', statics), await icon(master, 512, 0.84));
	await Bun.write(new URL('icon-maskable-512.png', statics), await icon(master, 512, 0.66));
	const { baseLocale, locales } = JSON.parse(
		readFileSync(new URL('../../service/internal/i18n/locales.json', import.meta.url), 'utf8')
	);
	await Bun.write(new URL('manifest.webmanifest', statics), manifest(baseLocale));
	for (const locale of locales.filter((l: string) => l !== baseLocale)) {
		await Bun.write(new URL(`manifest.${locale}.webmanifest`, statics), manifest(locale));
	}

	const preview = await socialPreview(master, aspect, wordmark, word);
	await Bun.write(new URL('og.png', statics), preview);
	await Bun.write(new URL('social-preview.png', brand), preview);
}

if (import.meta.main) await main();
