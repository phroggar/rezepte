import { expect, test } from '@playwright/test';
import { isMobile, offerInstall, prepare, shot } from './helpers';

test('overview', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// Card titles are the only level-3 headings, and the demo seeds 30
	// recipes (13 English, then 17 German) while the list page size is 24,
	// so the first page is full.
	await expect(page.getByRole('heading', { level: 3 })).toHaveCount(24);
	await shot(page, 'overview');
});

// The banner is for phones only (InstallBanner.svelte), so the desktop
// projects have nothing to show.
test('install-banner', async ({ page }, testInfo) => {
	test.skip(!isMobile(testInfo), 'the install banner is for phones only');
	await offerInstall(page);
	await prepare(page, testInfo, { login: true });
	await expect(page.getByText('Rezepte as an app')).toBeVisible();
	await shot(page, 'install-banner');
});

// Inside the installed app on a device never asked: `emulateMedia` cannot
// set display-mode, and headless Chromium reads notifications as denied.
test('push-banner', async ({ page }, testInfo) => {
	await page.addInitScript(() => {
		const matchMedia = window.matchMedia.bind(window);
		window.matchMedia = (query: string) =>
			query === '(display-mode: standalone)'
				? ({ ...matchMedia(query), matches: true, media: query } as MediaQueryList)
				: matchMedia(query);
		Object.defineProperty(Notification, 'permission', { get: () => 'default' });
	});
	await prepare(page, testInfo, { login: true });
	await expect(page.getByText('Never miss a thing')).toBeVisible();
	await shot(page, 'push-banner');
});

test('command-palette', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// Keyboard in both projects: the ⌘K button in SearchBar.svelte is
	// `hidden … md:inline-block`, so on the Pixel 7 viewport it is not
	// displayed and cannot be clicked. The root layout listens on the window
	// for Meta/Ctrl+K, which Chromium delivers in mobile emulation too.
	//
	// Not before the grid is there: the palette closes itself in
	// afterNavigate, and the navigation the login started can still finish
	// after the URL already reads `/` - which shut the palette under the
	// screenshot and left an empty overview on the picture.
	await expect(page.getByRole('heading', { level: 3 })).toHaveCount(24);
	await page.keyboard.press('ControlOrMeta+k');
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
	// A word in one title and two ingredient lists: the palette marks it
	// in the title and names the ingredient under the other two.
	await page.keyboard.type('beef');
	await expect(page.getByRole('option', { name: /^Shepherd's Pie\s*, Ingredient/ })).toBeVisible();
	await shot(page, 'command-palette');
});

test('search', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// Enter searches and closes the tag suggestions, which would otherwise
	// lie over the grid this picture is about.
	await page.getByLabel('Search recipes').fill('potato');
	await page.getByLabel('Search recipes').press('Enter');
	// "potato" is in one title and three ingredient lists: two sections,
	// and each ingredient card says where it was found.
	await expect(page.getByRole('heading', { level: 2 })).toHaveCount(2);
	await expect(page.getByRole('heading', { level: 3 })).toHaveCount(4);
	await shot(page, 'search');
});

test('ingredient-search', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/?ingredients=potato&ingredients=onion');
	await expect(page.getByRole('heading', { level: 2, name: /^With all 2 ingredients/ })).toBeVisible();
	// The soup misses six; focusing it and ticking two shows the row's
	// focused mode, ticked pills and a stamp that counted them.
	const soup = page
		.locator('[data-card]')
		.filter({ has: page.getByRole('heading', { name: 'Leek and Potato Soup' }) });
	await soup.getByRole('button', { name: '6 missing' }).click();
	const row = page.getByRole('group', { name: 'Missing for Leek and Potato Soup' });
	// The bar folds after two rows, so tick two a phone still shows.
	await row.getByRole('button', { name: 'butter' }).click();
	await row.getByRole('button', { name: 'leeks' }).click();
	await expect(soup.getByRole('button', { name: '4 missing' })).toBeVisible();
	// Off the card, whose hover tilt would show in the picture.
	await page.mouse.move(0, 0);
	await shot(page, 'ingredient-search');
});

test('filters', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// The bound comes from the address rather than from driving the slider:
	// a keyboard press would leave the thumb wearing its focus ring, which
	// belongs in a screenshot about as much as a mouse cursor does.
	await page.goto('/?maxMinutes=60');
	await page.getByRole('button', { name: 'Filters' }).click();
	await expect(page.getByRole('slider', { name: 'Maximum time' })).toHaveAttribute(
		'aria-valuetext',
		'up to 1 hr'
	);
	await shot(page, 'filters');
});

test('tag-suggestions', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await expect(page.getByRole('heading', { level: 3 })).toHaveCount(24);
	// "c" opens the index wide, mostly on the English set: the tags starting
	// with it first, then the ones that merely contain it, each with its count.
	await page.getByLabel('Search recipes').fill('c');
	await expect(page.getByRole('option', { name: /^classic/ })).toBeVisible();
	await shot(page, 'tag-suggestions');
});

test('active-filters', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// Bangers and Mash (45 min) is the one meat dish done within the hour.
	await page.goto('/?tags=meat&maxMinutes=60');
	await expect(page.getByRole('heading', { level: 3 })).toHaveCount(1);
	await shot(page, 'active-filters');
});

test('no-results', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.getByLabel('Search recipes').fill('zzz');
	await page.getByLabel('Search recipes').press('Enter');
	await expect(page.getByRole('heading', { name: 'Nothing found' })).toBeVisible();
	// The focused field scrolls the phone's page a few pixels, sometimes
	// before and sometimes after the picture; start from the top instead.
	await page.getByLabel('Search recipes').blur();
	await page.evaluate(() => scrollTo(0, 0));
	await shot(page, 'no-results');
});

test('person-card', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await expect(page.getByRole('heading', { level: 3 })).toHaveCount(24);
	await page.getByRole('button', { name: /Added by/ }).first().click();
	await expect(page.getByRole('link', { name: /Recipes by/ })).toBeVisible();
	await shot(page, 'person-card');
});
