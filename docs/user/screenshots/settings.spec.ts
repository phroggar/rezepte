import path from 'node:path';
import { expect, test } from '@playwright/test';
import { configureMail, isMobile, look, offerInstall, prepare, shot, turnMailOff } from './helpers';

test('settings', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings');
	await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible();
	await shot(page, 'settings');
});

// Headless Chromium never offers an install, so the page is handed a prompt
// first; the card then lists what the app gives.
test('settings-app', async ({ page }, testInfo) => {
	await offerInstall(page);
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings');
	await expect(page.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
	// Centered, so neither the phone's sticky header nor its bottom navigation
	// covers the card.
	await page
		.getByRole('heading', { name: 'Rezepte as an app' })
		.evaluate((el) => el.closest('section')?.scrollIntoView({ block: 'center' }));
	// The About card below prints the build's version, which changes with every
	// commit; a fixed one keeps the picture stable.
	await page
		.getByText(/^Version /)
		.evaluate((el) => {
			el.textContent = 'Version 1.2.0';
		});
	await shot(page, 'settings-app');
});

test('avatar-crop', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings');
	// Jonas's demo picture: embedded for the demo, but not set on anyone, so
	// the dialog shows a real photo and nothing is saved.
	await page
		.locator('input[type=file]')
		.setInputFiles(path.join(__dirname, '../../../service/internal/demo/avatars/jonas.jpg'));
	const dialog = page.getByRole('dialog', { name: 'Crop the photo' });
	await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
	await shot(page, 'avatar-crop');
});

test('import-export', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/transfer');
	await expect(page.getByRole('heading', { name: 'Export' })).toBeVisible();
	await page.getByRole('checkbox').nth(0).check();
	await page.getByRole('checkbox').nth(2).check();
	await shot(page, 'import-export');
});

test('import-export-import', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// The demo's own first recipes, exported through the API: the slip then
	// shows what a real file looks like, "already here" marks included.
	const list = await (await page.request.get('/api/v1/recipes?limit=4&sort=title')).json();
	const zip = await page.request.post('/api/v1/export', {
		data: { recipeIds: list.items.map((r: { id: string }) => r.id) }
	});
	await page.goto('/settings/transfer');
	await page.getByLabel('Choose a file').setInputFiles({
		name: 'rezepte-2026-09-30.zip',
		mimeType: 'application/zip',
		buffer: await zip.body()
	});
	await expect(page.getByText('already here').first()).toBeVisible();
	await page.locator('#import').evaluate((el) => el.scrollIntoView({ block: 'start' }));
	await shot(page, 'import-export-import');
});

// The screenshot instance always has OIDC configured (docs/user/mise.toml),
// so the profile's sign-in row is there, unconnected, with the neutral
// provider name.
test('settings-signin', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings');
	const button = page.getByRole('button', { name: 'Connect single sign-on' });
	await expect(button).toBeVisible();
	// Centered, so neither the phone's sticky header nor its bottom navigation
	// covers the row.
	await button.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	await shot(page, 'settings-signin');
});

// The owner's page for the provider. The demo's stub provider listens on a
// random port and the redirect URI follows the worktree's port, so both would
// change between runs: their text is swapped for stable addresses before the
// shot (docs/memory/content/howtos/test-oidc.mdx).
test('sign-in-card', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/sign-in');
	const card = page.getByRole('region', { name: 'Sign-in' });
	await expect(card.getByText('On', { exact: true })).toBeVisible();
	await card.locator('span.text-caption').filter({ hasText: /^http:\/\/127\.0\.0\.1:\d+/ }).evaluate((el) => {
		el.textContent = 'https://auth.example.org';
	});
	await card.locator('code').evaluate((el) => {
		el.textContent = 'https://rezepte.example.org/api/v1/auth/oidc/callback';
	});
	await shot(page, 'sign-in-card');
});

test('api', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/api');
	// The endpoint count and the token state arrive from fetches after the
	// page renders; waiting for both keeps the picture from catching either
	// half-loaded.
	await expect(page.getByText(/^\d+ endpoints/)).toBeVisible();
	// The demo issues its admin three tokens; the list is drawn once their
	// tags are there.
	await expect(page.getByRole('list', { name: 'API tokens' }).getByRole('listitem').first()).toBeVisible();
	await shot(page, 'api');
});

test('token-mcp', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/api');
	await page.getByRole('button', { name: 'Create token' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Name').fill('MCP on the laptop');
	await dialog
		.getByRole('radiogroup', { name: 'Recipes' })
		.getByRole('radio', { name: 'Delete' })
		.click();
	await dialog.getByRole('button', { name: 'Create', exact: true }).click();
	const reveal = page.getByRole('dialog');
	await expect(reveal.getByRole('radio', { name: 'Claude Code' })).toBeVisible();
	await shot(page, 'token-mcp');
	// The projects share one instance and run one after another, so the
	// token this picture creates goes again, or the next project's `api`
	// picture would show one tag more. The demo's own tokens stay.
	const list = (await (await page.request.get('/api/v1/tokens')).json()) as {
		items: { id: string; name: string }[];
	};
	for (const token of list.items.filter((t) => t.name === 'MCP on the laptop')) {
		await page.request.delete(`/api/v1/tokens/${token.id}`);
	}
});

test('users', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// The demo seeds its admin, two members (mila, jonas) and a third,
	// noah, with an open setup link and no password, so the list needs
	// nothing created here.
	await page.goto('/settings/users');
	await expect(page.getByRole('listitem').filter({ hasText: 'mila' })).toBeVisible();
	await shot(page, 'users');
});

// The owner on a member's page: the head in Jonas' color, his account and
// his rights. Jonas has no picture in the demo, so the initial shows.
test('person', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/users/jonas');
	await expect(page.getByRole('button', { name: 'jonas’s role' })).toBeVisible();
	await shot(page, 'person');
});

test('user-create', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/users');
	await page.getByRole('button', { name: 'Add account' }).click();
	const dialog = page.getByRole('dialog');
	// The dialog focuses Username once it has opened; filling before that
	// let the focus land mid-typing and the address went into Username.
	// A touch screen keeps the keyboard down: the field is focused only with a mouse.
	if (!isMobile(testInfo)) await expect(dialog.getByLabel('Username')).toBeFocused();
	// Filled, so the picture shows what the address field is for.
	await dialog.getByLabel(/^Email/).fill('lena@example.org');
	await shot(page, 'user-create');
});

// "Add account" defaults to "Send a setup link", so finishing it here is
// what opens the dialog the shot is of. The screenshot instance has no mail
// server, so the create response gets the `mailedTo` a real send would add,
// and the shot shows the sent state.
test('setup-link-dialog', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	const address = 'lena@example.org';
	await page.route('**/api/v1/users', async (route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		const response = await route.fetch();
		const body = await response.json();
		body.setupLink = { ...body.setupLink, mailedTo: address };
		await route.fulfill({ response, json: body });
	});
	await page.goto('/settings/users');
	await page.getByRole('button', { name: 'Add account' }).click();
	if (!isMobile(testInfo)) await expect(page.getByLabel('Username')).toBeFocused();
	const username = `invited-${look(testInfo)}`;
	await page.getByLabel('Username').fill(username);
	await page
		.getByRole('dialog')
		.getByLabel(/^Email/)
		.fill(address);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	// Named, not just `getByRole('dialog')`: the create dialog it replaces can
	// still be mid-close, and the two would otherwise both match.
	await expect(page.getByRole('dialog', { name: `Setup link for ${username}` })).toBeVisible();
	await expect(page.getByText(`On its way to ${address}`)).toBeVisible();
	await shot(page, 'setup-link-dialog');
	// Gone again, so the people screenshots of the shared instance never list it.
	const users = (await (await page.request.get('/api/v1/users')).json()) as {
		items: { id: string; username: string }[];
	};
	const id = users.items.find((u) => u.username === username)?.id;
	await page.request.delete(`/api/v1/users/${id}`);
});

test('mail-card', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/mail');
	try {
		await configureMail(page);
		await page.reload();
		const card = page.getByRole('region', { name: 'Email' });
		await expect(card.getByText('Sending on')).toBeVisible();
		await shot(page, 'mail-card');
	} finally {
		await turnMailOff(page);
	}
});

test('mail-dialog', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/mail');
	try {
		await configureMail(page);
		await page.reload();
		await page.getByRole('region', { name: 'Email' }).getByRole('button', { name: 'Edit' }).click();
		await expect(page.getByRole('dialog', { name: 'Set up mail' })).toBeVisible();
		await shot(page, 'mail-dialog');
	} finally {
		await turnMailOff(page);
	}
});

test('settings-recipe-editing', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/users');
	// The card reads the setting after the page renders; the switch appears
	// once it has, so waiting for it keeps the skeleton off the picture.
	const toggle = page.getByRole('switch', {
		name: 'Only authors and admins edit recipes'
	});
	await expect(toggle).toBeVisible();
	// Centered, so neither the phone's sticky header nor its bottom navigation
	// covers the card.
	await toggle.evaluate((el) => el.closest('section')?.scrollIntoView({ block: 'center' }));
	await shot(page, 'settings-recipe-editing');
});

// Mila has an address, so "Send by mail" opens prefilled. The action is the
// setup-link row's on her page.
test('setup-link-send', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings/users/mila');
	try {
		await configureMail(page);
		await page.reload();
		await page.getByRole('button', { name: 'Create link' }).click();
		const dialog = page.getByRole('dialog', { name: /^Setup link for/ });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByLabel(/^Email/)).not.toHaveValue('');
		await shot(page, 'setup-link-send');
	} finally {
		await turnMailOff(page);
	}
});

// The demo admin's address is confirmed; the picture shows one waiting for
// its link, so the profile's /auth/me is answered with the mark taken off and
// a confirmation open.
test('profile-email-unconfirmed', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/settings');
	await configureMail(page);
	try {
		// A confirmation that went out yesterday and is good for six more days.
		const day = 24 * 60 * 60 * 1000;
		const sentAt = new Date(Date.now() - day).toISOString();
		const expiresAt = new Date(Date.now() + 6 * day).toISOString();
		await page.route('**/api/v1/auth/me', async (route) => {
			const response = await route.fetch();
			await route.fulfill({
				response,
				json: {
					...(await response.json()),
					emailVerified: false,
					emailConfirmationPending: true,
					emailConfirmation: { sentAt, expiresAt }
				}
			});
		});
		await page.reload();
		// The row names the state, what went out and until when, and the resend.
		const account = page.getByRole('group', { name: 'Your account' });
		await expect(account.getByText('unconfirmed', { exact: true })).toBeVisible();
		await expect(account.getByRole('button', { name: 'Send again' })).toBeVisible();
		await shot(page, 'profile-email-unconfirmed');
	} finally {
		await page.unroute('**/api/v1/auth/me');
		await turnMailOff(page);
	}
});


// The page as it reads with mail on: its top, the mail half. Mail is
// instance-wide and other shots switch it, so the settings call is answered
// with it on rather than set.
test('notifications', async ({ page }, testInfo) => {
  await prepare(page, testInfo, { login: true });
  await page.route('**/api/v1/settings', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), mailEnabled: true } });
  });
  await page.goto('/settings/notifications');
  await expect(page.getByRole('link', { name: 'Change in profile' })).toBeVisible();
  await shot(page, 'notifications');
});

// The Push half, on a device that allowed notifications and sent a test.
// Headless Chromium reads notifications as denied and has no push service:
// the permission and a subscription are stubbed, as in
// frontend/e2e/notifications.test.ts, and the server's answers with them.
test('notifications-push', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    // No push service in a headless browser: a stand-in subscription. Its
    // key never matches the instance's, so the page renews it through
    // unsubscribe and subscribe, as it would one made under another key.
    const sub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/docs',
      options: { applicationServerKey: null },
      unsubscribe: async () => true,
      toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
    } as unknown as PushSubscription;
    PushManager.prototype.getSubscription = async () => sub;
    PushManager.prototype.subscribe = async () => sub;
  });
  await page.route('**/api/v1/push/subscription', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/v1/push/test', (route) => route.fulfill({ status: 204 }));
  await prepare(page, testInfo, { login: true });
  await page.goto('/settings/notifications');
  const push = page.getByRole('region', { name: 'Push' });
  await push.getByRole('button', { name: 'Send test' }).click();
  await expect(push.getByText('Sent. Nothing arrived?')).toBeVisible();
  // The heading at the top, clear of the phone's sticky section head.
  await push.getByRole('heading', { name: 'Push' }).evaluate((el, offset) => {
    window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - offset);
  }, isMobile(testInfo) ? 88 : 24);
  await shot(page, 'notifications-push');
});

// The page a mail's unsubscribe link opens. The demo mails nothing, so no
// signed link exists: the read is answered with what one for the demo
// admin's comment mails would show, the address masked as the server does.
test('unsubscribe', async ({ page }, testInfo) => {
  await prepare(page, testInfo, { login: true });
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  await page.route('**/api/v1/unsubscribe?*', (route) =>
    route.fulfill({
      json: {
        username: me.username,
        email: me.email.replace(/^(.)[^@]*/, '$1…'),
        kind: 'comment',
        group: 'household',
        kindSubscribed: true,
        groupSubscribed: true,
        groupKinds: { comment: true }
      }
    })
  );
  await page.goto('/unsubscribe?u=demo&k=comment&s=signed');
  await expect(page.getByRole('heading', { name: 'Unsubscribe from mails' })).toBeVisible();
  await shot(page, 'unsubscribe');
});
