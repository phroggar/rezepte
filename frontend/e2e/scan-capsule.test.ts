import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import type { ScanJob } from '../src/lib/api/scan';
import {
	createRecipe,
	createUser,
	loadFixture,
	login,
	switchTo,
	tinyPng,
	uniqueToken
} from './helpers';
import {
	capsule,
	scansStream,
	dialog,
	editorPhotos,
	expectEditor,
	gemma,
	only,
	openRecipe,
	qwen,
	stubAi
} from './scan-helpers';

// The scan capsule: a member's background scan on every page. The scan
// endpoints are stubbed; the elapsed clock runs on a paused page clock.

// WebKit's service worker answers past `page.route`, so the stubs would miss.
test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 90_000 });

const FIXTURES = join(import.meta.dirname, 'fixtures', 'scan');
const ANSWER = readFileSync(join(FIXTURES, 'answer.sse'), 'utf8');
const FAILED = 'event: error\ndata: {"reason":"no-recipe-in-text"}\n\n';
/** Portrait, then landscape: the editor's order tells them apart. */
const PHOTOS = [readFileSync(join(FIXTURES, 'page.jpg')), tinyPng([240, 236, 228], 300, 200)];
const NOW = new Date('2026-12-02T10:00:00Z').getTime();

function job(state: ScanJob['state'], over: Partial<ScanJob> = {}): ScanJob {
	return {
		id: `job-${state}`,
		state,
		title: state === 'failed' ? '' : 'Omas Apfelkuchen',
		startedAt: new Date(NOW - 221_000).toISOString(),
		finishedAt: state === 'running' ? null : new Date(NOW - 10_000).toISOString(),
		reason: state === 'failed' ? 'no-recipe-in-text' : null,
		photos: 2,
		mode: 'photo',
		model: gemma,
		regions: [null, null],
		...over
	};
}

/**
 * The member's jobs, each watch answered with `events` (or held), the
 * photos served in order; records the DELETEs and drops the job.
 */
async function stubJobs(
	page: Page,
	jobs: ScanJob[],
	events: string | 'hold' | ((id: string) => string | 'hold') = ANSWER
) {
	const seen = { deletes: [] as string[], held: [] as Route[], starts: [] as string[] };
	await page.route(/\/api\/v1\/recipe-drafts\/scans(\/|$|\?)/, async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		const id = path.split('/scans/')[1]?.split('/')[0];
		if (request.method() === 'DELETE') {
			seen.deletes.push(id);
			jobs.splice(
				jobs.findIndex((j) => j.id === id),
				1
			);
			return route.fulfill({ status: 204 });
		}
		if (path.endsWith('/seen')) return route.fulfill({ status: 204 });
		if (path.endsWith('/scans/events')) {
			const own = jobs.some((j) => j.state === 'running') ? 'own' : 'free';
			return route.fulfill(scansStream({ photo: own, text: own }, jobs));
		}
		if (path.endsWith('/events')) {
			const answer = typeof events === 'function' ? events(id) : events;
			if (answer === 'hold') return void seen.held.push(route);
			return route.fulfill({ contentType: 'text/event-stream', body: answer });
		}
		if (request.method() === 'POST') {
			seen.starts.push(request.postDataBuffer()?.toString('latin1') ?? '');
			return route.fulfill({ status: 202, json: { id: 'job-new' } });
		}
		const photo = path.match(/\/photos\/(\d)$/);
		if (photo) {
			const n = Number(photo[1]);
			return route.fulfill({ contentType: n ? 'image/png' : 'image/jpeg', body: PHOTOS[n] });
		}
		return route.fulfill({ json: jobs });
	});
	return seen;
}

/** A text and an image model, so both modes are offered. */
const both = { text: qwen, image: gemma };

async function phone(page: Page) {
	if (test.info().project.name !== 'desktop') {
		await page.setViewportSize({ width: 360, height: 780 });
	}
}

/** The job's two photos in the editor, in their order. */
async function expectJobEditor(page: Page) {
	await expectEditor(page, 'Omas Apfelkuchen', 2);
	const wide = (n: number) =>
		editorPhotos(page)
			.nth(n)
			.locator('img')
			.evaluate((img: HTMLImageElement) => img.naturalWidth > img.naturalHeight);
	await expect.poll(() => wide(0)).toBe(false);
	await expect.poll(() => wide(1)).toBe(true);
}

async function box(locator: Locator) {
	const b = await locator.boundingBox();
	expect(b).not.toBeNull();
	return b!;
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

test('a running scan shows its clock on a recipe page and the overview, and leads back to it', async ({
	page
}) => {
	only('desktop', 'mobile', 'webkit');
	await phone(page);
	await stubAi(page, both);
	const recipe = await createRecipe(page, loadFixture(0));
	const seen = await stubJobs(page, [job('running')], 'hold');
	await page.clock.install({ time: NOW - 5_000 });
	await page.clock.pauseAt(NOW);
	await page.goto(`/recipes/${recipe.slug}`);
	const c = capsule(page);
	await expect(c).toHaveAttribute('data-scan-capsule', 'running');
	await expect(c.getByRole('button')).toContainText('3:41');
	await expect(c.getByRole('button')).toContainText('Omas Apfelkuchen');
	await expect(c.getByRole('button')).toContainText('being written');
	await page.clock.runFor(2000);
	await expect(c.getByRole('button')).toContainText('3:43');

	await page.goto('/');
	await expect(c).toBeVisible();
	// The fly-in runs on the page's clock.
	await page.clock.resume();
	if (test.info().project.name !== 'desktop') {
		// Above the phone's nav, not on it.
		const nav = page.getByRole('navigation').last();
		await expect
			.poll(async () => (await box(nav)).y - (await box(c)).y - (await box(c)).height)
			.toBeGreaterThanOrEqual(0);
	}
	await c.getByRole('button').click();
	const d = dialog(page);
	await expect(d).toBeVisible();
	await expect.poll(() => seen.held.length, { timeout: 30_000 }).toBe(1);
	await expect(d.getByRole('img', { name: 'Page 1' })).toBeVisible();
	// The job says its mode, so the chip names the model it went to.
	await expect(d.getByText('Gemma').first()).toBeVisible();
	await expect(c).toBeHidden();
	await seen.held[0].fulfill({ contentType: 'text/event-stream', body: ANSWER });
	await openRecipe(page);
	await expectJobEditor(page);
	await expect.poll(() => seen.deletes).toEqual(['job-running']);
});

test('a scan started on another device shows in the capsule and ends there, without a reload', async ({
	page
}) => {
	only('desktop', 'mobile');
	await phone(page);
	await stubAi(page, both);
	const jobs: ScanJob[] = [];
	await stubJobs(page, jobs, 'hold');
	await page.goto('/');
	const c = capsule(page);
	await expect(c).toHaveCount(0);
	// The scans stream brings the other device's start, then its end.
	jobs.push(job('running'));
	await expect(c).toHaveAttribute('data-scan-capsule', 'running');
	jobs[0] = job('done', { id: 'job-running' });
	await expect(c).toHaveAttribute('data-scan-capsule', 'done');
});

test('a long title stays inside the viewport, running and done', async ({ page }) => {
	only('desktop', 'mobile');
	await phone(page);
	await stubAi(page, both);
	const title =
		'Omas allerbester gedeckter Apfelkuchen mit Zimtstreuseln, Mandelblättchen und Vanillesoße vom Blech';
	const jobs = [job('running', { title })];
	await stubJobs(page, jobs, 'hold');
	await page.goto('/');
	const c = capsule(page);
	// The chevron is the row's last thing: in view, nothing ran past the edge.
	const chevron = c.getByRole('button').locator('svg').last();
	await expect(c).toHaveAttribute('data-scan-capsule', 'running');
	await expect(chevron).toBeInViewport({ ratio: 1 });
	jobs[0] = job('done', { id: 'job-running', title });
	await expect(c).toHaveAttribute('data-scan-capsule', 'done');
	await expect(c.getByText('View')).toBeInViewport({ ratio: 1 });
	await expect(chevron).toBeInViewport({ ratio: 1 });
});

test('a done scan opens the editor with its photos and is discarded once', async ({ page }) => {
	only('desktop', 'mobile', 'webkit');
	await phone(page);
	const seen = await stubJobs(page, [job('done')]);
	await page.goto('/');
	const c = capsule(page);
	await expect(c).toHaveAttribute('data-scan-capsule', 'done');
	await expect(c.getByRole('button')).toContainText('Recipe written');
	await expect(c.getByRole('button')).toContainText('View');
	await c.getByRole('button').click();
	await openRecipe(page);
	await expectJobEditor(page);
	// Discarded by the editor, once it has the draft.
	await expect.poll(() => seen.deletes).toEqual(['job-done']);
	await expect(c).toBeHidden();
});

test('an editor that keeps its unsaved recipe leaves the done scan in the capsule', async ({
	page
}) => {
	only('desktop', 'mobile');
	await phone(page);
	const seen = await stubJobs(page, [job('done')]);
	await page.goto('/recipes/new');
	const title = page.getByRole('textbox', { name: 'Title', exact: true });
	await title.fill('My own recipe');
	// A phone hides the capsule while a field has the keyboard.
	await title.blur();
	const c = capsule(page);
	const guard = page.getByRole('dialog', { name: 'Discard changes?' });

	// "Open recipe" asks first; kept, the editor is as it was and the scan
	// is neither taken nor lost.
	await c.getByRole('button').click();
	await openRecipe(page);
	await guard.getByRole('button', { name: 'Cancel' }).click();
	await expect(guard).toHaveCount(0);
	await expect(title).toHaveValue('My own recipe');
	await expect(c).toHaveAttribute('data-scan-capsule', 'done');
	expect(seen.deletes).toEqual([]);

	// Opened again and the editor's recipe discarded, the scan arrives and goes.
	await c.getByRole('button').click();
	await openRecipe(page);
	await guard.getByRole('button', { name: 'Discard' }).click();
	await expectJobEditor(page);
	await expect.poll(() => seen.deletes).toEqual(['job-done']);
	await expect(c).toBeHidden();
});

test('a done scan opens though the AI models could not be read', async ({ page }) => {
	only('desktop');
	await page.route('**/api/v1/settings', (route) => route.abort());
	await stubJobs(page, [job('done')]);
	await page.goto('/');
	await capsule(page).getByRole('button').click();
	await openRecipe(page);
	await expectJobEditor(page);
});

/** The failed job's pages are tiles on the photo side again, the job discarded once. */
async function expectTiles(page: Page, seen: { deletes: string[] }) {
	const d = dialog(page);
	await expect(d.getByRole('img', { name: /^Page \d$/ })).toHaveCount(2, { timeout: 30_000 });
	await expect.poll(() => seen.deletes).toEqual(['job-failed']);
	await expect(d.getByRole('radio', { name: /The photo/ })).toBeChecked();
}

test("a failed scan's photos come back as pages to try again in the other mode", async ({
	page
}) => {
	only('desktop', 'mobile', 'webkit');
	await phone(page);
	await stubAi(page, both);
	// The new scan is held, to cancel it.
	const seen = await stubJobs(page, [job('failed')], (id) => (id === 'job-new' ? 'hold' : FAILED));
	await page.goto('/');
	const c = capsule(page);
	await expect(c).toHaveAttribute('data-scan-capsule', 'failed');
	await expect(c.getByRole('button')).toContainText('Scan failed');
	await expect(c.getByRole('button')).toContainText('2 photos');
	await c.getByRole('button', { name: /Scan failed/ }).click();
	await expectTiles(page, seen);
	await expect(c).toBeHidden();

	// The other mode: a new scan of the same two pages.
	const d = dialog(page);
	await d.getByRole('radio', { name: /Only the text/ }).click();
	await d.getByRole('button', { name: 'Scan', exact: true }).click();
	await expect.poll(() => seen.starts.length, { timeout: 60_000 }).toBe(1);
	expect(seen.starts[0]).toMatch(/name="mode"\s+text/);
	expect(seen.starts[0].match(/name="photo"/g)).toHaveLength(2);
	// Canceled, it leaves the pages, not an empty picker.
	await expect.poll(() => seen.held.length, { timeout: 30_000 }).toBe(1);
	await d
		.locator('[data-scan-actions]')
		.getByRole('button', { name: /^Cancel$/ })
		.click();
	await expect(d.getByRole('img', { name: /^Page \d$/ })).toHaveCount(2);
	expect(seen.deletes).toEqual(['job-failed', 'job-new']);
});

test("a resumed scan and a failed one keep their pages' regions", async ({ page }) => {
	only('desktop');
	await stubAi(page, both);
	const lower = { x: 0, y: 0.5, w: 1, h: 0.5 };
	const running = await stubJobs(page, [job('running', { regions: [lower, null] })], 'hold');
	await page.goto('/');
	await capsule(page).getByRole('button').click();
	const d = dialog(page);
	await expect.poll(() => running.held.length, { timeout: 30_000 }).toBe(1);
	// The stage shows the whole first page with its region.
	await expect(d.locator('[data-region-veil]').first()).toBeAttached();
	await page.keyboard.press('Escape');
	await page.unrouteAll({ behavior: 'ignoreErrors' });

	await stubAi(page, both);
	const seen = await stubJobs(page, [job('failed', { regions: [lower, null] })], (id) =>
		id === 'job-new' ? 'hold' : FAILED
	);
	await page.goto('/import?scan=job-failed');
	await expect(d.getByRole('img', { name: 'Page 1, only an area' })).toBeVisible({
		timeout: 30_000
	});
	await expect(d.getByRole('img', { name: 'Page 2', exact: true })).toBeVisible();
	await d.getByRole('button', { name: 'Scan', exact: true }).click();
	await expect.poll(() => seen.starts.length, { timeout: 60_000 }).toBe(1);
	expect(seen.starts[0].match(/name="region"\r\n\r\n[^\r]+/g)).toEqual([
		'name="region"\r\n\r\n0,0.5,1,0.5',
		'name="region"\r\n\r\n0,0,1,1'
	]);
});

test('a failed run of own text is never called a scan and gives the text back', async ({
	page
}) => {
	only('desktop', 'mobile');
	await phone(page);
	await stubAi(page, both);
	const text = 'Omas Apfelkuchen\n200 g Butter';
	const seen = await stubJobs(page, [job('failed', { photos: 0, mode: 'text', text })], FAILED);
	await page.goto('/');
	const c = capsule(page);
	await expect(c.getByRole('button')).toContainText('Recipe not written');
	await expect(c.getByRole('button')).toContainText('Your text');
	await expect(c.getByRole('button')).not.toContainText(/scan|photo/i);
	await c.getByRole('button').click();
	await expect(page.getByLabel('Link or recipe text')).toHaveValue(text);
	await expect(dialog(page).getByRole('alert')).toContainText('Your text is back in the field');
	expect(seen.deletes).toEqual(['job-failed']);
});

test("the push's link opens the scan as the capsule does", async ({ page }) => {
	only('desktop');
	const jobs = [job('done'), job('failed')];
	const seen = await stubJobs(page, jobs);
	await page.goto('/import?scan=job-done');
	await openRecipe(page);
	await expectJobEditor(page);
	await expect.poll(() => seen.deletes).toEqual(['job-done']);

	await page.unrouteAll({ behavior: 'wait' });
	await stubAi(page, both);
	const failed = await stubJobs(page, jobs, FAILED);
	await page.goto('/import?scan=job-failed');
	await expect(page).toHaveURL('/');
	await expectTiles(page, failed);

	await page.keyboard.press('Escape');
	await page.goto('/import?scan=job-gone');
	await expect(page.getByText('This scan is no longer here')).toBeVisible();

	// Without an answer it says so, not that the scan is gone.
	await page.route(/\/api\/v1\/recipe-drafts\/scans$/, (route) => route.abort());
	await page.goto('/import?scan=job-done');
	await expect(page.getByText('The import did not work. Please try again.')).toBeVisible();
});

test('a cook timer and the capsule share the bottom; the page and toasts clear both', async ({
	page
}) => {
	only('desktop', 'mobile', 'webkit');
	await phone(page);
	const recipe = await createRecipe(page, loadFixture(0));
	await page.addInitScript(
		({ recipe, ends }) =>
			localStorage.setItem(
				'rezepte-timers',
				JSON.stringify([
					{
						id: `${recipe.id}:0:10 minutes`,
						recipeId: recipe.id,
						slug: recipe.slug,
						recipeTitle: recipe.title,
						step: 0,
						phrase: '10 minutes',
						seconds: 600,
						state: 'running',
						endsAt: ends,
						remainingMs: null
					}
				])
			),
		{
			recipe: { id: recipe.id, slug: recipe.slug, title: recipe.title },
			ends: Date.now() + 600_000
		}
	);
	await stubJobs(page, [job('running')], 'hold');
	// The toast of a scan that is gone, over both.
	await page.goto('/import?scan=job-gone');
	const c = capsule(page);
	const timer = page.locator('[data-timer-indicator]');
	await expect(c).toBeVisible();
	await expect(timer).toBeVisible();
	const toast = page.getByText('This scan is no longer here');
	await expect(toast).toBeVisible();
	// Both fly in: measured once they stand.
	const bottom = async (l: Locator) => (await box(l)).y + (await box(l)).height;
	await expect.poll(async () => (await box(timer)).y - (await bottom(c))).toBeGreaterThanOrEqual(8);
	await expect.poll(async () => (await box(c)).y - (await bottom(toast))).toBeGreaterThanOrEqual(0);
	const cb = await box(c);

	// The page's end scrolls clear of both.
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	const main = page.getByRole('main');
	const pad = await main.evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
	const viewport = page.viewportSize()!;
	expect(pad).toBeGreaterThanOrEqual(viewport.height - cb.y - 8);
});

test("another account's capsule is gone after a switch, without a 401", async ({ page }) => {
	only('desktop');
	const name = uniqueToken();
	await createUser(page, { username: name, role: 'user' });
	const refused: string[] = [];
	// The stubbed scans stream reconnects every 100 ms, also in the
	// switch's gap; its 401 only closes it, and the new account opens its own.
	page.on('response', (r) => {
		if (r.status() === 401 && !r.url().endsWith('/scans/events')) refused.push(r.url());
	});
	await stubJobs(page, [job('done')]);
	await page.goto('/');
	await expect(capsule(page)).toBeVisible();
	await page.unrouteAll({ behavior: 'wait' });
	// The new account's own list, read once it is signed in.
	let listed = false;
	page.on('response', (r) => {
		if (/\/recipe-drafts\/scans$/.test(new URL(r.url()).pathname)) listed = true;
	});
	await switchTo(page, name);
	await expect.poll(() => listed).toBe(true);
	await expect(capsule(page)).toBeHidden();
	expect(refused).toEqual([]);
});

test('reduced motion keeps the glow still', async ({ page }) => {
	only('desktop');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await stubJobs(page, [job('running')], 'hold');
	await page.goto('/');
	const glow = capsule(page).locator('.ai-glow').first();
	await expect(glow).toBeVisible();
	const turning = () => glow.evaluate((el) => getComputedStyle(el, '::before').animationName);
	expect(await turning()).toBe('none');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await expect.poll(turning).not.toBe('none');
});

test('a refine names its recipe and its suggestions, and leads to its editor', async ({ page }) => {
	only('desktop', 'mobile');
	await phone(page);
	const username = `ergaenzt${uniqueToken()}`;
	await createUser(page, { username, role: 'user', locale: 'de' });
	await page.context().clearCookies();
	await login(page, username);
	const recipe = await createRecipe(page, loadFixture(0));
	const refine = (state: ScanJob['state'], over: Partial<ScanJob> = {}) =>
		job(state, {
			id: `refine-${state}`,
			title: 'Rouladen',
			photos: 0,
			mode: 'text',
			regions: [],
			refine: { recipeId: recipe.id, note: 'Sechs Rouladen.' },
			...over
		});
	const jobs = [refine('running')];
	const seen = await stubJobs(page, jobs, 'hold');
	const c = capsule(page);
	const said = c.getByRole('button');
	// The editor reads ?refine once and lets go of it, so each URL is caught on the way.
	const visited: string[] = [];
	page.on('framenavigated', (frame) => {
		if (frame !== page.mainFrame()) return;
		const url = new URL(frame.url());
		visited.push(url.pathname + url.search);
	});
	const reached = (path: string) => expect.poll(() => visited).toContain(path);

	await page.goto('/');
	await expect(c).toHaveAttribute('data-scan-capsule', 'running');
	await expect(said).toContainText('Rouladen');
	await expect(said).toContainText('wird ergänzt');
	// The same glow as a scan's.
	await expect(c.locator('.ai-glow').first()).toBeVisible();

	jobs.splice(0, 1, refine('done'));
	await page.reload();
	await expect(c).toHaveAttribute('data-scan-capsule', 'done');
	await expect(said).toContainText('Vorschläge geschrieben');
	await expect(said).toContainText('Rouladen');
	await expect(said).toContainText('Ansehen');
	await said.click();
	await reached(`/recipes/${recipe.slug}/edit?refine=refine-done`);

	// A failed one goes there too: its editor gives the note back.
	jobs.splice(0, 1, refine('failed', { reason: 'timeout', title: 'Rouladen' }));
	await page.goto('/');
	await expect(said).toContainText('Ergänzen fehlgeschlagen');
	await expect(said).toContainText('KI hat zu lange gebraucht · Rouladen');
	await expect(said).toContainText('Rouladen');
	await expect(said).not.toContainText(/Scan|Foto/);
	await said.click();
	await reached(`/recipes/${recipe.slug}/edit?refine=refine-failed`);

	// A new recipe's refine, untitled, goes to a new editor.
	jobs.splice(0, 1, refine('running', { title: '', refine: { note: '' } }));
	await page.goto('/');
	await expect(said).toContainText('Neues Rezept');
	await said.click();
	await reached('/recipes/new?refine=refine-running');

	// The push's link reaches it unchanged.
	jobs.splice(0, 1, refine('done'));
	await page.goto('/import?scan=refine-done');
	await reached(`/recipes/${recipe.slug}/edit?refine=refine-done`);
	expect(seen.deletes).toEqual([]);
});

test('a refine whose recipe is gone says so and is discarded', async ({ page }) => {
	only('desktop');
	const gone = job('done', {
		id: 'refine-gone',
		photos: 0,
		mode: 'text',
		regions: [],
		refine: { recipeId: 'no-such-recipe', note: '' }
	});
	const seen = await stubJobs(page, [gone]);
	await page.goto('/');
	await capsule(page).getByRole('button').click();
	await expect(
		page.getByText('This recipe is gone, so its suggestions were discarded.')
	).toBeVisible();
	await expect.poll(() => seen.deletes).toEqual(['refine-gone']);
	await expect(page).toHaveURL('/');
	await expect(capsule(page)).toBeHidden();
});
