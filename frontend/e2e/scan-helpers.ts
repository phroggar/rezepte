import { expect, type Page, type Route } from '@playwright/test';
import type { ScanState } from '../src/lib/api/scan';
import type { Settings } from '../src/lib/api/settings';
import { OCR } from './helpers';

// What the scan specs share: the import dialog, its photo picker, the
// stubbed AI models and the editor a finished scan opens. Apart from
// helpers.ts, so a change here selects only the scan specs under
// --only-changed.

export const qwen = { name: 'Qwen', local: true };
export const gemma = { name: 'Gemma', local: true };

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
 * The scans stream as the service keeps it: a new connection gets the state
 * at once; its reconnect then waits for `push()`, the service's next event
 * after a change. Each answer ends, so the page reconnects once per push,
 * never in a loop. `heard()`: the page has read the latest push. Stub before
 * the page loads: Chromium shows a route no `Last-Event-ID`, so each stream
 * names itself in its URL (`feed`), and a reconnect tells itself from a new one.
 * A held reconnect is a route never handled: `unrouteAll` with `'wait'` would
 * wait on it for good, so drop the routes with `'ignoreErrors'`.
 */
export async function scansFeed(page: Page, state: () => ScanState) {
	await page.addInitScript(() => {
		const w = window as unknown as { EventSource: typeof EventSource; feedNamed?: boolean };
		if (w.feedNamed) return;
		w.feedNamed = true;
		const Native = w.EventSource;
		w.EventSource = class extends Native {
			constructor(url: string | URL, init?: EventSourceInit) {
				const named = new URL(url, location.href);
				if (named.pathname.endsWith('/scans/events'))
					named.searchParams.set('feed', Math.random().toString(36).slice(2));
				super(named, init);
			}
		};
	});
	let version = 0;
	/** The version each stream was last answered with. */
	const answered = new Map<string, number>();
	const held: Route[] = [];
	const answer = (route: Route) => {
		const feed = new URL(route.request().url()).searchParams.get('feed');
		if (feed) answered.set(feed, version);
		return (
			route
				.fulfill({
					contentType: 'text/event-stream',
					body: `retry: 100\n\nevent: scans\ndata: ${JSON.stringify(state())}\n\n`
				})
				// A page that left meanwhile dropped the request.
				.catch(() => {})
		);
	};
	return {
		route(route: Route) {
			const feed = new URL(route.request().url()).searchParams.get('feed');
			if (feed && answered.get(feed) === version) held.push(route);
			else return answer(route);
		},
		push() {
			version++;
			for (const route of held.splice(0)) void answer(route);
		},
		heard: () => held.length > 0
	};
}

/**
 * A request the page sends now, answered by the stub: a DELETE the page sent
 * before it has been counted by the time it resolves.
 */
export const flushed = (page: Page) =>
	page.evaluate(() => fetch('/api/v1/recipe-drafts/scans').then(() => undefined));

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
	await expect(open).toBeFocused({ timeout: OCR });
	await open.click();
}

export async function expectEditor(page: Page, title: string, photos: number) {
	await expect(page).toHaveURL(/\/recipes\/new$/, { timeout: OCR });
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title);
	await expect(editorPhotos(page)).toHaveCount(photos);
}

/** The AI's hint lines on the page ("Please check · …"). */
export const aiHints = (page: Page) => page.locator('[data-ai-hints]');

/** Nothing scrolls sideways and no hint line runs past its box, once the page settled. */
export async function noOverflow(page: Page) {
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
		.toBeLessThanOrEqual(0);
	// One read of every line: a closing dialog's line may go between two.
	await expect
		.poll(() =>
			aiHints(page).evaluateAll((all) => all.every((e) => e.scrollWidth <= e.clientWidth + 1))
		)
		.toBe(true);
}
