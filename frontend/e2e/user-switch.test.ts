import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
	createFreshUser,
	createRecipe,
	createUser,
	devPassword,
	devPasswordNext,
	loadFixture,
	login,
	signIn,
	uniqueToken,
	isPhone,
	openAccountMenu
} from './helpers';

// Switching people on one device against the real service, no mocks: add a
// second person, switch both ways, sign out as them, remove them, and a cook
// timer riding through a switch. The device's accounts live in the browser
// context's cookie jar, so each test starts with an empty device.

/** The signed-in person, as the menu's header names them. */
async function expectCooking(page: Page, info: TestInfo, name: string) {
	const menu = await openAccountMenu(page, isPhone(info));
	await expect(menu).toContainText(name);
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
}

async function openSwitch(page: Page, info: TestInfo) {
	const menu = await openAccountMenu(page, isPhone(info));
	const row = isPhone(info)
		? menu.getByRole('link', { name: /Who’s cooking\?/ })
		: menu.getByRole('menuitem', { name: /Who’s cooking\?/ });
	await row.click();
	await expect(page.getByRole('heading', { name: 'Who’s cooking?' })).toBeVisible();
}

const card = (page: Page, name: string) => page.getByTitle(name, { exact: true });

test('people on one device: add, switch, sign out, remove', async ({ page }, info) => {
	// People of its own: switching away from the worker's admin, or signing
	// it out, would end its shared session.
	const first = await createFreshUser(page);
	const mila = await createFreshUser(page);
	await login(page, first);
	const me = (await (await page.request.get('/api/v1/auth/me')).json()) as { displayName: string };

	// Add mila through the menu row (nobody else is on the device yet).
	const menu = await openAccountMenu(page, isPhone(info));
	await (
		isPhone(info)
			? menu.getByRole('link', { name: 'Sign in another person' })
			: menu.getByRole('menuitem', { name: 'Sign in another person' })
	).click();
	// Both entry rows lead to the picker; its last card adds a person.
	await page.getByText('Add a person').click();
	await expect(page).toHaveURL(/\/login\?add=1$/);
	await page.getByLabel('Username').fill(mila);
	await page.getByLabel('Password').fill(devPassword(mila));
	await page.getByRole('button', { name: 'Sign in' }).click();
	await page.waitForURL((url) => url.pathname === '/');
	await page.getByRole('main').waitFor();
	await expectCooking(page, info, mila);
	// The add login replaced the picker and the arrival the login: Back
	// opens neither again.
	await expect
		.poll(() =>
			page.evaluate(() => navigation.entries().map((entry) => new URL(entry.url!).pathname))
		)
		.not.toContain('/switch');

	// Back to admin and to mila again, through the cards.
	await openSwitch(page, info);
	await expect(page.getByText('Cooking now')).toBeVisible();
	await card(page, me.displayName).click();
	await page.waitForURL((url) => url.pathname === '/');
	await page.getByRole('main').waitFor();
	await expectCooking(page, info, me.displayName);
	await openSwitch(page, info);
	await card(page, mila).click();
	await page.waitForURL((url) => url.pathname === '/');
	await page.getByRole('main').waitFor();
	await expectCooking(page, info, mila);

	// Signing out as mila leaves her card to sign in again; admin stays valid.
	const out = await openAccountMenu(page, isPhone(info));
	await (
		isPhone(info)
			? out.getByRole('button', { name: 'Sign out' })
			: out.getByRole('menuitem', { name: 'Sign out' })
	).click();
	await page.waitForURL((url) => url.pathname === '/switch');
	await expect(card(page, mila).locator('..')).toContainText('Sign in again');
	await expect(card(page, me.displayName).locator('..')).not.toContainText('Sign in again');

	// Admin's card signs in without a password; then mila is removed.
	await card(page, me.displayName).click();
	await page.waitForURL((url) => url.pathname === '/');
	await expectCooking(page, info, me.displayName);
	await openSwitch(page, info);
	await page.getByRole('button', { name: 'Edit' }).click();
	await page.getByRole('button', { name: `Remove ${mila}` }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
	await expect(card(page, mila)).toBeHidden();
	await page.reload();
	await expect(page.getByRole('heading', { name: 'Who’s cooking?' })).toBeVisible();
	await expect(card(page, mila)).toHaveCount(0);
});

test('a running cook timer survives a switch', { tag: '@desktop-only' }, async ({ page }, info) => {
	const token = uniqueToken();
	const first = await createFreshUser(page);
	const mila = await createFreshUser(page);
	await signIn(page, first);
	const me = (await (await page.request.get('/api/v1/auth/me')).json()) as { displayName: string };
	const fixture = loadFixture(0, 'de');
	const recipe = await createRecipe(page, { ...fixture, title: `${fixture.title} ${token}` });
	// Put mila on the device; she is then the one cooking.
	await page.goto('/switch');
	await page.getByText('Add a person').click();
	await page.getByLabel('Username').fill(mila);
	await page.getByLabel('Password').fill(devPassword(mila));
	await page.getByRole('button', { name: 'Sign in' }).click();
	await page.waitForURL((url) => url.pathname === '/');
	await page.getByRole('main').waitFor();

	await page.goto(`/recipes/${recipe.slug}/cook`);
	for (let i = 1; i < 3; i++) await page.getByRole('button', { name: 'Next' }).click();
	await page.getByRole('button', { name: /^Start timer: 15/ }).click();
	await expect(page.locator('[data-timer-dock]')).toBeVisible();

	// Cook mode has no menu, so the picker is reached by address.
	await page.goto('/switch');
	await card(page, me.displayName).click();
	await page.waitForURL((url) => url.pathname === '/');
	await page.getByRole('main').waitFor();
	await expectCooking(page, info, me.displayName);
	// The dock lives in cook mode only; the timer is still running there.
	await page.goto(`/recipes/${recipe.slug}/cook`);
	await expect(page.locator('[data-timer-dock]')).toBeVisible();
});

/** Signs out through the menu; with the person still known it lands on the picker. */
async function signOutHere(page: Page, info: TestInfo) {
	const menu = await openAccountMenu(page, isPhone(info));
	await (
		isPhone(info)
			? menu.getByRole('button', { name: 'Sign out' })
			: menu.getByRole('menuitem', { name: 'Sign out' })
	).click();
	await page.waitForURL((url) => url.pathname === '/switch');
}

test(
	'a deep link after the own session ran out lands there after signing in again',
	{
		tag: '@desktop-only'
	},
	async ({ page, browser }) => {
		const token = uniqueToken();
		const mila = `mila${token}`;
		await signIn(page);
		await createUser(page, { username: mila, role: 'user' });
		const fixture = loadFixture(0);
		const recipe = await createRecipe(page, { ...fixture, title: `${fixture.title} ${token}` });
		// A device that knows mila only, whose session is gone: a password
		// change elsewhere ends every other session of hers.
		await page.context().clearCookies();
		await signIn(page, mila);
		const elsewhere = await browser.newContext();
		const there = await elsewhere.newPage();
		await signIn(there, mila);
		const changed = await there.request.patch('/api/v1/auth/me', {
			data: { currentPassword: devPassword(mila), password: devPasswordNext(mila) }
		});
		expect(changed.ok()).toBe(true);
		await elsewhere.close();

		await page.goto(`/recipes/${recipe.slug}`);
		await page.waitForURL((url) => url.pathname === '/switch');
		await expect(card(page, mila).locator('..')).toContainText('Sign in again');
		await card(page, mila).click();
		await page.waitForURL((url) => url.pathname === '/login');
		await page.getByLabel('Password').fill(devPasswordNext(mila));
		await page.getByRole('button', { name: 'Sign in' }).click();
		await page.waitForURL((url) => url.pathname === `/recipes/${recipe.slug}`);
	}
);

test(
	'another open tab follows a switch and a sign-out',
	{ tag: '@desktop-only' },
	async ({ page }, info) => {
		// People of its own: the test signs the first one out.
		const first = await createFreshUser(page);
		const mila = await createFreshUser(page);
		await signIn(page, first);
		const me = (await (await page.request.get('/api/v1/auth/me')).json()) as {
			displayName: string;
		};
		await signIn(page, mila);
		const other = await page.context().newPage();
		await other.goto('/');
		await other.getByRole('main').waitFor();
		await expectCooking(other, info, mila);

		await page.goto('/switch');
		const reloaded = other.waitForEvent('load');
		await card(page, me.displayName).click();
		await reloaded;
		await expectCooking(other, info, me.displayName);

		await signOutHere(page, info);
		await other.waitForURL((url) => url.pathname === '/switch');
	}
);

test.describe('with motion', () => {
	test.use({ reducedMotion: 'no-preference' });

	test('a pick carries the splash into the app and clears it', async ({ page }, info) => {
		const mila = `mila${uniqueToken()}`;
		await signIn(page);
		const me = (await (await page.request.get('/api/v1/auth/me')).json()) as {
			displayName: string;
		};
		await createUser(page, { username: mila, role: 'user' });
		// Signed in on the same page, so admin stays on the device beside her.
		await signIn(page, mila);

		await page.goto('/switch');
		await card(page, me.displayName).click();
		await page.waitForURL((url) => url.pathname === '/');
		// The reload opens under the splash's ground (app.html), which closes
		// into the avatar and clears.
		await expect(page.locator('html')).not.toHaveAttribute('data-arrival');
		await expect
			.poll(() =>
				page.evaluate(() => getComputedStyle(document.documentElement, '::after').content)
			)
			.toBe('none');
		await expectCooking(page, info, me.displayName);

		// One-shot: a reload later shows nothing.
		await page.reload();
		await page.getByRole('main').waitFor();
		await expect(page.locator('html')).not.toHaveAttribute('data-arrival');

		// The reload replaced the picker's entry: Back does not open it again.
		await page.goBack();
		await expect(page).not.toHaveURL(/\/switch/);
	});
});
