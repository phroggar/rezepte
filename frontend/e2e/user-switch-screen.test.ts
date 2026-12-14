import { expect, test, type Page } from '@playwright/test';
import type { DeviceAccount } from '../src/lib/api/auth';
import { daysAgo, frames, login, stubOidc, type Refusal } from './helpers';

// "Who's cooking?" against mocked device accounts, and the ways there: the
// entry row in the account menu and the phone's You sheet, the add mode of
// /login, and where a 401 leads. The service side lives in auth.test.ts and
// user-switch.test.ts; here only the screens' own behavior counts.
const LONG = 'Maximiliane-Friederike Sophie von Hohenzollern-Sigmaringen';

/** The device's two other people, last seen counted back from `now`. */
const accounts = (now: Date): DeviceAccount[] => [
	{
		id: 'u-jo',
		username: 'jo',
		displayName: 'Jo',
		color: 'rose',
		avatarId: null,
		expired: false,
		lastSeenAt: daysAgo(1, now)
	},
	{
		id: 'u-max',
		username: 'max',
		displayName: LONG,
		color: 'plum',
		avatarId: null,
		expired: true,
		lastSeenAt: daysAgo(31, now)
	}
];

/** Mocks the device's accounts and the switch; returns the calls made. */
async function mockDevice(
	page: Page,
	answer: {
		list?: DeviceAccount[];
		status?: number;
		code?: Refusal['code'];
		/** Holds the switch's answer until it settles. */
		hold?: Promise<void>;
	} = {}
) {
	const calls: string[] = [];
	// One instant for the stub and the page, which counts "yesterday" from it.
	const now = new Date();
	await page.clock.setFixedTime(now);
	await page.route('**/api/v1/auth/accounts', (route) => {
		calls.push('GET /accounts');
		return route.fulfill({ json: answer.list ?? accounts(now) });
	});
	await page.route('**/api/v1/auth/accounts/*', (route) => {
		calls.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
		return route.fulfill({ status: 204 });
	});
	await page.route('**/api/v1/auth/switch', async (route) => {
		calls.push(`POST /switch ${route.request().postDataJSON().userId}`);
		await answer.hold;
		// The real session stays admin's; the screen only has to reload onto `next`.
		if (answer.status)
			await route.fulfill({
				status: answer.status,
				json: {
					status: answer.status,
					errors: answer.code ? [{ location: '', code: answer.code }] : []
				}
			});
		else await route.fulfill({ json: { id: 'u-jo', displayName: 'Jo' } });
	});
	return calls;
}

const cards = (page: Page) => page.getByRole('list').getByRole('listitem');

async function openEntry(page: Page, isMobile: boolean) {
	if (isMobile) {
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('button', { name: 'You', exact: true })
			.click();
		return page
			.getByRole('dialog')
			.getByRole('link', { name: /Who’s cooking\?|Sign in another person/ });
	}
	await page.getByRole('button', { name: 'Account menu' }).click();
	return page.getByRole('menuitem', { name: /Who’s cooking\?|Sign in another person/ });
}

test.beforeEach(async ({ page }) => {
	// CI's Dex adds a button to /login; the screens here are read without it.
	await stubOidc(page);
	await login(page);
});

test(
	'lists the active person first, then the device, then "Add a person"',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await mockDevice(page);
		await page.goto('/switch');
		await expect(page.getByRole('heading', { name: 'Who’s cooking?' })).toBeVisible();
		await expect(cards(page)).toHaveCount(4);
		await expect(cards(page).nth(0)).toContainText('Cooking now');
		await expect(cards(page).nth(1)).toContainText('Jo');
		await expect(cards(page).nth(1)).toContainText('Here yesterday');
		await expect(cards(page).nth(2)).toContainText('Sign in again');
		await expect(cards(page).nth(3)).toContainText('Add a person');
	}
);

test(
	'an expired card asks for the password again, keeping where it was going',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await mockDevice(page);
		await page.goto('/switch?next=%2Flists');
		await expect(page.getByRole('link', { name: /Add a person/ })).toHaveAttribute(
			'href',
			'/login?add=1&next=%2Flists'
		);
		await page.getByTitle(LONG).click();
		await page.waitForURL(/\/login\?add=1&username=max&next=%2Flists$/);
	}
);

test(
	'editing shows a labeled × and removes after the confirmation',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const calls = await mockDevice(page);
		await page.goto('/switch');
		const toggle = page.getByRole('button', { name: 'Edit' });
		await toggle.click();
		await expect(page.getByRole('button', { name: 'Done' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(2);
		await expect(page.getByText('Add a person')).toBeHidden();

		await page.getByRole('button', { name: 'Remove Jo' }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('Remove from this device?');
		await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(page.getByTitle('Jo', { exact: true })).toBeHidden();
		expect(calls).toContain('DELETE /api/v1/auth/accounts/u-jo');
	}
);

test('a double tap on Remove removes once', { tag: '@desktop-only' }, async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	const calls = await mockDevice(page);
	await page.goto('/switch');
	await page.getByRole('button', { name: 'Edit' }).click();
	await page.getByRole('button', { name: 'Remove Jo' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).dblclick();
	await expect(page.getByTitle('Jo', { exact: true })).toBeHidden();
	await expect(page.getByRole('dialog')).toBeHidden();
	expect(calls.filter((c) => c.startsWith('DELETE'))).toEqual([
		'DELETE /api/v1/auth/accounts/u-jo'
	]);
});

test('picking a card switches and opens the app', { tag: '@desktop-only' }, async ({ page }) => {
	// Held, so the splash stays up until it is seen.
	let release!: () => void;
	const calls = await mockDevice(page, { hold: new Promise((done) => (release = done)) });
	await page.goto('/switch');
	await page.getByTitle('Jo', { exact: true }).click();
	await expect(page.getByText('Hello, Jo!')).toBeVisible();
	release();
	await page.waitForURL((url) => url.pathname === '/');
	expect(calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /switch u-jo']);
});

test(
	'a long name is clamped to two lines and 320px never scrolls sideways',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await mockDevice(page);
		await page.setViewportSize({ width: 320, height: 700 });
		await page.goto('/switch');
		const name = page.getByTitle(LONG).locator('[data-name]');
		await expect(name).toBeVisible();
		await expect.poll(() => name.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
		await expect
			.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
			.toBe(true);
	}
);

test(
	'after a remove the focus moves to the next card, then to the heading',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await mockDevice(page);
		await page.goto('/switch');
		await page.getByRole('button', { name: 'Edit' }).click();
		await page.getByRole('button', { name: 'Remove Jo' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(page.getByRole('button', { name: `Remove ${LONG}` })).toBeFocused();
		await page.keyboard.press('Enter');
		await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(page.getByRole('heading', { name: 'Who’s cooking?' })).toBeFocused();
	}
);

test(
	'a session that ran out since the list loaded asks for the password',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await mockDevice(page, { status: 409, code: 'session_ended' });
		await page.goto('/switch?next=%2Flists');
		await page.getByTitle('Jo', { exact: true }).click();
		await page.waitForURL(/\/login\?add=1&username=jo&next=%2Flists$/);
	}
);

test(
	'an account gone from the device reloads the list',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const calls = await mockDevice(page, { status: 404, code: 'not_found' });
		await page.goto('/switch');
		await page.getByTitle('Jo', { exact: true }).click();
		await expect.poll(() => calls.filter((c) => c === 'GET /accounts').length).toBe(2);
		await expect(page.getByText('Hello, Jo!')).toBeHidden();
		await page.getByTitle('Jo', { exact: true }).click();
		await expect.poll(() => calls.filter((c) => c === 'GET /accounts').length).toBe(3);
	}
);

test(
	'the pick runs its view transition and leaves nothing named behind',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		let release!: () => void;
		await mockDevice(page, { hold: new Promise((done) => (release = done)) });
		await page.goto('/switch');
		await page.getByTitle('Jo', { exact: true }).click();
		await expect(page.getByText('Hello, Jo!')).toBeVisible();
		// The page behind the splash takes no keys while the switch is out.
		await expect(page.locator('main')).toHaveAttribute('inert');
		// The grow settles while the switch is still held: the reload that
		// follows the answer would take the page under the checks.
		await expect
			.poll(() =>
				page.evaluate(() => ({
					switching: document.documentElement.dataset.switching,
					named: [...document.querySelectorAll<HTMLElement>('*')].filter(
						(el) => el.style.viewTransitionName
					).length
				}))
			)
			.toEqual({ switching: undefined, named: 0 });
		await expect(page.getByText('Hello, Jo!')).toBeVisible();
		release();
	}
);

test(
	'a pick onto a page outside the app leaves no arrival behind',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await mockDevice(page);
		await page.goto('/switch?next=%2Fapi%2Fv1%2Fsettings');
		await page.getByTitle('Jo', { exact: true }).click();
		await page.waitForURL((url) => url.pathname === '/api/v1/settings');
		await frames(page);
		const arrival = await page.evaluate(() => sessionStorage.getItem('rezepte-arrival'));
		expect(arrival).toBeNull();
	}
);

// The add login replaces the picker and its way back replaces the login,
// so the picker's × still returns to where it was opened.
test('the way back from adding a person keeps the × going to the app', async ({
	page,
	isMobile
}) => {
	await mockDevice(page);
	await page.goto('/lists');
	await (await openEntry(page, isMobile)).click();
	await page.getByText('Add a person').click();
	await expect(page).toHaveURL(/\/login\?add=1/);
	await page.getByRole('link', { name: /Back to .Who’s cooking\?./ }).click();
	await expect(page.getByRole('heading', { name: 'Who’s cooking?' })).toBeVisible();
	await page.getByRole('button', { name: 'Close' }).click();
	await expect(page).toHaveURL(/\/lists$/);
});

test('the close × folds the cards away and goes back once', async ({ page, isMobile }) => {
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await mockDevice(page);
	// Within the app, so the page's own back stays in this document.
	await page.goto('/lists');
	await (await openEntry(page, isMobile)).click();
	await expect(cards(page)).toHaveCount(4);
	await page.evaluate(() => {
		const w = window as unknown as { backs: number };
		w.backs = 0;
		addEventListener('popstate', () => w.backs++);
	});
	// A double tap during the exit must not go back twice.
	await page.getByRole('button', { name: 'Close' }).dblclick();
	await expect(page).toHaveURL(/\/lists$/);
	await expect(page.getByRole('heading', { name: 'Who’s cooking?' })).toBeHidden();
	await frames(page);
	const backs = await page.evaluate(() => (window as unknown as { backs: number }).backs);
	expect(backs).toBe(1);
});

test(
	"the × after the add mode's way back still returns to the app",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await mockDevice(page);
		await page.goto('/lists');
		await page.goto('/switch');
		await page.getByText('Add a person').click();
		await page.getByRole('link', { name: /Back to .Who’s cooking\?./ }).click();
		await page.getByRole('button', { name: 'Close' }).click();
		await page.waitForURL((url) => url.pathname === '/lists');
	}
);

test('the entry row names the other people, and offers adding when there are none', async ({
	page,
	isMobile
}) => {
	await mockDevice(page);
	let row = await openEntry(page, isMobile);
	await expect(row).toContainText('Who’s cooking?');
	await expect(row.getByText('J', { exact: true })).toBeVisible();

	// Registered before the reload, so the page's next look at the device
	// meets nobody; the row reads "Sign in another person" before it looks
	// too, so the check waits for that answer first.
	const calls = await mockDevice(page, { list: [] });
	await page.reload();
	row = await openEntry(page, isMobile);
	await expect.poll(() => calls).toContain('GET /accounts');
	await frames(page);
	await expect(row).toContainText('Sign in another person');
});

test('the add mode of the login page prefills the name and goes back to the picker', async ({
	page,
	isMobile
}) => {
	await page.goto('/login?add=1&username=mila');
	await expect(page.getByRole('heading', { name: 'Sign in another person' })).toBeAttached();
	await expect(page.getByLabel('Username')).toHaveValue('mila');
	// A phone focuses nothing here: auth.test.ts's phone login owns that.
	if (!isMobile) await expect(page.getByLabel('Password')).toBeFocused();
	await expect(page.getByRole('link', { name: /Back to .Who’s cooking\?./ })).toHaveAttribute(
		'href',
		'/switch'
	);
});

test(
	'a 401 goes to the picker when the device knows someone, else to the login',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.route('**/api/v1/auth/me', (route) => route.fulfill({ status: 401, json: {} }));
		await mockDevice(page);
		await page.goto('/');
		await expect(page).toHaveURL(/\/switch\?next=%2F$/);

		await mockDevice(page, { list: [] });
		await page.goto('/');
		await expect(page).toHaveURL(/\/login\?next=%2F/);
	}
);

// The shell is loaded; the next page's call is the one that finds the
// session gone, so this is the API client's 401, not the root load's.
test(
	'a 401 mid-use goes to the picker and back to the page after the switch',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// Desktop only: the lists link it follows sits in the desktop top bar.
		await mockDevice(page);
		await page.route(
			(url) => url.pathname.startsWith('/api/v1/') && url.pathname !== '/api/v1/auth/accounts',
			(route) => route.fulfill({ status: 401, json: {} })
		);
		// A human tap: the press preloads the page, and its 401 is back before the
		// finger lifts. The load leaves the redirect to the page, whose address is
		// then the place, not the page left.
		const link = page.getByRole('banner').getByRole('link', { name: /^Lists/ });
		const denied = page.waitForResponse((r) => r.url().includes('/api/v1/') && r.status() === 401);
		await link.dispatchEvent('mousedown');
		await denied;
		await frames(page);
		await expect(page).not.toHaveURL(/\/switch/);
		await link.click();
		await expect(page).toHaveURL(/\/switch\?next=%2Flists$/);
		await expect(page.getByRole('heading', { name: 'Who’s cooking?' })).toBeVisible();
		// Nobody is active here, so there is no × that would bounce straight back.
		await expect(page.getByRole('button', { name: 'Close' })).toHaveCount(0);

		await page.unrouteAll();
		await mockDevice(page);
		await page.getByRole('button', { name: /Jo/ }).click();
		await page.waitForURL((url) => url.pathname === '/lists');
	}
);
