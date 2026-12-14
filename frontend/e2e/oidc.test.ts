import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
	configured,
	createUser,
	requireService,
	signIn,
	signOut,
	switchTo,
	uniqueToken
} from './helpers';

// Exercises sign-in through the test OIDC provider (mise run oidc:up, see
// docs/memory/content/howtos/test-oidc.mdx). Every test below shares the three
// Dex accounts (mila, gast and lotte) this file's beforeEach and afterEach manage,
// so it runs serially and on the desktop project only (playwright.config.ts) - an identity links to
// one Rezepte account at a time, and running twice at once would race.
test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ request }) => {
	const res = await request.get('/api/v1/auth/oidc');
	requireService((await res.json()).enabled, 'Dex (mise run oidc:up)');
});

async function dexLogin(page: Page, email: string, password: string) {
	await page.getByLabel(/email/i).fill(email);
	await page.getByLabel(/password/i).fill(password);
	await page.getByRole('button', { name: /login/i }).click();
}

/** Disconnects the signed-in account's Dex identity, through the API with the page's session. */
async function unlinkDex(page: Page): Promise<void> {
	const response = await page.request.delete('/api/v1/auth/me/identity');
	expect(
		response.ok(),
		`DELETE /api/v1/auth/me/identity failed: ${response.status()}`
	).toBeTruthy();
}

test('connect Dex in the profile, sign in with it, then disconnect after confirming', async ({
	page
}, testInfo) => {
	// An account of its own, not the shared admin: disconnecting ends the
	// account's other sessions, and other workers are signed in as admin.
	const name = `dexlink${uniqueToken()}`;
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	// Deleted in afterEach, which frees mila's identity however the test ends.
	ownAccount = name;
	await switchTo(page, name);
	await page.goto('/settings');
	await page.getByRole('button', { name: 'Connect Dex' }).click();
	await dexLogin(page, 'mila@example.com', 'mila1234');
	// The toast says "Connected to Dex" too; the row's line is the lasting one.
	await expect(page.getByText(/^Connected to Dex since/)).toBeVisible();

	await signOut(page, testInfo);
	await page.getByRole('button', { name: 'Continue with Dex' }).click();
	// Dex keeps no login session of its own, so it asks again.
	await dexLogin(page, 'mila@example.com', 'mila1234');
	await expect(page).toHaveURL('/');

	// The Rezepte account (signed in as mila at Dex) keeps its password, so
	// it may disconnect; that takes a way in away, so it asks first.
	await page.goto('/settings');
	await page.getByRole('button', { name: 'Disconnect Dex', exact: true }).click();
	const confirm = page.getByRole('dialog', { name: 'Disconnect Dex?' });
	await expect(confirm).toContainText('your other devices are signed out');
	await confirm.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirm).toHaveCount(0);
	await expect(page.getByText(/^Connected to Dex since/)).toBeVisible();

	await page.getByRole('button', { name: 'Disconnect Dex', exact: true }).click();
	await confirm.getByRole('button', { name: 'Disconnect', exact: true }).click();
	await expect(
		page.getByText('Connect your Dex account to sign in without a password.')
	).toBeVisible();
	const identity = await page.request.get('/api/v1/auth/me/identity');
	expect(identity.status()).toBe(404);
});

test('an unconnected Dex account is told how to connect', async ({ page }) => {
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Dex' }).click();
	await dexLogin(page, 'gast@example.com', 'gast1234');
	await expect(page.getByText(/not connected to Rezepte yet/)).toBeVisible();
});

// The account a test linked to a Dex identity. Deleting it in afterEach, as
// the owner in a context of its own, frees the identity again through
// ON DELETE CASCADE, whatever session the test's page ended with.
let ownAccount: string | null = null;

test.afterEach(async ({ browser }) => {
	if (!ownAccount) return;
	const name = ownAccount;
	ownAccount = null;
	const owner = await browser.newPage();
	try {
		await signIn(owner);
		const list = (await (await owner.request.get('/api/v1/users')).json()) as {
			items: { id: string; username: string }[];
		};
		const created = list.items.find((u) => u.username === name);
		if (!created) return;
		const response = await owner.request.delete(`/api/v1/users/${created.id}`);
		expect(response.ok(), `DELETE /api/v1/users/${created.id}: ${response.status()}`).toBe(true);
	} finally {
		await owner.close();
	}
});

// The account-creation steps are copied from setup-links.test.ts on purpose
// (spec files do not import each other); keep the labels in sync with it.

test('an invited person sets up their account with Dex', async ({ page, browser }) => {
	const name = `dex${uniqueToken()}`;
	await signIn(page);
	await page.goto('/settings/users');
	await page.getByRole('button', { name: 'Add account' }).click();
	await page.getByLabel('Username').fill(name);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const linkDialog = page.getByRole('dialog', { name: `Setup link for ${name}` });
	await expect(linkDialog.getByRole('textbox')).toHaveValue(/\/welcome#/);
	const url = await linkDialog.getByRole('textbox').inputValue();
	ownAccount = name;

	const context = await browser.newContext();
	const invited = await context.newPage();
	await invited.goto(url);
	await invited.getByRole('button', { name: 'Continue with Dex' }).click();
	await dexLogin(invited, 'gast@example.com', 'gast1234');
	await expect(invited).toHaveURL('/');
	const me = await (await invited.request.get('/api/v1/auth/me')).json();
	expect(me.username).toBe(name);
	expect(me.hasPassword).toBe(false);
	await context.close();

	// The admin disconnects the new account's identity on its page, after
	// confirming; without a password it is not set up any more.
	await page.goto(`/settings/users/${name}`);
	await expect(page.getByText('Signs in with Dex')).toBeVisible();
	await page.getByRole('button', { name: 'Disconnect Dex', exact: true }).click();
	const confirm = page.getByRole('dialog', { name: 'Disconnect Dex?' });
	await expect(confirm).toContainText(`${name} is signed out on every device`);
	await confirm.getByRole('button', { name: 'Disconnect Dex' }).click();
	await expect(page.getByText(`Dex disconnected from ${name}`)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Disconnect Dex', exact: true })).toHaveCount(0);
	await expect(page.getByText('Not set up yet')).toBeVisible();
	// The row is gone, so focus lands on the setup link's control.
	await expect(page.getByRole('button', { name: 'Create link' })).toBeFocused();
});

// The Sign-in page against Dex, which the e2e task saved as the provider.
// Nothing below confirms a switch or turns sign-in off: every other spec
// shares this instance and its provider.

test('switching the provider warns with the number of connected accounts', async ({ page }) => {
	const name = `dexswitch${uniqueToken()}`;
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	// Deleted in afterEach, which frees mila's identity however the test ends.
	ownAccount = name;
	await switchTo(page, name);
	await page.goto('/settings');
	await page.getByRole('button', { name: 'Connect Dex' }).click();
	await dexLogin(page, 'mila@example.com', 'mila1234');
	await expect(page.getByText(/^Connected to Dex since/)).toBeVisible();
	try {
		const owner = await page.context().browser()!.newContext();
		const admin = await owner.newPage();
		await signIn(admin);
		await admin.goto('/settings/sign-in');
		const before = await (await admin.request.get('/api/v1/settings/sign-in')).json();
		await admin
			.getByRole('region', { name: 'Sign-in' })
			.getByRole('button', { name: 'Edit' })
			.click();
		const dialog = admin.getByRole('dialog', { name: 'Set up sign-in' });
		await dialog.getByLabel('Issuer URL').fill('http://localhost:1/another');
		const save = dialog.getByRole('button', { name: 'Save', exact: true });
		const confirm = admin.getByRole('dialog', { name: 'Switch provider?' });
		// Dex's stored secret never goes to another issuer: the dialog asks for
		// one before it warns about anything.
		await save.click();
		await expect(dialog.getByLabel('Client secret')).toHaveAttribute('aria-invalid', 'true');
		await expect(confirm).toBeHidden();
		await dialog.getByLabel('Client secret').fill('another-secret');
		await save.click();
		// At least mila; a spec beside this one may link more at any moment,
		// so the number is the server's, never one read before.
		expect(before.connected).toBeGreaterThanOrEqual(1);
		await expect(confirm).toContainText(
			/(1 account is|([2-9]|[1-9]\d+) accounts are) connected to Dex/
		);
		await confirm.getByRole('button', { name: 'Cancel' }).click();
		await expect(confirm).toBeHidden();
		expect(configured(await (await admin.request.get('/api/v1/settings/sign-in')).json())).toEqual(
			configured(before)
		);
		await owner.close();
	} finally {
		await unlinkDex(page);
	}
});

test('changing only the name saves without a warning', async ({ page }) => {
	await signIn(page);
	// The stored name must stay "Dex": the other workers assert it. The PUT is
	// answered here, so the rename is only checked on its way out.
	let sent: Record<string, unknown> | undefined;
	await page.route('**/api/v1/settings/sign-in', async (route) => {
		if (route.request().method() !== 'PUT') return route.continue();
		sent = route.request().postDataJSON();
		const current = await (await page.request.get('/api/v1/settings/sign-in')).json();
		await route.fulfill({ json: { ...current, name: sent!.name } });
	});
	await page.goto('/settings/sign-in');
	const card = page.getByRole('region', { name: 'Sign-in' });
	await card.getByRole('button', { name: 'Edit' }).click();
	const dialog = page.getByRole('dialog', { name: 'Set up sign-in' });
	await dialog.getByLabel('Button name').fill('Dex at home');
	await expect(dialog).toContainText('On the sign-in page: Continue with Dex at home');
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog).toBeHidden();
	expect(sent?.name).toBe('Dex at home');
	await expect(page.getByRole('dialog', { name: 'Switch provider?' })).toHaveCount(0);
});

test('the redirect URI can be copied', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await signIn(page);
	await page.goto('/settings/sign-in');
	await page
		.getByRole('region', { name: 'Sign-in' })
		.getByRole('button', { name: 'Copy the redirect URI' })
		.click();
	await expect(page.getByText('Redirect URI copied')).toBeVisible();
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	expect(copied).toBe(new URL('/api/v1/auth/oidc/callback', page.url()).href);
});

/** Deletes the Rezepte account lotte, if one exists: the sign-up test needs her absent, and she must not outlive it. */
async function deleteLotte(request: APIRequestContext): Promise<void> {
	const list = (await (await request.get('/api/v1/users')).json()) as {
		items: { id: string; username: string }[];
	};
	const lotte = list.items.find((u) => u.username === 'lotte');
	if (!lotte) return;
	const response = await request.delete(`/api/v1/users/${lotte.id}`);
	expect(
		response.ok(),
		`DELETE /api/v1/users/${lotte.id} failed: ${response.status()}`
	).toBeTruthy();
}

// Set by the sign-up test before it changes the settings; afterEach puts the
// stored provider and both switches back as it found them, even after a timeout.
let restoreSignIn: {
	issuer: string;
	clientId: string;
	name: string;
	createAccounts: boolean;
	allowUnverifiedEmail: boolean;
} | null = null;

test.afterEach(async ({ page }) => {
	if (!restoreSignIn) return;
	const stored = restoreSignIn;
	restoreSignIn = null;
	try {
		await deleteLotte(page.request);
	} finally {
		// No clientSecret: the stored one is kept.
		const response = await page.request.put('/api/v1/settings/sign-in', {
			data: stored
		});
		expect(response.ok(), `PUT /api/v1/settings/sign-in failed: ${response.status()}`).toBeTruthy();
	}
});

test('the owner lets Dex sign-ins create accounts', async ({ page, browser }) => {
	await signIn(page);
	// A lotte a crashed run left behind would be linked, not created.
	await deleteLotte(page.request);
	const before = await (await page.request.get('/api/v1/settings/sign-in')).json();
	const { issuer, clientId, name, createAccounts, allowUnverifiedEmail } = before;
	restoreSignIn = { issuer, clientId, name, createAccounts, allowUnverifiedEmail };
	await page.goto('/settings/sign-in');
	await page.getByRole('region', { name: 'Sign-in' }).getByRole('button', { name: 'Edit' }).click();
	const dialog = page.getByRole('dialog', { name: 'Set up sign-in' });
	await dialog.getByLabel('Create accounts on first sign-in').check();
	await expect(
		dialog.getByText('Anyone who can sign in at your provider becomes a member.')
	).toBeVisible();
	await expect(dialog.getByText(/not connected yet\.$/)).toBeVisible();
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog).toBeHidden();

	const context = await browser.newContext();
	try {
		const newcomer = await context.newPage();
		await newcomer.goto('/login');
		await newcomer.getByRole('button', { name: 'Continue with Dex' }).click();
		await dexLogin(newcomer, 'lotte@example.com', 'lotte1234');
		await expect(newcomer).toHaveURL('/');
	} finally {
		await context.close();
	}

	const list = (await (await page.request.get('/api/v1/users')).json()) as {
		items: { username: string; role: string }[];
	};
	expect(list.items.find((u) => u.username === 'lotte')?.role).toBe('user');
});
