import { expect, test, type Locator, type Page } from '@playwright/test';
import { frames, signIn, stubOidc, uniqueToken } from './helpers';

// Below lg /forgot-password and /welcome open in the sheet, inside a frame that
// follows the visible area. Playwright raises no keyboard, so a short viewport
// stands in for the frame it leaves.

// Measured without a "Continue with" button, whether or not CI's Dex is on.
test.beforeEach(async ({ page }) => {
	await stubOidc(page);
});

// The form shows whether or not this instance sends mail.
async function withResetAvailable(page: Page) {
	await page.route('**/api/v1/auth/password', (route) =>
		route.request().method() === 'GET'
			? route.fulfill({ json: { available: true } })
			: route.continue()
	);
}

async function documentScroll(page: Page) {
	return page.evaluate(() => {
		const el = document.scrollingElement!;
		return { top: el.scrollTop, fits: el.scrollHeight <= el.clientHeight };
	});
}

// Whether `el` sits inside the sheet's box, the scroller it lives in.
// toBeInViewport counts an element the sheet clips as in view. With a pixel
// to spare: Chromium rounds the scroll offset scrollIntoView sets to whole
// pixels, so a field can end a fraction past the sheet.
function inSheet(el: Locator) {
	return el.evaluate((node) => {
		const field = node.getBoundingClientRect();
		const box = node.closest('[data-auth-page]')!.getBoundingClientRect();
		return field.top >= box.top - 1 && field.bottom <= box.bottom + 1;
	});
}

test(
	'forgot-password opens in the sheet and the page never scrolls',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await withResetAvailable(page);
		await page.goto('/forgot-password');
		const sheet = page.locator('[data-auth-page]');
		await expect(sheet).toBeVisible();
		await expect(sheet.getByRole('heading', { name: 'Forgot password' })).toBeVisible();
		const field = page.getByLabel('Username or email');
		await field.fill('someone');
		await expect(field).toHaveValue('someone');
		await frames(page);
		expect(await documentScroll(page)).toEqual({ top: 0, fits: true });

		await page.setViewportSize({ width: 320, height: 400 });
		await field.focus();
		await expect.poll(() => inSheet(field)).toBe(true);
		await expect.poll(() => inSheet(page.getByRole('button', { name: 'Send link' }))).toBe(true);
		await frames(page);
		expect(await documentScroll(page)).toEqual({ top: 0, fits: true });
		await expect(sheet.getByRole('heading', { name: 'Forgot password' })).toBeVisible();
	}
);

test(
	'welcome opens in the sheet and scrolls inside it, never the page',
	{ tag: '@mobile-only' },
	async ({ page, browser }, testInfo) => {
		const name = `sheet${uniqueToken()}`;
		await signIn(page);
		await page.goto('/settings/users');
		await page.getByRole('button', { name: 'Add account' }).click();
		await page.getByLabel('Username').fill(name);
		await page.getByRole('button', { name: 'Add', exact: true }).click();
		const link = page.getByRole('dialog', { name: `Setup link for ${name}` }).getByRole('textbox');
		await expect(link).toHaveValue(/\/welcome#/);
		const url = await link.inputValue();

		const invited = await (await browser.newContext({ ...testInfo.project.use })).newPage();
		// CI's Dex adds a button to the welcome; the measures below are of the page without it.
		await stubOidc(invited);
		await invited.goto(url);
		await expect(invited.getByRole('heading', { name: `Welcome, ${name}` })).toBeVisible();
		// Focused first, then the frame shrinks: its resize reveals the field
		// before the plate collapses and pushes it down, so the field ends whole
		// inside the sheet only if it is revealed again once the plate settles.
		const repeat = invited.getByLabel('Repeat the new password');
		await repeat.focus();
		await invited.setViewportSize({ width: 360, height: 420 });
		await expect(invited.locator('main[data-flat]')).toBeAttached();
		await expect.poll(() => inSheet(repeat)).toBe(true);
		await frames(invited);
		expect((await documentScroll(invited)).top).toBe(0);
		const sheet = invited.locator('[data-auth-page]');
		await expect.poll(() => sheet.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
		// Too tall for the frame, it scrolls rather than giving anything up:
		// the heading stays as it is.
		const heading = invited.getByRole('heading', { name: `Welcome, ${name}` });
		await sheet.evaluate((el) => el.scrollTo(0, 0));
		await expect(heading).toBeVisible();
		await expect(heading).toHaveCSS('position', 'static');

		// The frame changing size brings the focused field back into view: what
		// the keyboard rising does on a phone. Focusing alone would not prove it,
		// since the browser scrolls a field into view on focus by itself.
		// 340px, so that scrolled to its top the sheet hides the field.
		const shown = () => inSheet(repeat);
		await invited.setViewportSize({ width: 360, height: 340 });
		await expect.poll(shown).toBe(true);
		// Scrolled again on every try: the resize may still bring the field back.
		await expect
			.poll(async () => {
				await sheet.evaluate((el) => el.scrollTo(0, 0));
				return shown();
			})
			.toBe(false);
		await invited.setViewportSize({ width: 360, height: 330 });
		await expect.poll(shown).toBe(true);
		await frames(invited);
		expect((await documentScroll(invited)).top).toBe(0);
	}
);

test(
	'from lg forgot-password keeps the card, no frame',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await withResetAvailable(page);
		await page.goto('/forgot-password');
		await expect(page.locator('[data-auth-card]')).toBeVisible();
		// No frame: `main` is not pinned to the visible area, so the page itself
		// scrolls once it is too short for the card.
		// `data-frame` names the layout below lg too; only the CSS there pins it.
		await expect(page.getByRole('main')).not.toHaveCSS('position', 'fixed');
		await page.setViewportSize({ width: 1280, height: 240 });
		await expect.poll(() => documentScroll(page)).toEqual({ top: 0, fits: false });
	}
);
