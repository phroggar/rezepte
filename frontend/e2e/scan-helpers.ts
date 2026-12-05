import { expect, test, type Page } from '@playwright/test';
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

export const dialog = (page: Page) =>
	page.getByRole('dialog', { name: /Import recipe|Scan recipe|Recipe with AI/ });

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
