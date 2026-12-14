import type { ErrorCode } from '../src/lib/api/limits.gen';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import {
	expect,
	test,
	type APIResponse,
	type Browser,
	type Cookie,
	type Locator,
	type Page,
	type TestInfo
} from '@playwright/test';
import type { Editor } from '@tiptap/core';
// Type-only, so the relative hop into `src` is erased at runtime and the e2e
// suite still speaks the same contract as the app.
import type { Image, Recipe, RecipeInput } from '../src/lib/api/recipes';
import type { UserAccount } from '../src/lib/api/users';

/**
 * The password of every user this suite bootstraps: the username with `1234`
 * appended, the repository's rule for development credentials (see
 * docs/memory/content/conventions/dev-credentials.mdx). Derived rather than
 * written out, so no test has to invent one and none has to be looked up.
 */
export function devPassword(username: string): string {
	return `${username}1234`;
}

/** The replacement password where a test rotates one. Same rule, `5678`. */
export function devPasswordNext(username: string): string {
	return `${username}5678`;
}

/**
 * Pins the interface language for one browser context, so a test says which
 * language it is reading before it navigates rather than inheriting whatever
 * the browser or a previous account left behind. Writing the cookie directly
 * rather than clicking through settings keeps this out of the tests that are
 * not about language - `locale.test.ts` drives the real switch.
 */
export async function pinLocale(page: Page, locale: 'en' | 'de' = 'en'): Promise<void> {
	// The same origin playwright.config.ts hands the tests as baseURL. Read it
	// here rather than from page.url(), which is still about:blank before the
	// first navigation - and the cookie has to be in place before that.
	const base =
		process.env.E2E_BASE_URL ?? `http://localhost:${process.env.RZP_BACKEND_PORT ?? 8060}`;
	await page
		.context()
		.addCookies([{ name: 'PARAGLIDE_LOCALE', value: locale, url: new URL(base).origin }]);
}

/**
 * The worker's own `admin` session, signed in once and handed to every later
 * test of the worker (playwright.dev/docs/auth, "Authenticate once per
 * worker"). A worker is one process, so this is worker-scoped, and a worker
 * restarted after a failure signs in again. Every worker shares the instance
 * owner, so isolation comes from the tests: one that signs out, switches
 * users, writes admin's own state or sends a wrong password uses a user of
 * its own (`createFreshUser`, `loginFresh`). A sign-out missed anyway costs
 * only a sign-in: the cache is checked and healed on a 401.
 */
let adminCookies: Cookie[] | undefined;

/**
 * How long a sign-in asks again while the service answers 429 or 503, and
 * how often. The workers' first sign-ins of `admin` race the throttle (it
 * counts an attempt when it begins and locks a name at the fifth in flight),
 * and the first success unlocks it again, so the lock's Retry-After (30 s)
 * is ignored. A 503 is the password hasher's full queue.
 */
const SIGN_IN_INTERVALS = [250, 500, 1_000];
const SIGN_IN_BUDGET = 15_000;

/**
 * Signs `username` in with its development password, through the API, and
 * does not navigate: for a test whose next step is its own `page.goto`.
 * `page.request` shares the context's cookie jar, so the session cookie the
 * response sets signs the page in. Pins English first: `mise run e2e` starts
 * an instance with English as the default, so every account the suite creates
 * without naming a locale agrees with the pin (`locale.test.ts` is where
 * accounts say otherwise). A refusal other than 429 or 503 fails here, with
 * its status: a test about a refused sign-in uses `signInByForm`.
 *
 * `admin` in a context without a session reuses the worker's session; a
 * context that already holds one signs in for real, so the device's account
 * list grows as it would.
 */
export async function signIn(page: Page, username = 'admin'): Promise<void> {
	await pinLocale(page, 'en');
	const context = page.context();
	const fresh = !(await context.cookies()).some((c) => c.name.startsWith('rezepte_'));
	if (username === 'admin' && fresh && adminCookies) {
		await context.addCookies(adminCookies);
		const me = await page.request.get('/api/v1/auth/me');
		if (me.ok()) return;
		// A test before this one signed the worker's admin out.
		expect(me.status(), 'GET /api/v1/auth/me with the worker’s admin session').toBe(401);
		adminCookies = undefined;
		await context.clearCookies({ name: /^rezepte_/ });
	}
	let response: APIResponse | undefined;
	await expect(async () => {
		response = await page.request.post('/api/v1/auth/login', {
			data: { username, password: devPassword(username) }
		});
		expect([429, 503], 'the throttle race or a busy password hasher').not.toContain(
			response.status()
		);
	}).toPass({ intervals: SIGN_IN_INTERVALS, timeout: SIGN_IN_BUDGET });
	expect(
		response!.ok(),
		`POST /api/v1/auth/login as ${username}: ${response!.status()} ${await response!.text()}`
	).toBe(true);
	if (username === 'admin' && fresh)
		adminCookies = (await context.cookies()).filter((c) => c.name.startsWith('rezepte_'));
}

/**
 * Signs `username` in (`signIn`) and opens the overview, returning once
 * `main` renders, so a test does not repeat that.
 */
export async function login(page: Page, username = 'admin') {
	await signIn(page, username);
	await page.goto('/');
	await expect(page).toHaveURL('/');
	await page.getByRole('main').waitFor();
}

/**
 * Signs in through the form on /login with any password, for a test about the
 * form or a refusal; returns on the click, so the caller reads the outcome.
 * Never `admin`: a wrong attempt counts toward the name's lock, and every
 * worker shares that account and its session. Use a user of the test's own
 * (`createFreshUser`) or a name nobody has.
 */
export async function signInByForm(page: Page, username: string, password: string) {
	if (username === 'admin')
		throw new Error('signInByForm: a user of the test’s own, never the shared admin');
	await pinLocale(page, 'en');
	await page.goto('/login');
	await openLoginSheet(page);
	await page.getByLabel('Username').fill(username);
	await page.getByLabel('Password').fill(password);
	await page.getByRole('button', { name: 'Sign in' }).click();
}

/**
 * Signs whoever is in out and `username` in, by dropping the session cookie
 * and the device's account list: kept, the list would hand the one before
 * over, and a later sign-out would land on /switch instead of /login.
 */
export async function switchTo(page: Page, username = 'admin') {
	await page.context().clearCookies({ name: 'rezepte_session' });
	await page.context().clearCookies({ name: 'rezepte_accounts' });
	await login(page, username);
}

/**
 * Below `lg` the login opens on a cover with one "Sign in" button, and the
 * form waits in a sheet behind it. Raises the sheet; a no-op on desktop and
 * on URLs that start open (`?add=1`, `?username=`), where there is no cover.
 */
export async function openLoginSheet(page: Page) {
	const cover = page.locator('[data-auth-cover]');
	// Wait for the page to settle on one of its two states, or a cover that has
	// not mounted yet would be taken for its absence. Both are in the DOM on a
	// phone (the form waits hidden behind the cover), so only the shown one counts.
	await expect(cover.or(page.getByLabel('Username')).filter({ visible: true })).toHaveCount(1);
	// Retried until the field shows: right after a back navigation the page
	// change can still show the old page, so one look can miss a cover that
	// mounts a moment later, and the form then stays hidden behind it.
	await expect(async () => {
		// eslint-disable-next-line no-restricted-syntax -- one look per toPass attempt; the retry decides
		if (await cover.isVisible()) await cover.getByRole('button', { name: 'Sign in' }).click();
		// eslint-disable-next-line no-restricted-syntax -- the inner budget of a toPass retry, which retries past it
		await expect(page.getByLabel('Username', { exact: true })).toBeVisible({ timeout: 1000 });
	}).toPass();
}

/**
 * Signs out through the menu that holds "Settings" and "Sign out". The two
 * viewports build it differently - a Bits UI dropdown behind the avatar on
 * desktop, whose entries are `menuitem`s, and the bottom nav's "You" sheet
 * with a real button on phones, since the top bar is `md:` only - so the walk
 * depends on the project the test runs in. `locale` is the language the
 * signed-in account reads, for the one spec that signs a German account out.
 * Returns once the app has reached /login, so the session is gone by then.
 */
export async function signOut(
	page: Page,
	testInfo: TestInfo,
	locale: 'en' | 'de' = 'en'
): Promise<void> {
	const labels = {
		en: {
			nav: 'Main',
			you: 'You',
			accountMenu: 'Account menu',
			signOut: 'Sign out'
		},
		de: {
			nav: 'Hauptmenü',
			you: 'Du',
			accountMenu: 'Kontomenü',
			signOut: 'Abmelden'
		}
	}[locale];
	if (testInfo.project.name.startsWith('mobile')) {
		const nav = page.getByRole('navigation', { name: labels.nav });
		await nav.getByRole('button', { name: labels.you, exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: labels.signOut }).click();
	} else {
		await page.getByRole('button', { name: labels.accountMenu }).click();
		await page.getByRole('menuitem', { name: labels.signOut }).click();
	}
	// The app opens /login once the logout request has come back. Returning
	// on the click left that request out while the next `login` began, and a
	// test found itself on /login right after signing in.
	await page.waitForURL((url) => url.pathname === '/login');
}

/**
 * A token unique to one test, used to keep recipes apart: the whole suite
 * runs against a single binary with a single database, and the desktop and
 * mobile projects run at the same time, so every test titles and tags its
 * own recipes with one of these instead of assuming it is alone.
 *
 * Starts with `e2e` so it never collides with the nonsense terms tests search
 * for to reach the no-results state.
 */
export function uniqueToken(): string {
	return `e2e${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
}

const fixtures: Partial<Record<'en' | 'de', RecipeInput[]>> = {};

/**
 * Returns a copy of one of the recipes the service tests are seeded with
 * (`service/internal/recipe/testdata/recipes.<locale>.json`), so the e2e
 * suite exercises the same realistic data - ingredient groups and all.
 * English by default, like the rest of the suite; a test asks for `de` only
 * when German content is what it is about - umlauts, or German's long
 * compound words - and says so where it does.
 */
export function loadFixture(index: number, locale: 'en' | 'de' = 'en'): RecipeInput {
	const set = recipeSet(locale);
	const fixture = set[index];
	if (!fixture) {
		throw new Error(`no ${locale} recipe fixture at index ${index}`);
	}
	return structuredClone(fixture);
}

/** How many sample recipes `loadFixture` has in `locale`: the demo's set, which grows. */
export function fixtureCount(locale: 'en' | 'de' = 'en'): number {
	return recipeSet(locale).length;
}

function recipeSet(locale: 'en' | 'de'): RecipeInput[] {
	let set = fixtures[locale];
	if (set === undefined) {
		const file = new URL(
			`../../service/internal/recipe/testdata/recipes.${locale}.json`,
			import.meta.url
		);
		set = fixtures[locale] = JSON.parse(readFileSync(file, 'utf8')) as RecipeInput[];
	}
	return set;
}

/**
 * Creates a recipe straight through the API, reusing the session cookie the
 * page logged in with (`page.request` shares the browser context's cookie
 * jar). It sends no `Origin`: the server rejects only a mutating call whose
 * Origin names another host, and lets one without the header through.
 *
 * Use it to arrange state for a test; the editor flow itself is covered
 * through the UI.
 */
export async function createRecipe(page: Page, input: RecipeInput): Promise<Recipe> {
	const response = await page.request.post('/api/v1/recipes', {
		data: input
	});
	expect(
		response.ok(),
		`POST /api/v1/recipes failed: ${response.status()} ${await response.text()}`
	).toBeTruthy();
	return (await response.json()) as Recipe;
}

/** Stars a recipe through the API, as whoever `page` is signed in as. A
 * card shows its star only on a favorite, and never as a button. */
export async function starRecipe(page: Page, recipeId: string) {
	const response = await page.request.put(`/api/v1/recipes/${recipeId}/favorite`);
	expect(response.ok(), await response.text()).toBeTruthy();
}

/** Opens the recipe editor through whichever "new recipe" entry point the viewport shows. */
export async function openNewRecipe(page: Page) {
	const topBar = page.getByRole('link', { name: 'New recipe' });
	const bottomNav = page.getByRole('button', { name: 'New', exact: true });
	const write = page.getByRole('dialog').getByRole('button', { name: /^Write it yourself/ });
	await topBar.or(bottomNav).first().click();
	// The phone's "+" opens a sheet with two ways to a new recipe. An empty
	// overview's own "New recipe" link comes first in the page and goes
	// straight to the editor, while the bottom nav is still on screen - so
	// whether a sheet is coming is read from what happens, not from the nav:
	// the sheet's button or the editor's title field, whichever settles.
	const title = page.getByRole('textbox', { name: 'Title', exact: true });
	await expect(write.or(title)).toBeVisible();
	// eslint-disable-next-line no-restricted-syntax -- the assertion above settled which of the two shows
	if (await write.isVisible()) await write.click();
	await expect(page).toHaveURL(/\/recipes\/new$/);
	await expect(title).toBeVisible();
}

/** Opens the import dialog (desktop) or sheet (phone) through the viewport's own entry point. */
export async function openImport(page: Page) {
	const topBar = page.getByRole('banner').getByRole('button', { name: 'Import', exact: true });
	const bottomNav = page.getByRole('button', { name: 'New', exact: true });
	await topBar.or(bottomNav).first().click();
	// eslint-disable-next-line no-restricted-syntax -- the click above settled which of the two entry points the viewport has
	if (await bottomNav.isVisible()) {
		await page
			.getByRole('dialog')
			.getByRole('button', { name: /^Import/ })
			.click();
	}
	// The dialog opens only once its lazy form has loaded; a failed load closes
	// it again and leaves a toast, which the failure names.
	const dialog = page.getByRole('dialog', { name: 'Import recipe' });
	const failed = page.getByText('The import did not work. Please try again.');
	await expect(dialog.or(failed)).toBeVisible();
	await expect(failed, 'the import form failed to load (import_error toast)').toBeHidden({
		// eslint-disable-next-line no-restricted-syntax -- one look: the toast is either there now or never
		timeout: 1
	});
	await expect(dialog).toBeVisible();
}

/**
 * The overview's recipe cards, by their titles. Card titles are the only
 * level-3 headings inside `main` - the filter panel (a portaled dialog,
 * rendered outside `main`) has a level-3 heading per section under its
 * "Filters" level-2 title, so scoping to `main` is what keeps counting them
 * equivalent to counting the grid once that panel can be open at the same time.
 */
export const cards = (page: Page) => page.getByRole('main').getByRole('heading', { level: 3 });

/**
 * An ISO timestamp `days` before `now`, the instant the test pins the page
 * clock to (`page.clock.setFixedTime(now)`), so the page counts from it too.
 */
export const daysAgo = (days: number, now: Date) =>
	new Date(now.getTime() - days * 86_400_000).toISOString();

/**
 * Resolves after `n` animation frames inside the page: frame-bound, never
 * time-bound. Legal only after a signal that the action was handled (the
 * control's new state, an awaited response), before a negative check or a
 * measure of the settled page.
 */
export const frames = (page: Page, n = 2) =>
	page.evaluate(async (n) => {
		for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
	}, n);

/**
 * Answers whether single sign-on is on, so /login renders the same on a
 * laptop as on CI, where Dex runs and `oidc.test.ts` switches it while other
 * workers render the page: without `name` there is no "Continue with" button.
 * Call it before the first navigation to /login. A `page.route` stub: on
 * WebKit it needs service workers blocked, or the app's worker answers first.
 */
export async function stubOidc(page: Page, name?: string) {
	await page.route('**/api/v1/auth/oidc', (route) =>
		route.fulfill({ json: name ? { enabled: true, name } : { enabled: false } })
	);
}

// Assertion budgets above the config's default, each named after what is
// slow; never a number at the call site, never a budget below the default.
/** A mail through the service's queue into Mailpit. */
export const MAIL = 20_000;
/** A scan's reading of a page, OCR in the browser. */
export const OCR = 30_000;
/** A toast's own lifetime (Sonner's 4 s) and its exit, before it is gone. */
export const TOAST = 15_000;
/**
 * Drawing the share card into a PNG. Linux WebKit paints on the CPU and draws
 * the card once more per picture in it (modern-screenshot's Safari decode
 * fix): 0.7 to 5.4 s measured at one CPU, where Chromium takes under one.
 */
export const DRAW = 20_000;
/**
 * The overview's card glide, a view transition over every card near the
 * screen. Linux WebKit paints it on the CPU: 11 to 12 s measured at one CPU
 * for 24 cards, where macOS WebKit takes under one.
 */
export const GLIDE = 30_000;

/** The stored sign-in configuration, without the connection counts other specs change in parallel. */
export function configured({ source, issuer, clientId, secretSet, name }: Record<string, unknown>) {
	return { source, issuer, clientId, secretSet, name };
}

/**
 * Skips a test whose test service (Mailpit, Dex) is not running, but fails it
 * on CI: the e2e job starts every service, so a missing one there is a broken
 * job, not a choice to make.
 */
export function requireService(running: boolean, what: string): void {
	if (running) return;
	if (process.env.CI)
		throw new Error(`${what} is not running; the CI e2e job starts it as a service`);
	test.skip(true, `${what} is not running`);
}

/** Whether the test runs on a phone project (mobile, or WebKit's iPhone). */
export const isPhone = (testInfo: TestInfo) => Boolean(testInfo.project.use.isMobile);

/**
 * The room, in px, beside an AI glow before the nearest box that clips it
 * (a dialog's scroll area), on its narrower side. The halo needs about 34px
 * to fade out before that edge, as the scan's stage leaves it.
 */
export const haloRoom = (glow: Locator) =>
	glow.evaluate((g) => {
		const r = g.getBoundingClientRect();
		for (let e = g.parentElement; e; e = e.parentElement) {
			const css = getComputedStyle(e);
			if (css.overflowX === 'visible' && css.overflowY === 'visible') continue;
			const b = e.getBoundingClientRect();
			return Math.min(r.left - b.left, b.right - r.right);
		}
		return Infinity;
	});

/** Opens the account menu (desktop) or the You sheet (phone); returns its surface. */
export async function openAccountMenu(page: Page, phone: boolean): Promise<Locator> {
	if (phone) {
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('button', { name: 'You', exact: true })
			.click();
		return page.getByRole('dialog');
	}
	await page.getByRole('button', { name: 'Account menu' }).click();
	return page.getByRole('menu');
}

/** Takes the Web Share API away, so the page falls back to its download path. */
export async function noShareSheet(page: Page) {
	await page.addInitScript(() => {
		Object.defineProperty(Navigator.prototype, 'canShare', { value: undefined });
		Object.defineProperty(Navigator.prototype, 'share', { value: undefined });
	});
}

/** A browser context of its own, signed in as name. */
export async function signedInAs(browser: Browser, name: string) {
	const context = await browser.newContext();
	const page = await context.newPage();
	await login(page, name);
	return { context, page };
}

/** The overview's search field - a combobox, since it suggests tags. */
export function searchField(page: Page) {
	return page.getByRole('combobox', { name: 'Search recipes' });
}

/**
 * Types into the overview's search field and submits it with Enter, which
 * searches at once instead of after the debounce and closes the tag
 * suggestions that would otherwise lie over the grid.
 */
export async function search(page: Page, term: string) {
	const field = searchField(page);
	await field.fill(term);
	await field.press('Enter');
	await expect(field).toHaveValue(term);
	await expect(page.getByRole('listbox', { name: 'Suggestions' })).toHaveCount(0);
}

/**
 * Records every `print()` in the top window as `page` or `frame`. A PDF
 * frame runs it only in a Chromium with its PDF viewer: the `chromium`
 * channel, not the default headless shell, which downloads the PDF instead.
 */
export async function observePrints(page: Page) {
	await page.addInitScript(() => {
		const top = window.top as unknown as { prints?: string[] };
		window.print = () => {
			(top.prints ??= []).push(window === window.top ? 'page' : 'frame');
		};
	});
}

export const prints = (page: Page) =>
	page.evaluate(() => (window as unknown as { prints?: string[] }).prints ?? []);

/** Opens the detail page's "..." menu - the only entry point both viewports share. */
export async function openRecipeMenu(page: Page) {
	await page.getByRole('button', { name: 'More actions' }).click();
	await expect(page.getByRole('menu')).toBeVisible();
}

/**
 * Opens the pass-on sheet on its Link tab. A phone (below 768px) opens it
 * from "Share", where its primary is "Share link" with a share sheet and
 * "Copy link" without one; from 768px it is the dialog behind "Pass on",
 * whose primary is "Copy link".
 */
export async function openLinkTab(page: Page): Promise<Locator> {
	const phone = (page.viewportSize()?.width ?? 1280) < 768;
	await page.getByRole('button', { name: phone ? 'Share' : 'Pass on', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Pass on recipe' });
	await sheet.getByRole('radio', { name: 'Link', exact: true }).click();
	return sheet;
}

/**
 * A valid RGB PNG, 64×64 unless told otherwise, built in-process (signature,
 * IHDR, one deflated IDAT, IEND), so the suite needs no binary fixtures.
 * `tint` picks the color so two uploads are distinguishable in a screenshot.
 *
 * 64 px is deliberate: the service rejects anything smaller than 64 px on
 * either side (`image.minSide`), so this is the cheapest picture it accepts.
 */
export function tinyPng(
	tint: [number, number, number] = [200, 120, 40],
	width = 64,
	height = 64
): Buffer {
	const raw = Buffer.alloc(height * (1 + width * 3));
	for (let y = 0; y < height; y++) {
		const row = y * (1 + width * 3);
		raw[row] = 0; // filter: none
		for (let x = 0; x < width; x++) {
			raw.set(tint, row + 1 + x * 3);
		}
	}
	const chunk = (type: string, data: Buffer) => {
		const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const out = Buffer.alloc(8 + data.length + 4);
		out.writeUInt32BE(data.length, 0);
		typeAndData.copy(out, 4);
		out.writeUInt32BE(crc32(typeAndData), 8 + data.length);
		return out;
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr.set([8, 2, 0, 0, 0], 8); // depth 8, RGB, deflate, filter 0, no interlace
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(raw)),
		chunk('IEND', Buffer.alloc(0))
	]);
}

// CRC-32 (IEEE) as PNG requires; small enough to inline rather than pull a
// dependency or lean on node:zlib's crc32, which older Node versions lack.
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) {
		c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	}
	return c >>> 0;
});

function crc32(data: Buffer): number {
	let crc = 0xffffffff;
	for (const byte of data) {
		crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** Makes one of a recipe's images its cover, through the API with the page's session. */
export async function setCover(page: Page, recipeId: string, imageId: string): Promise<void> {
	const response = await page.request.put(`/api/v1/recipes/${recipeId}/cover`, {
		data: { imageId }
	});
	expect(
		response.ok(),
		`PUT /api/v1/recipes/${recipeId}/cover failed: ${response.status()} ${await response.text()}`
	).toBeTruthy();
}

/** Uploads a PNG through the API with the page's session (multipart, part "file"). */
export async function uploadImage(page: Page, recipeId: string, png: Buffer): Promise<Image> {
	const response = await page.request.post(`/api/v1/recipes/${recipeId}/images`, {
		multipart: { file: { name: 'photo.png', mimeType: 'image/png', buffer: png } }
	});
	expect(
		response.ok(),
		`POST /api/v1/recipes/${recipeId}/images failed: ${response.status()} ${await response.text()}`
	).toBeTruthy();
	return (await response.json()) as Image;
}

/**
 * Creates a user through the API as whoever `page` is logged in as (an
 * admin). `locale` defaults to the instance's own default, English, which
 * is what the login pin expects; locale.test.ts is the one caller that names
 * it explicitly, to bootstrap a German account.
 */
export async function createUser(
	page: Page,
	input: {
		username: string;
		password?: string;
		role: 'admin' | 'user';
		locale?: 'en' | 'de';
		email?: string;
		displayName?: string;
		color?: string;
	}
): Promise<UserAccount> {
	const response = await page.request.post('/api/v1/users', {
		data: { ...input, password: input.password ?? devPassword(input.username) }
	});
	expect(
		response.ok(),
		`POST /api/v1/users failed: ${response.status()} ${await response.text()}`
	).toBeTruthy();
	return (await response.json()) as UserAccount;
}

/**
 * Changes instance settings through the API, as the signed-in owner. The
 * suite shares one instance, so a test that switches one on switches it off
 * again.
 */
export async function patchSettings(page: Page, data: Record<string, unknown>): Promise<void> {
	const response = await page.request.patch('/api/v1/settings', { data });
	expect(
		response.ok(),
		`PATCH /api/v1/settings failed: ${response.status()} ${await response.text()}`
	).toBeTruthy();
}

/** Switches link previews, with how long a preview link lasts. */
export async function setLinkPreviews(
	page: Page,
	on: boolean,
	minutes: 15 | 60 | 1440 = 15
): Promise<void> {
	await patchSettings(page, { linkPreviews: on, linkPreviewMinutes: minutes });
}

/**
 * Switches public sharing. `null` for either lifetime means no maximum /
 * permanent by default, matching the settings API.
 */
export async function setPublicShares(
	page: Page,
	on: boolean,
	defaultDays: 1 | 7 | 30 | 365 | null = null,
	maxDays: 1 | 7 | 30 | 365 | null = null
): Promise<void> {
	await patchSettings(page, {
		publicShares: on,
		publicShareDefaultDays: defaultDays,
		publicShareMaxDays: maxDays
	});
}

/** A public link, as `POST /recipes/{id}/public-share` hands it out. */
export type PublicShare = {
	id: string;
	recipe: { id: string; slug: string; title: string };
	path: string;
	createdAt: string;
	expiresAt: string | null;
	status: string;
};

/**
 * Opens a public link to a recipe through the API, as the signed-in owner.
 * `days` follows the API: 1, 7, 30 or 365, `null` (the default) for
 * permanent.
 */
export async function createPublicShare(
	page: Page,
	recipeId: string,
	days: 1 | 7 | 30 | 365 | null = null
): Promise<PublicShare> {
	const response = await page.request.post(`/api/v1/recipes/${recipeId}/public-share`, {
		data: { days }
	});
	expect(
		response.ok(),
		`POST /api/v1/recipes/${recipeId}/public-share failed: ${response.status()} ${await response.text()}`
	).toBeTruthy();
	return (await response.json()) as PublicShare;
}

/** Writes a comment on a recipe through the API, as the signed-in person. */
export async function addDiaryEntry(page: Page, recipeId: string, body: string): Promise<void> {
	const response = await page.request.post(`/api/v1/recipes/${recipeId}/comments`, {
		data: { body }
	});
	expect(
		response.status(),
		`POST /api/v1/recipes/${recipeId}/comments: ${await response.text()}`
	).toBe(201);
}

/** Writes a comment with one photo through the API; returns the photo's id. */
export async function addDiaryPhoto(
	page: Page,
	recipeId: string,
	body: string,
	png: Buffer
): Promise<string> {
	const up = await page.request.post(`/api/v1/recipes/${recipeId}/comment-images`, {
		multipart: { file: { name: 'photo.png', mimeType: 'image/png', buffer: png } }
	});
	expect(up.status(), `POST comment-images: ${await up.text()}`).toBe(201);
	const { id } = (await up.json()) as { id: string };
	const response = await page.request.post(`/api/v1/recipes/${recipeId}/comments`, {
		data: { body, imageIds: [id] }
	});
	expect(response.status(), `POST comments: ${await response.text()}`).toBe(201);
	return id;
}

/**
 * Allows or withdraws a person's right to create public links, through the
 * API as the signed-in admin. Withdrawing pauses their existing links -
 * see the share validity rules.
 */
export async function setCanSharePublicly(page: Page, userId: string, on: boolean): Promise<void> {
	const response = await page.request.patch(`/api/v1/users/${userId}`, {
		data: { canSharePublicly: on }
	});
	expect(
		response.ok(),
		`PATCH /api/v1/users/${userId} failed: ${response.status()} ${await response.text()}`
	).toBeTruthy();
}

/** Sets the signed-in account's picture through the API (centered crop). */
export async function setOwnAvatarViaApi(page: Page, png: Buffer): Promise<string> {
	const response = await page.request.put('/api/v1/auth/me/avatar', {
		multipart: { file: { name: 'me.png', mimeType: 'image/png', buffer: png } }
	});
	expect(response.ok(), `PUT /api/v1/auth/me/avatar failed: ${response.status()}`).toBeTruthy();
	return ((await response.json()) as { avatarId: string }).avatarId;
}

/**
 * Selects `word` in a step field, or puts the caret in front of it.
 *
 * The selection goes through the editor, not through the DOM selection: the
 * editor reads a DOM selection only on the `selectionchange` event that follows
 * it, and a key pressed before that event is handled at the old selection -
 * where the click landed. Under a loaded full run that window is wide enough to
 * hit. The word's text node is searched for, because a linked word sits in its
 * own decoration span.
 */
export async function selectInStep(step: Locator, word: string, what: 'word' | 'caret') {
	// A tap on a field that already has focus moves the caret to where it
	// landed, and on a phone that can arrive after the selection set below.
	if (!(await step.evaluate((field) => field.contains(document.activeElement)))) await step.click();
	await step.evaluate(
		(field, [wanted, what]) => {
			const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
			let text: Node | null = walker.nextNode();
			while (text && !text.textContent?.includes(wanted)) text = walker.nextNode();
			const at = text?.textContent?.indexOf(wanted) ?? -1;
			if (!text || at < 0) throw new Error(`"${wanted}" is not in the step`);
			const { editor } = field as HTMLElement & { editor: Editor };
			const from = editor.view.posAtDOM(text, at);
			const to = what === 'word' ? from + wanted.length : from;
			editor.chain().focus().setTextSelection({ from, to }).run();
		},
		[word, what] as const
	);
}

/**
 * Whether the step editor has the phone's layout: below `md` a marked word's
 * card is a bottom sheet that a tap opens, never a card at the caret.
 */
export async function phoneLayout(page: Page): Promise<boolean> {
	return page.evaluate(() => !matchMedia('(min-width: 48rem)').matches);
}

/** Two layout measurements agree within 2px; `what` names them in a failure. */
export function near(a: number, b: number, what: string) {
	expect(Math.abs(a - b), `${what}: ${a} vs ${b}`).toBeLessThanOrEqual(2);
}

/**
 * The edges of the recipe page's parts as laid out now: the desktop photo
 * column (`cover`, its bottom the thumbnail row's, the photo's or the drawn
 * cover's) and the photo itself (`photo`), the facts card with its plan row,
 * the ingredients and the method. A part not on screen is `null`; `band` says whether the
 * phone's photo band shows, with a photo or its placeholder.
 */
export async function recipeEdges(page: Page) {
	return page.evaluate(() => {
		const edges = (el: Element | null | undefined) => {
			if (!el) return null;
			const { left, right, top, bottom } = el.getBoundingClientRect();
			return { left, right, top, bottom };
		};
		const shown = (selector: string) =>
			[...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.offsetParent !== null);
		const section = (name: string) =>
			[...document.querySelectorAll('main h2')]
				.find((h) => h.textContent?.trim() === name)
				?.closest('section');
		const gallery = shown('[data-recipe-cover]')?.firstElementChild;
		// The drawn cover is the cover itself, no gallery with a thumbnail row.
		const last = gallery?.matches('[data-cover]') ? gallery : gallery?.lastElementChild;
		return {
			cover: gallery ? { ...edges(gallery)!, bottom: edges(last)!.bottom } : null,
			photo: edges(gallery?.querySelector('[data-cover]')),
			band: shown('[data-recipe-band]') !== undefined,
			card: edges(shown('[data-testid="recipe-facts"]')),
			ingredients: edges(section('Ingredients')),
			method: edges(section('Method')),
			scrollWidth: document.documentElement.scrollWidth
		};
	});
}

/**
 * Opens the card of the marked `word` in `step` the way the layout does: a
 * tap on a phone, which gets a sheet (a dialog), elsewhere the caret put
 * strictly inside the word at `inside`, which gets a card (a group). Returns
 * the card, found by its accessible `name`.
 */
export async function openWordCard(
	page: Page,
	step: Locator,
	word: string,
	inside: string,
	name: string
): Promise<Locator> {
	if (await phoneLayout(page)) {
		await step.locator(`[data-ref-word="${word}"]`).tap();
		return page.getByRole('dialog', { name });
	}
	await selectInStep(step, inside, 'caret');
	return page.getByRole('group', { name });
}

/**
 * Clicks `trigger` and returns the dialog called `name` once focus sits inside
 * it. Bits UI focuses a dialog's first field a frame after it opens, and
 * `fill` focuses, then types: a fill of a later field that frame lands in
 * would type into the first one. Open every dialog a test types into here.
 */
export async function openDialog(
	page: Page,
	trigger: Locator,
	name?: string | RegExp
): Promise<Locator> {
	await trigger.click();
	const dialog = page.getByRole('dialog', name === undefined ? {} : { name });
	await expect(dialog).toBeVisible();
	await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	return dialog;
}

/** Opens a person's page from their card in the people list: the card is one link. */
export async function openFromPeopleList(row: Locator): Promise<void> {
	await row.getByRole('link').click();
}

/**
 * The open phone sheet's dim leaves `subject` lit: its hole (the overlay's
 * clip path, after the outer rectangle) stands `margin` clear of the subject
 * and of its `data-spotlight-with` elements, except where the bars pinned to
 * the top (`data-covers-top`) cut it, and never reaches into those bars.
 * Polled, as the page scrolls smoothly under the sheet; the result names
 * every edge that is off.
 */
export async function expectSpotlight(subject: Locator, margin = 8) {
	await expect
		.poll(() =>
			subject.evaluate((element, margin) => {
				const overlay = document.querySelector('[data-dialog-overlay]');
				if (!overlay) return ['no overlay'];
				const hole = getComputedStyle(overlay).clipPath.split('Z')[1] ?? '';
				const tokens = hole.match(/[MHVA]|-?[\d.]+(?:e[-+]?\d+)?/g) ?? [];
				const xs: number[] = [];
				const ys: number[] = [];
				for (let i = 0; i < tokens.length; i++) {
					const take = () => Number(tokens[++i]);
					if (tokens[i] === 'H') xs.push(take());
					else if (tokens[i] === 'V') ys.push(take());
					else if (tokens[i] === 'M' || tokens[i] === 'A') {
						// An arc's radii, rotation and flags come before its end point.
						if (tokens[i] === 'A') i += 5;
						xs.push(take());
						ys.push(take());
					}
				}
				if (xs.length === 0) return ['no hole'];
				const scope = element.closest('[data-spotlight-scope]');
				const boxes = [element, ...(scope?.querySelectorAll('[data-spotlight-with]') ?? [])].map(
					(part) => part.getBoundingClientRect()
				);
				const lit = {
					left: Math.min(...boxes.map((box) => box.left)),
					top: Math.min(...boxes.map((box) => box.top)),
					right: Math.max(...boxes.map((box) => box.right)),
					bottom: Math.max(...boxes.map((box) => box.bottom))
				};
				// The same rule as `coveredTop` in BottomSheet.svelte: a bar's `data-covers-top`
				// caps it in rem, and only bars pinned one below the other count.
				const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
				const bars = [...document.querySelectorAll<HTMLElement>('[data-covers-top]')]
					.map((bar) => {
						const box = bar.getBoundingClientRect();
						const cap = parseFloat(bar.dataset.coversTop ?? '') * rem;
						return { top: box.top, bottom: cap ? Math.min(box.bottom, box.top + cap) : box.bottom };
					})
					.filter((box) => box.bottom > box.top)
					.sort((a, b) => a.top - b.top);
				let covered = 0;
				for (const box of bars) if (box.top <= covered + 1) covered = Math.max(covered, box.bottom);
				const off: string[] = [];
				if (Math.min(...ys) < covered - 0.5) off.push('hole reaches into the top bar');
				if (Math.min(...ys) > Math.max(lit.top - margin, covered) + 0.5) off.push('top');
				if (Math.max(...ys) < lit.bottom + margin - 0.5) off.push('bottom');
				if (Math.min(...xs) > lit.left - margin + 0.5) off.push('left');
				if (Math.max(...xs) < lit.right + margin - 0.5) off.push('right');
				return off;
			}, margin)
		)
		.toEqual([]);
}

/**
 * One entry of a problem body a spec fakes. The type keeps a faked code one
 * the API can send, so a spec cannot pass on a refusal that does not exist.
 */
export type Refusal = {
	location: string;
	code: ErrorCode;
	limit?: number;
	line?: number;
	message?: string;
	/** A page's own text, sent with `no_recipe`. */
	pageText?: string;
};

/**
 * Creates a person of the test's own, as `admin` through the API, and leaves
 * the context signed out; returns the username. For a test that signs out,
 * switches users, writes the account's own state or sends a wrong password.
 */
export async function createFreshUser(page: Page): Promise<string> {
	const username = `fresh${uniqueToken()}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username, role: 'user' });
	await page.context().clearCookies();
	return username;
}

/** Signs a person of the test's own in (`createFreshUser`); returns the username. */
export async function loginFresh(page: Page): Promise<string> {
	const username = await createFreshUser(page);
	await login(page, username);
	return username;
}

/** The id of the signed-in person's own plan. */
export async function personalPlanId(page: Page): Promise<string> {
	const overview = (await (await page.request.get('/api/v1/meal-plans')).json()) as {
		plans: { id: string; personal: boolean }[];
	};
	return overview.plans.find((p) => p.personal)!.id;
}

export const historyLength = (page: Page) => page.evaluate(() => history.length);

/**
 * A dialog's foot as [first content under the hairline, buttons over the
 * card's edge, hairline inset left, right]: [20, 20, 0, 0] in every dialog
 * and sheet ([Dialog footers](/architecture/design-dialog-footers)).
 * `button` names one of the foot's buttons; the hairline is the first
 * bordered box above its row, and a fade laid over the line (absolute) is
 * not content.
 */
export function footGaps(dialog: Locator, button: string) {
	return dialog.evaluate((box, name) => {
		const target = [...box.querySelectorAll('button')].find(
			(b) => b.textContent?.trim() === name && b.offsetParent
		)!;
		let line: Element | null = target.parentElement;
		while (line && parseFloat(getComputedStyle(line).borderTopWidth) === 0)
			line = line.parentElement;
		const first = [...line!.children].find(
			(e) => getComputedStyle(e).position !== 'absolute' && e.getBoundingClientRect().height > 0
		)!;
		const [c, b, l, f] = [box, target, line!, first].map((e) => e.getBoundingClientRect());
		return [
			Math.round(f.top - l.top - 1),
			Math.round(c.bottom - b.bottom),
			Math.round(l.left - c.left),
			Math.round(c.right - l.right)
		];
	}, button);
}

/** How many columns the overview's cards fill, once they stopped moving. */
export async function columnCount(page: Page) {
	let last = '';
	await expect
		.poll(async () => {
			const now = JSON.stringify(
				await page
					.getByRole('main')
					.getByRole('article')
					.evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().left))
			);
			const same = now === last;
			last = now;
			return same;
		})
		.toBe(true);
	return new Set(JSON.parse(last) as number[]).size;
}

/** The editor's photo tiles, in their order. */
export const tiles = (page: Page) => page.locator('#editor-section-images li[data-sortable-key]');
