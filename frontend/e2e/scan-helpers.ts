import { expect, test, type Page } from '@playwright/test';
import type { ScanJob, ScanRoom } from '../src/lib/api/scan';
import type { Settings } from '../src/lib/api/settings';

// What the scan specs share: the import dialog, its photo picker, the
// stubbed AI models and the editor a finished scan opens. Apart from
// helpers.ts, so a change here selects only the scan specs under
// --only-changed.

export const qwen = { name: 'Qwen', local: true };
export const gemma = { name: 'Gemma', local: true };

/** Runs a test only in these projects; the others cover the same code. */
export function only(...projects: string[]) {
	test.skip(!projects.includes(test.info().project.name), `covered in ${projects.join(', ')}`);
}

/**
 * The instance's AI models as the page reads them, nothing written. Calling
 * it again adds a route that wins over the older ones (they stay, never
 * unrouted, because a handler still inside `route.fetch()` would fulfill after
 * its removal and fail with "Route is already handled!"). It must not remember
 * the page: `unrouteAll` drops the route and a remembered one would be gone.
 */
export async function stubAi(page: Page, ai: Settings['ai']) {
	await page.route('**/api/v1/settings', async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), ai } });
	});
}

/**
 * The scans stream's answer: the room and the jobs, ending at once so the
 * page connects again within 100 ms. A stub that changes them reaches the
 * page as the service's push would, without a reload.
 */
export function scansStream(room: ScanRoom, jobs: ScanJob[]) {
	return {
		contentType: 'text/event-stream',
		body: `retry: 100\n\nevent: scans\ndata: ${JSON.stringify({ room, jobs })}\n\n`
	};
}

/** The scan capsule, the background job's player at the bottom. */
export const capsule = (page: Page) => page.locator('[data-scan-capsule]');

export const dialog = (page: Page) =>
	page.getByRole('dialog', { name: /Import recipe|Scan recipe|Write recipe/ });

/** Picks the files through the photo side's chooser. */
export async function pick(
	page: Page,
	files: { name: string; mimeType: string; buffer: Buffer }[]
) {
	const chooser = page.waitForEvent('filechooser');
	await dialog(page)
		.getByRole('button', { name: /^(Upload photo|Choose)$/ })
		.click();
	await (await chooser).setFiles(files);
}

export const editorPhotos = (page: Page) => page.getByRole('listitem', { name: /^Photo \d$/ });

/** The finished scan's one way on: "Open recipe", focused once done. */
export async function openRecipe(page: Page) {
	const open = dialog(page).getByRole('button', { name: 'Open recipe' });
	await expect(open).toBeFocused({ timeout: 30_000 });
	await open.click();
}

export async function expectEditor(page: Page, title: string, photos: number) {
	await expect(page).toHaveURL(/\/recipes\/new$/, { timeout: 30_000 });
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title);
	await expect(editorPhotos(page)).toHaveCount(photos);
}

/** One full pass of the stage's sheen (`SWEEP_MS`). */
const SWEEP_MS = 2600;

/**
 * The text-mode reading's pacing, the import's and the refine's alike: the
 * AI's start waits until the last page has had its sweep, so a fast answer
 * never cuts the stage short. Call it before the start, then `boxed` once
 * the run began; `check` holds the start to it.
 */
export async function watchPace(page: Page, start: string | RegExp) {
	const pace = { boxed: 0, after: -1, sheen: -1 };
	await page.route(start, async (route) => {
		if (route.request().method() === 'POST' && pace.after < 0) {
			// `after` last: `check` polls it, so the sheen's count is in by then.
			const after = Date.now() - pace.boxed;
			pace.sheen = await page.locator('[data-sheen]').count();
			pace.after = after;
		}
		await route.fallback();
	});
	return {
		/** The first word box is on the stage: its page's sweep runs from here. */
		async boxed() {
			await expect(page.locator('[data-word]').first()).toBeAttached({ timeout: 30_000 });
			pace.boxed = Date.now();
		},
		/** The start went out after a whole sweep over the boxes, the sheen gone. */
		async check() {
			await expect.poll(() => pace.after, { timeout: 30_000 }).toBeGreaterThanOrEqual(0);
			expect(pace.sheen).toBe(0);
			// The first box shows a poll's latency late, so allow a little of the sweep.
			expect(pace.after).toBeGreaterThan(SWEEP_MS - 500);
		}
	};
}

/** The AI's hint lines on the page ("Please check · …"). */
export const aiHints = (page: Page) => page.locator('[data-ai-hints]');

/** Nothing scrolls sideways and no hint line runs past its box. */
export async function noOverflow(page: Page) {
	const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
	expect(wide).toBeLessThanOrEqual(0);
	// One read of every line: a closing dialog's line may go between two.
	const fits = await aiHints(page).evaluateAll((all) =>
		all.every((e) => e.scrollWidth <= e.clientWidth + 1)
	);
	expect(fits).toBe(true);
}
