import { expect, test, type Page } from '@playwright/test';
import {
	createFreshUser,
	createUser,
	devPassword,
	frames,
	isPhone,
	login,
	loginFresh,
	openLoginSheet,
	pinLocale,
	type Refusal,
	setOwnAvatarViaApi,
	signIn,
	signInByForm,
	signOut,
	stubOidc,
	tinyPng,
	uniqueToken
} from './helpers';

/** Whether nothing has the focus: read once, after `frames()`. */
const nothingFocused = (page: Page) =>
	page.evaluate(() => document.activeElement === document.body);

test('redirects anonymous users to login', { tag: '@desktop-only' }, async ({ page }) => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/login\?next=%2F/);
});

// SvelteKit 3's goto rejects a path without a route, and the login form read
// that rejection as a failed sign-in: signed in, yet told it went wrong.
test(
	'a sign-in towards a page that does not exist lands on its 404',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// A person of its own: nobody else signs this name in, so no throttle race.
		const username = await createFreshUser(page);
		await pinLocale(page);
		await page.goto('/nope');
		await expect(page).toHaveURL('/login?next=%2Fnope');
		// The form, not the API: the redirect after it is what broke.
		await openLoginSheet(page);
		await page.getByLabel('Username').fill(username);
		await page.getByLabel('Password').fill(devPassword(username));
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(page).toHaveURL('/nope');
		await expect(page.getByRole('heading', { name: 'This page isn’t in the book' })).toBeVisible();
		await expect(page.getByRole('alert')).toHaveCount(0);
	}
);

// A failed session load (the server unreachable) fails the root layout, which
// SvelteKit would answer with its bare built-in page; ours offers a retry. An
// unknown path takes another way through SvelteKit (+layout.ts), so both.
test(
	'an unreachable server shows the error page, and trying again recovers',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await signIn(page);
		await page.route('**/api/v1/auth/me', (route) => route.abort());
		for (const path of ['/', '/nope']) {
			await page.goto(path);
			await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
		}
		await page.unroute('**/api/v1/auth/me');
		await page.getByRole('button', { name: 'Try again' }).click();
		await expect(page.getByRole('heading', { name: 'This page isn’t in the book' })).toBeVisible();
		await page.getByRole('link', { name: 'Back to recipes' }).click();
		await expect(page.getByRole('heading', { name: 'Something went wrong' })).toHaveCount(0);
		await expect(page).toHaveURL('/');
	}
);

test('rejects a wrong password', { tag: '@desktop-only' }, async ({ page }) => {
	await signInByForm(page, await createFreshUser(page), 'wrong');
	await expect(page.getByRole('alert')).toContainText('That username or password is wrong');
	await expect(page).toHaveURL(/\/login/);
});

test(
	'a name too long to be one reads as a wrong sign-in, not a fault',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await signInByForm(page, 'n'.repeat(70), 'wrong');
		await expect(page.getByRole('alert')).toContainText('That username or password is wrong');
		await expect(page.locator('#username')).toHaveAttribute('aria-invalid', 'true');
		// One bubble under both fields, and each field points at it.
		await expect(page.locator('#password')).toHaveAccessibleDescription(
			/^That username or password is wrong/
		);
		await expect(page.locator('#login-error')).toHaveAttribute('data-severity', 'error');
	}
);

// The lock itself is the service's (TestLoginLocksAnUnknownNameToo); here
// only what the form says once the service answers it.
test(
	'explains a sign-in locked after too many failures',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.route('**/api/v1/auth/login', (route) =>
			route.fulfill({
				status: 429,
				json: { status: 429, errors: [{ code: 'rate_limited' }] satisfies Partial<Refusal>[] }
			})
		);
		await signInByForm(page, `locked${uniqueToken()}`, 'wrong');
		await expect(page.getByRole('alert')).toHaveText(
			'Too many failed attempts. Wait a little, then try again.'
		);
	}
);

test('logs in, survives reload, logs out', { tag: '@desktop-only' }, async ({ page }, testInfo) => {
	// A person of its own: signing the worker's admin out would end its session.
	await loginFresh(page);
	// Being on the overview is the proof: an anonymous visitor is bounced to
	// /login by the session guard, so the headline can only render signed in.
	await expect(page).toHaveURL('/');
	const headline = page.getByRole('heading', { name: 'What are we cooking today?' });
	await expect(headline).toBeVisible();
	await page.reload();
	await expect(page).toHaveURL('/');
	await expect(headline).toBeVisible();
	await signOut(page, testInfo);
	await expect(page).toHaveURL(/\/login/);
});

// A password manager fills and saves by these attributes alone, and a phone
// keyboard that capitalized "sam" to "Sam" would fail the login.
test('the login form speaks to password managers', { tag: '@desktop-only' }, async ({ page }) => {
	await stubOidc(page);
	await page.goto('/login');
	const username = page.getByLabel('Username');
	await expect(username).toHaveAttribute('autocomplete', 'username');
	await expect(username).toHaveAttribute('autocapitalize', 'none');
	await expect(username).toHaveAttribute('spellcheck', 'false');
	await expect(page.getByLabel('Password')).toHaveAttribute('autocomplete', 'current-password');
});

// The page has one job, so it saves the click into its first field.
// The phone opens on a cover instead.
test('the login form starts in the username field', { tag: '@desktop-only' }, async ({ page }) => {
	await stubOidc(page);
	await page.goto('/login');
	await expect(page.getByLabel('Username')).toBeFocused();
});

test(
	'the password change names the account it belongs to',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await signIn(page);
		await page.goto('/settings');
		await page.getByRole('button', { name: 'Change password' }).click();
		const account = page.locator('input[autocomplete="username"]');
		await expect(account).toHaveValue('admin');
		await expect(account).toBeHidden();
		await expect(page.getByLabel('New password', { exact: true })).toHaveAttribute(
			'autocomplete',
			'new-password'
		);
	}
);

test(
	"the browser's bar keeps the app's ground, signed in or not",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const bar = (scheme: 'light' | 'dark') =>
			page.locator(`meta[name="theme-color"][data-scheme="${scheme}"]`);
		await page.goto('/login');
		await expect(bar('light')).toHaveAttribute('content', '#f4ede2');
		await login(page);
		await expect(bar('light')).toHaveAttribute('content', '#f4ede2');
		await expect(bar('dark')).toHaveAttribute('content', '#1c1612');
	}
);

test('the login page says once who signed out, by initial and name', async ({
	page,
	browser,
	baseURL
}, testInfo) => {
	const name = `bye${uniqueToken()}`.toLowerCase();
	// The account is made from a browser of its own: signing admin in on this
	// page too would leave admin on the device, and sign-out would then lead
	// to the picker instead of the login.
	const owner = await browser.newContext({ baseURL });
	const ownerPage = await owner.newPage();
	await login(ownerPage);
	await createUser(ownerPage, { username: name, role: 'user' });
	await owner.close();
	await login(page, name);
	// A photo, which the public login page must not show.
	await setOwnAvatarViaApi(page, tinyPng([30, 140, 90]));
	await signOut(page, testInfo);
	await expect(page).toHaveURL(/\/login/);
	const notice = page.getByRole('status').filter({ hasText: `Signed out: ${name}` });
	await expect(notice).toBeVisible();
	await expect(notice.getByText(name.charAt(0).toUpperCase(), { exact: true })).toBeVisible();
	await expect(notice.locator('img')).toHaveCount(0);
	if (isPhone(testInfo)) {
		// The line stands on the cover, outside the sheet.
		await expect(page.locator('[data-auth-cover]').getByRole('status')).toContainText(name);
		await expect(page.getByLabel('Username')).toBeHidden();
		await openLoginSheet(page);
	}
	await expect(page.getByLabel('Username')).toHaveValue('');

	await page.reload();
	await openLoginSheet(page);
	await expect(page.getByLabel('Username')).toBeVisible();
	await expect(page.getByText(`Signed out: ${name}`)).toHaveCount(0);
});

// A name longer than the server takes is answered as any other: no cap,
// no count, no error that tells names apart.
test(
	'forgot-password answers a name too long like any other',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await pinLocale(page);
		await page.route('**/api/v1/auth/password', (route) =>
			route.request().method() === 'GET'
				? route.fulfill({ json: { available: true } })
				: route.continue()
		);
		await page.goto('/forgot-password');
		const login = 'x'.repeat(300);
		await page.getByLabel('Username or email').fill(login);
		await expect(page.getByLabel('Username or email')).toHaveValue(login);
		await page.getByRole('button', { name: 'Send link' }).click();
		await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	}
);

// Below lg the login opens on a cover, and the form waits in a sheet behind it.
// A sign-in ends as a switch does (#lib/arrival.ts): the form grows into the
// greeting in the person's color, and the reload closes that color into the
// avatar. A person of their own, so the form meets no throttle race on admin.
test.describe('the arrival after a sign-in', () => {
	// The arrival is motion: under reduced motion it never runs.
	test.use({ reducedMotion: 'no-preference' });

	async function signInAsNew(page: Page) {
		await signIn(page);
		const username = `mila${uniqueToken()}`;
		await createUser(page, { username, role: 'user', displayName: 'Mila Probe' });
		await page.context().clearCookies();
		await pinLocale(page);
		await page.goto('/login');
		await openLoginSheet(page);
		await page.getByLabel('Username').fill(username);
		await page.getByLabel('Password').fill(devPassword(username));
		// Kept over the reload in this tab: whether the greeting ever showed.
		await page.evaluate(() =>
			new MutationObserver(() => {
				if (document.body.textContent?.includes('Hello, Mila!'))
					sessionStorage.setItem('saw-hello', '1');
			}).observe(document.body, { subtree: true, childList: true })
		);
		await page.getByRole('button', { name: 'Sign in' }).click();
	}

	test('greets by first name, then closes into the avatar', async ({ page }) => {
		// `closing` lasts 450ms from the reload's first frames, which a check
		// after `waitForURL` can miss: each document records it as it comes.
		await page.addInitScript(() =>
			// The document, not <html>: an init script can run before it exists.
			new MutationObserver(() => {
				if (document.documentElement?.dataset.arrival === 'closing')
					sessionStorage.setItem('saw-closing', '1');
			}).observe(document, { subtree: true, attributeFilter: ['data-arrival'] })
		);
		await signInAsNew(page);
		// The greeting lasts 900ms before the reload: `saw-hello` below records it.
		await page.waitForURL('/');
		const html = page.locator('html');
		await expect(html).not.toHaveAttribute('data-arrival');
		const seen = (key: string) => page.evaluate((key) => sessionStorage.getItem(key), key);
		await expect.poll(() => seen('saw-closing')).toBe('1');
		// The watch the reduced-motion test relies on saw it too.
		await expect.poll(() => seen('saw-hello')).toBe('1');
	});

	test.describe('under reduced motion', { tag: '@desktop-only' }, () => {
		test.use({ reducedMotion: 'reduce' });

		test('neither greets nor arrives', async ({ page }) => {
			await signInAsNew(page);
			await page.waitForURL('/');
			await page.getByRole('main').waitFor();
			await expect(page.locator('html')).not.toHaveAttribute('data-arrival');
			await frames(page);
			const sawHello = await page.evaluate(() => sessionStorage.getItem('saw-hello'));
			expect(sawHello).toBeNull();
		});
	});

	// The reload replaces the login's entry: Back leaves the app's start
	// instead of opening the finished sign-in again.
	test('leaves no login behind to go back to', { tag: '@desktop-only' }, async ({ page }) => {
		await signInAsNew(page);
		await page.waitForURL('/');
		await page.getByRole('main').waitFor();
		await page.goBack();
		await expect(page).not.toHaveURL(/\/login/);
	});
});

// The cover is phone only.
test.describe('the phone login', { tag: '@mobile-only' }, () => {
	test.beforeEach(async ({ page }) => {
		await pinLocale(page);
		// CI's Dex adds a button to the cover; the tests below measure the page without it.
		await stubOidc(page);
	});

	const cover = (page: Page) => page.locator('[data-auth-cover]');
	const coverButton = (page: Page) => cover(page).getByRole('button', { name: 'Sign in' });
	const sheet = (page: Page) => page.getByRole('dialog', { name: 'Sign in' });

	test('the phone login opens on a cover with no field focused', async ({ page }) => {
		await page.goto('/login');
		await expect(coverButton(page)).toBeVisible();
		await expect(page.getByLabel('Username')).toBeHidden();
		await frames(page);
		expect(await nothingFocused(page)).toBe(true);
	});

	test('tapping Sign in raises the sheet with the username focused', async ({ page }) => {
		await page.goto('/login');
		await expect(coverButton(page)).toBeVisible();
		// Click and read the focus in one synchronous call: iOS raises the
		// keyboard only for a focus inside the tap, and a poll would pass a late one.
		const focused = await page.evaluate(() => {
			document.querySelector<HTMLElement>('[data-auth-cover]')?.querySelector('button')?.click();
			return document.activeElement?.id;
		});
		expect(focused).toBe('username');
		await expect(sheet(page)).toBeVisible();
		await expect(page.locator('[data-auth-page][role="dialog"][aria-modal="true"]')).toBeVisible();
	});

	test('Enter in the username moves to the password', async ({ page }) => {
		await page.goto('/login');
		await openLoginSheet(page);
		await page.getByLabel('Username').fill('admin');
		await page.keyboard.press('Enter');
		await expect(page.getByLabel('Password')).toBeFocused();
		await expect(page).toHaveURL(/\/login$/);
		await expect(page.getByRole('alert')).toHaveCount(0);
	});

	test('the sheet closes on Escape and on a tap on the painting', async ({ page }) => {
		await page.goto('/login');
		await openLoginSheet(page);
		const username = page.locator('#username');
		const before = await username.elementHandle();
		const closers = [
			() => page.keyboard.press('Escape'),
			() => page.locator('[data-auth-plate]').click({ position: { x: 20, y: 20 } })
		];
		for (const close of closers) {
			await close();
			await expect(sheet(page)).toBeHidden();
			await expect(coverButton(page)).toBeFocused();
			await coverButton(page).click();
			await expect(page.getByLabel('Username')).toBeFocused();
			// The same node, so what was typed and the password manager's fill survive.
			const after = await username.elementHandle();
			const same = await page.evaluate(([a, b]) => a === b, [before, after]);
			expect(same).toBe(true);
		}
	});

	test('a wrong password shows the error inside the sheet and the page does not scroll', async ({
		page
	}) => {
		await page.goto('/login');
		await openLoginSheet(page);
		await page.getByLabel('Username').fill(`nobody${uniqueToken()}`);
		await page.getByLabel('Password').fill('wrong');
		await page.getByRole('button', { name: 'Sign in' }).click();
		const alert = sheet(page).getByRole('alert');
		await expect(alert).toContainText('That username or password is wrong');
		await expect(page.locator('#password')).toBeFocused();
		const scroll = await page.evaluate(() => {
			const el = document.scrollingElement!;
			return { top: el.scrollTop, over: el.scrollHeight - el.clientHeight };
		});
		expect(scroll.top).toBe(0);
		expect(scroll.over).toBeLessThanOrEqual(0);
	});

	// CI renders the cover with its provider's button (Dex): it still fits
	// the screen without a scroll.
	test('the cover holds the provider button without scrolling', async ({ page }) => {
		// Registered after the describe's stub, so this answer wins.
		await stubOidc(page, 'Dex');
		await page.goto('/login');
		await expect(cover(page).getByRole('button', { name: 'Continue with Dex' })).toBeVisible();
		await expect(coverButton(page)).toBeVisible();
		await expect
			.poll(() =>
				page.evaluate(() => {
					const el = document.scrollingElement!;
					return el.scrollHeight - el.clientHeight;
				})
			)
			.toBeLessThanOrEqual(0);
	});

	test('the grip closes the sheet on a tap and on a pull', async ({ page }) => {
		await page.goto('/login');
		await openLoginSheet(page);
		const grip = sheet(page).getByRole('button', { name: 'Close' });
		await grip.click();
		await expect(sheet(page)).toBeHidden();
		await expect(coverButton(page)).toBeFocused();

		await coverButton(page).click();
		// Open: the sheet has risen and handed the focus to its first field.
		await expect(page.getByLabel('Username')).toBeFocused();
		await frames(page);
		// A real finger: a mouse ignores the grip's touch-action.
		const box = (await grip.boundingBox())!;
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
		for (let step = 1; step <= 10; step++)
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ x, y: y + step * 30 }]
			});
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(sheet(page)).toBeHidden();
		await expect(coverButton(page)).toBeFocused();
		// The pull's transform is gone with the sheet, not left on the cover.
		await expect(page.locator('[data-auth-page]')).toHaveCSS('transform', 'none');
	});

	// Every move of the frame's contents, then a frame for the ResizeObserver.
	const settled = (page: Page) =>
		page.evaluate(async () => {
			await new Promise(requestAnimationFrame);
			await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})));
		});

	test('with the painting gone the heading wears the mascot and the lead', async ({ page }) => {
		await page.goto('/login');
		await openLoginSheet(page);
		const main = page.locator('main');
		const heading = page.locator('#login-title');
		const header = () =>
			heading.evaluate((el) => ({
				mascot: getComputedStyle(el, '::before').width,
				image: getComputedStyle(el, '::before').backgroundImage,
				lead: getComputedStyle(el, '::after').content,
				leadShown: getComputedStyle(el, '::after').opacity
			}));
		await expect(main).not.toHaveAttribute('data-flat');
		await settled(page);
		await expect.poll(header).toMatchObject({ mascot: '0px', leadShown: '0' });

		// The keyboard's stand-in: too short for the painting.
		await page.getByLabel('Username').focus();
		await page.setViewportSize({ width: 360, height: 468 });
		await expect(main).toHaveAttribute('data-flat');
		await settled(page);
		await expect.poll(header).toEqual({
			mascot: '56px',
			image: expect.stringContaining('rezepte-mascot'),
			lead: '"Welcome back." / ""',
			leadShown: '1'
		});
		// Decorative: the dialog is still named by the heading alone.
		await expect(sheet(page)).toBeVisible();
	});

	// Gboard adds its number row in a password, so the keyboard changes
	// height between the two fields: that only moves the sheet, never what is
	// in it, and a plate collapsed while typing stays collapsed. It starts
	// too flat and grows to where the plate would fit again (700px): from a
	// height that stays too flat anyway, the test would pass without the
	// stickiness it is there for.
	test('a keyboard changing height while typing moves the sheet, never its contents', async ({
		page
	}) => {
		await page.goto('/login');
		await openLoginSheet(page);
		const main = page.locator('main');
		await page.getByLabel('Username').focus();
		await page.setViewportSize({ width: 360, height: 470 });
		await expect(main).toHaveAttribute('data-flat');
		await settled(page);
		// The card's insides, relative to the card's top, in whole pixels: a
		// transform that has all but settled leaves a fraction behind.
		const layout = () =>
			page.locator('[data-auth-card]').evaluate((card) => {
				const top = card.getBoundingClientRect().top;
				const at = (q: string) => {
					const r = card.querySelector(q)!.getBoundingClientRect();
					return [Math.round(r.top - top), Math.round(r.height)];
				};
				const h1 = card.querySelector('h1')!;
				return {
					heading: at('h1'),
					username: at('#username'),
					password: at('#password'),
					submit: at('button[type="submit"]'),
					lead: getComputedStyle(h1, '::after').opacity
				};
			});
		await expect.poll(async () => (await layout()).lead).toBe('1');
		const before = await layout();

		await page.getByLabel('Password').focus();
		await page.setViewportSize({ width: 360, height: 700 });
		await expect(main).toHaveAttribute('data-flat');
		await settled(page);
		expect(await layout()).toEqual(before);

		// Focus gone, the plate comes back where it fits, with no resize.
		await page.getByLabel('Password').blur();
		await expect(main).not.toHaveAttribute('data-flat');
		await settled(page);
		await expect.poll(async () => (await layout()).lead).toBe('0');
	});

	// It focuses nothing, a name passed along or not: without a tap iOS
	// would not raise the keyboard anyway.
	test('adding a person opens in the sheet', async ({ page }) => {
		for (const query of ['add=1', 'add=1&username=mila'])
			await test.step(query, async () => {
				await page.goto(`/login?${query}`);
				await expect(sheet(page)).toBeVisible();
				await expect(page.getByRole('heading', { name: 'Sign in another person' })).toBeVisible();
				await expect(page.getByLabel('Username')).toHaveValue(query.includes('mila') ? 'mila' : '');
				await frames(page);
				expect(await nothingFocused(page)).toBe(true);
			});
	});
});
