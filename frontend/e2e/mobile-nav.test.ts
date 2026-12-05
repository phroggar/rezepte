import { expect, test, type Page } from '@playwright/test';
import { createRecipe, loadFixture, login, uniqueToken } from './helpers';

// The phone's bottom nav: one bar of icons - Recipes, Search, You - with New
// at its end, a "You" sheet, and the command palette as its search. It
// floats at the top of a page and docks while reading. The desktop has none
// of it - the top bar carries the same ways out.
test.beforeEach(({ isMobile }) => {
	test.skip(!isMobile, 'the bottom nav is the phone layout only');
});

function bottomNav(page: Page) {
	return page.getByRole('navigation', { name: 'Main' });
}

/** The bar around the nav, which also holds New and carries `data-docked`. */
function bar(page: Page) {
	return bottomNav(page).locator('xpath=..');
}

/** A page of known height, whatever the shared database holds. */
async function makeTall(page: Page) {
	await page.evaluate(() => {
		const spacer = document.createElement('div');
		spacer.style.height = '4000px';
		document.querySelector('main')?.append(spacer);
	});
}

test('the bar shows icons only and marks the current place', async ({ page }) => {
	await login(page);
	const nav = bottomNav(page);
	// No word in the bar: nothing a longer language could squeeze.
	await expect(nav).toHaveText('');
	await expect(nav.getByRole('link', { name: 'Recipes' })).toHaveAttribute('aria-current', 'page');

	await page.goto('/settings');
	// You opens a sheet rather than being the page, so it is current, not the page.
	await expect(nav.getByRole('button', { name: 'You' })).toHaveAttribute('aria-current', 'true');
	await expect(nav.getByRole('link', { name: 'Recipes' })).not.toHaveAttribute('aria-current');
});

test('the bar stays whole while reading', async ({ page }) => {
	await login(page);
	// The address changes before the sign-in's transition swaps the page in,
	// so the login's <main> is still there for a moment.
	await expect(page.getByRole('heading', { name: 'What are we cooking today?' })).toBeVisible();
	await makeTall(page);
	await expect(bar(page)).not.toHaveAttribute('data-docked');

	await page.mouse.wheel(0, 800);
	await expect(bar(page)).toHaveAttribute('data-docked', '');
	const nav = bottomNav(page);
	await expect(nav.getByRole('link', { name: 'Recipes' })).toBeVisible();
	await expect(nav.getByRole('button', { name: 'Search' })).toBeVisible();
	await expect(nav.getByRole('button', { name: 'You' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'New', exact: true })).toBeVisible();

	await page.mouse.wheel(0, -800);
	await expect(bar(page)).not.toHaveAttribute('data-docked');
});

test('the pill follows an open sheet and returns', async ({ page }) => {
	await login(page);
	const nav = bottomNav(page);
	await nav.getByRole('button', { name: 'Search' }).click();
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
	await expect(nav.getByRole('button', { name: 'Search' })).toHaveAttribute('data-current', '');

	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);
	await expect(nav.getByRole('link', { name: 'Recipes' })).toHaveAttribute('data-current', '');
	await expect(nav.getByRole('button', { name: 'Search' })).not.toHaveAttribute('data-current');
});

test('the bar steps aside while a field has focus', async ({ page }) => {
	await login(page);
	await page.goto('/settings');
	await page.getByRole('button', { name: 'Change name' }).click();
	const field = page.getByLabel('Display name');
	// The software keyboard comes up with the field; the bar would cover it.
	await field.focus();
	await expect(bottomNav(page)).toBeHidden();
	await field.blur();
	await expect(bottomNav(page)).toBeVisible();
});

test('a page restored below the fold starts docked', async ({ page }) => {
	await login(page);
	await page.goto('/settings');
	// The page has to be long enough to scroll before the scroll can land.
	await expect(page.getByRole('radiogroup', { name: 'Color', exact: true })).toBeVisible();
	await page.evaluate(() => window.scrollTo(0, 900));
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(120);
	await expect(bar(page)).toHaveAttribute('data-docked', '');

	await bottomNav(page).getByRole('button', { name: 'You' }).click();
	await page.getByRole('dialog').getByRole('link', { name: 'People' }).click();
	await expect(page).toHaveURL('/settings/users');
	// Every move of the bar on the way back is counted; checking afterwards
	// would miss a slide that is over within its 300ms.
	await bar(page).evaluate((el) => {
		(window as unknown as { slides: number }).slides = 0;
		el.addEventListener(
			'transitionstart',
			() => (window as unknown as { slides: number }).slides++
		);
	});
	await page.goBack();
	await expect(page).toHaveURL('/settings');
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(120);
	await expect(bar(page)).toHaveAttribute('data-docked', '');
	// Docked from the first frame: no slide down from the floating spot.
	await page.waitForTimeout(400);
	expect(await page.evaluate(() => (window as unknown as { slides: number }).slides)).toBe(0);
});

test('Recipes scrolls to the top before it clears filters', async ({ page }) => {
	const token = uniqueToken();
	await login(page);
	await createRecipe(page, { ...loadFixture(0), title: `Filter ${token}` });
	await page.goto(`/?q=${token}`);
	// The list first: a scroll before it arrives is undone when it does.
	await expect(page.getByRole('heading', { name: `Filter ${token}` })).toBeVisible();
	await makeTall(page);
	await page.mouse.wheel(0, 800);
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(120);

	const recipes = bottomNav(page).getByRole('link', { name: 'Recipes' });
	// A tap while reading goes back up and keeps what was searched for.
	await recipes.click();
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
	await expect(page).toHaveURL(`/?q=${token}`);
	// At the top, the next tap starts over.
	await recipes.click();
	await expect(page).toHaveURL('/');
});

test('You shows who is signed in and reaches the settings pages', async ({ page }) => {
	await login(page);

	await bottomNav(page).getByRole('button', { name: 'You' }).click();
	// The `admin` the e2e task seeds is the owner, and its display name is
	// its login name.
	const sheet = page.getByRole('dialog', { name: 'admin' });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByText('Owner, signed in as admin')).toBeVisible();
	await expect(sheet.getByRole('link')).toHaveText([
		// Nobody else on this device yet, so the switch row offers adding.
		'Sign in another person',
		'Profile',
		'Notifications',
		'Shared links',
		'API',
		'People',
		'Email',
		'Sign-in',
		'AI',
		'Import & export'
	]);
	// The pages for everyone stand apart from the account's own.
	await expect(sheet.getByRole('group', { name: 'For everyone' }).getByRole('link')).toHaveText([
		'People',
		'Email',
		'Sign-in',
		'AI',
		'Import & export'
	]);

	await sheet.getByRole('link', { name: 'People' }).click();
	await expect(page).toHaveURL('/settings/users');
	await expect(sheet).toHaveCount(0);
});

test('Search opens the command palette, which hands a query to the overview', async ({ page }) => {
	const token = uniqueToken();
	await login(page);
	await createRecipe(page, { ...loadFixture(0), title: `Palette ${token}` });
	await page.goto('/settings');

	const search = bottomNav(page).getByRole('button', { name: 'Search' });
	await expect(search).toHaveAttribute('aria-expanded', 'false');
	await search.click();
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette).toBeVisible();
	await expect(search).toHaveAttribute('aria-expanded', 'true');
	// The field takes focus, so the software keyboard comes up with it.
	await expect(palette.getByRole('combobox')).toBeFocused();
	// No "all results" without a query: there would be nothing to hand over.
	await expect(palette.getByRole('option', { name: /^All results/ })).toHaveCount(0);
	// Nor with a query nothing matches: the overview it leads to would be empty.
	await palette.getByRole('combobox').fill(`nothing${token}`);
	await expect(palette.getByText('No recipes found')).toBeVisible();
	await expect(palette.getByRole('option', { name: /^All results/ })).toHaveCount(0);

	await palette.getByRole('combobox').fill(token);
	await expect(palette.getByRole('option', { name: `Palette ${token}` })).toBeVisible();
	await palette.getByRole('option', { name: `All results for “${token}”` }).click();

	await expect(page).toHaveURL(`/?q=${token}`);
	await expect(palette).toHaveCount(0);
	await expect(page.getByRole('combobox', { name: 'Search recipes' })).toHaveValue(token);
});

test('the palette sheet ends on the keyboard, not above or below it', async ({ page }) => {
	await login(page);
	await bottomNav(page).getByRole('button', { name: 'Search' }).click();
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette).toBeVisible();

	// Headless Chromium has no software keyboard, so one is faked the way a
	// phone reports it: a visual viewport 300px shorter, and its resize event.
	const keyboardTop = await page.evaluate(() => {
		const viewport = window.visualViewport!;
		const top = viewport.height - 300;
		Object.defineProperty(viewport, 'height', { configurable: true, get: () => top });
		viewport.dispatchEvent(new Event('resize'));
		return viewport.offsetTop + top;
	});
	await expect
		.poll(async () => {
			const box = await palette.boundingBox();
			return box && Math.round(box.y + box.height);
		})
		.toBe(Math.round(keyboardTop));
});

test('You switches the theme without leaving the sheet', async ({ page }) => {
	await login(page);

	await bottomNav(page).getByRole('button', { name: 'You' }).click();
	const sheet = page.getByRole('dialog', { name: 'admin' });
	const theme = sheet.getByRole('radiogroup', { name: 'Color scheme' });
	await theme.getByRole('radio', { name: 'Dark' }).click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expect(sheet).toBeVisible();

	await theme.getByRole('radio', { name: 'System' }).click();
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});

test('the page stays put under an open sheet', async ({ page }) => {
	await login(page);
	await expect(page.getByRole('heading', { name: 'What are we cooking today?' })).toBeVisible();
	await makeTall(page);

	await bottomNav(page).getByRole('button', { name: 'You' }).click();
	await expect(page.getByRole('dialog', { name: 'admin' })).toBeVisible();
	// Over the overlay, above the sheet.
	await page.mouse.move(200, 100);
	await page.mouse.wheel(0, 800);
	// A poll for 0 would pass before the wheel lands.
	await page.waitForTimeout(300);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);

	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.mouse.wheel(0, 800);
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

/** Presses the dialog's handle and moves `dy` pixels down before letting go. */
async function pullHandle(page: Page, dy: number) {
	const dialog = page.getByRole('dialog');
	// Measured while the sheet still rises, the handle is lower than the press lands.
	await expect.poll(() => dialog.evaluate((el) => el.getAnimations().length)).toBe(0);
	const handle = dialog.getByRole('button', { name: 'Close' });
	const box = (await handle.boundingBox())!;
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + dy, { steps: 10 });
	await page.mouse.up();
}

test('a long sheet grows to just under the top', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 664 });
	await login(page);
	const recipe = await createRecipe(page, {
		...loadFixture(0, 'de'),
		title: `Hoch ${uniqueToken()}`
	});
	await page.goto(`/recipes/${recipe.slug}`);
	await page.getByRole('button', { name: 'Add to shopping list' }).click();
	const sheet = page.getByRole('dialog');
	await expect(sheet.getByText('Ingredients · 14 of 14')).toBeVisible();
	// Fourteen ingredients outgrow the screen: the sheet stops a strip
	// (1rem) below the top and rests on the bottom edge.
	await expect
		.poll(async () => {
			const box = (await sheet.boundingBox())!;
			return [Math.round(box.y), Math.round(box.y + box.height)];
		})
		.toEqual([16, 664]);
});

test('a sheet closes when its handle is pulled down', async ({ page }) => {
	await login(page);
	await expect(page.getByRole('heading', { name: 'What are we cooking today?' })).toBeVisible();
	await bottomNav(page).getByRole('button', { name: 'You' }).click();
	const sheet = page.getByRole('dialog', { name: 'admin' });
	await expect(sheet).toBeVisible();

	// A short pull springs back, and the click it ends in does not close.
	await pullHandle(page, 20);
	await page.waitForTimeout(300);
	await expect(sheet).toBeVisible();
	await expect(sheet).not.toHaveAttribute('style', /translateY\(\d/);

	await pullHandle(page, 300);
	await expect(page.getByRole('dialog')).toHaveCount(0);

	// A tap still closes.
	await bottomNav(page).getByRole('button', { name: 'You' }).click();
	await expect(sheet).toBeVisible();
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the filter sheet closes when its handle is pulled down', async ({ page }) => {
	await login(page);
	await page.getByRole('button', { name: 'Filters' }).click();
	await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
	await pullHandle(page, 300);
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('no bar on a page that does not exist', async ({ page }) => {
	await login(page);
	await page.goto('/gibt-es-nicht');
	// Nothing would be current there, so the bar stays away and the page
	// offers its own way back.
	await expect(bottomNav(page)).toHaveCount(0);
	await page.getByRole('link', { name: 'Back to recipes' }).click();
	await expect(page).toHaveURL('/');
	await expect(bottomNav(page)).toBeVisible();
});

test('New closes with the back button', async ({ page }) => {
	await login(page);
	await bottomNav(page).getByRole('button', { name: 'You' }).click();
	await page.getByRole('dialog').getByRole('link', { name: 'People' }).click();
	await expect(page).toHaveURL('/settings/users');

	await page.getByRole('button', { name: 'New', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'New recipe' });
	await expect(sheet).toBeVisible();
	await page.goBack();
	await expect(page).toHaveURL('/');
	await expect(sheet).toHaveCount(0);
});
