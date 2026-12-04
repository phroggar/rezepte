import {
	expect,
	test,
	type APIRequestContext,
	type BrowserContext,
	type Page
} from '@playwright/test';
import {
	addDiaryEntry,
	createRecipe,
	createUser,
	devPassword,
	devPasswordNext,
	loadFixture,
	login,
	openDialog,
	openLoginSheet,
	requireService,
	switchTo,
	uniqueToken
} from './helpers';
import {
	latestMailTo,
	linkIn,
	mailCountTo,
	mailpitSmtpHost,
	mailpitSmtpPort,
	mailpitUrl,
	setupLinkIn
} from './mailpit';

// Mail is instance-wide, so this file configures it once and runs serially
// on the desktop project only (playwright.config.ts), like oidc.test.ts with
// its shared Dex accounts.
test.describe.configure({ mode: 'serial' });

test.beforeEach(() => requireService(!!mailpitUrl, 'Mailpit (mise run mail:up)'));

async function configure(page: Page, port: number) {
	await page.goto('/settings/mail');
	const card = page.getByRole('region', { name: 'Email' });
	const dialog = await openDialog(page, card.getByRole('button', { name: /^(Set up mail|Edit)$/ }));
	await dialog.getByLabel('From address').fill('rezepte@example.com');
	await dialog.getByLabel('Server', { exact: true }).fill(mailpitSmtpHost);
	await dialog.getByLabel('Port').fill(String(port));
	await dialog.getByRole('radio', { name: 'None' }).click();
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByText('Sending on')).toBeVisible();
	await expect(dialog).toBeHidden();
}

async function addAccount(page: Page, name: string, email?: string) {
	await page.goto('/settings/users');
	const dialog = await openDialog(page, page.getByRole('button', { name: 'Add account' }));
	await dialog.getByLabel('Username').fill(name);
	if (email) await dialog.getByLabel(/^Email/).fill(email);
	await dialog
		.getByRole('button', { name: email ? 'Create and send link' : 'Add', exact: true })
		.click();
}

test('the owner sets up mail and sends a test', async ({ page, request }) => {
	await login(page);
	await configure(page, mailpitSmtpPort);
	const to = `owner-${uniqueToken()}@example.com`;
	const card = page.getByRole('region', { name: 'Email' });
	await card.getByLabel('Send a test mail to').fill(to);
	await card.getByLabel('Send a test mail to').press('Enter');
	await expect(card.getByRole('status').filter({ hasText: 'Test mail sent' })).toContainText(
		`Test mail sent to ${to}`
	);
	expect((await latestMailTo(request, to)).subject).toBe('Rezepte can send mail');
	// The outbox under the settings lists it at once.
	const sent = page
		.getByRole('region', { name: 'Outbox' })
		.getByRole('listitem')
		.filter({ hasText: to });
	await expect(sent).toContainText('Rezepte can send mail');
});

test('an invited person sets up their account from the mail', async ({
	page,
	request,
	browser
}) => {
	await login(page);
	const name = `lena${uniqueToken()}`;
	const address = `${name}@example.com`;
	await addAccount(page, name, address);
	await expect(
		page
			.getByRole('dialog')
			.getByRole('status')
			.filter({ hasText: `On its way to ${address}` })
	).toBeVisible();

	const mail = await latestMailTo(request, address);
	expect(mail.subject).toContain('invited you to Rezepte');
	const link = setupLinkIn(mail.text);

	const lena = await (await browser.newContext()).newPage();
	await lena.goto(link);
	await lena.getByLabel('New password', { exact: true }).fill(devPassword(name));
	await lena.getByLabel('Repeat the new password').fill(devPassword(name));
	await lena.getByRole('button', { name: 'Save and sign in' }).click();
	await expect(lena).toHaveURL('/');

	const users = await (await page.request.get('/api/v1/users')).json();
	const row = users.items.find((u: { username: string }) => u.username === name);
	expect(row.emailVerified).toBe(true);
});

test('sending the link from the person page returns focus to its control', async ({
	page,
	request
}) => {
	await login(page);
	const name = `focus${uniqueToken()}`;
	const address = `${name}@example.com`;
	await addAccount(page, name);
	await expect(page.getByRole('dialog', { name: `Setup link for ${name}` })).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Add account' })).toBeHidden();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toBeHidden();

	await page.goto(`/settings/users/${name}`);
	await page.getByRole('button', { name: 'Manage the setup link' }).click();
	await page.getByRole('menuitem', { name: 'Create a new link' }).click();
	const step = page.getByRole('dialog', { name: new RegExp(`^Setup link for ${name}`, 'i') });
	await step.getByLabel('Email').fill(address);
	await step.getByRole('button', { name: 'Send link' }).click();
	await expect(page.getByText(`On its way to ${address}`)).toBeVisible();
	// The step dialog has finished closing behind the result.
	await expect(page.getByRole('dialog')).toHaveCount(1);
	expect((await latestMailTo(request, address)).subject).toContain('invited you to Rezepte');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toBeHidden();
	await expect(page.getByRole('button', { name: 'Manage the setup link' })).toBeFocused();
	// The email row follows the mailed link at once: no second mail to offer.
	const region = page.getByRole('region', { name, exact: true });
	await expect(region.getByText('Setup link sent', { exact: true })).toBeVisible();
	await expect(region.getByRole('button', { name: /^Send/ })).toHaveCount(0);
});

test('passing the link on by hand mails nothing', async ({ page, request }) => {
	await login(page);
	const name = `hand${uniqueToken()}`;
	const address = `${name}@example.com`;
	await addAccount(page, name, address);
	const result = page.getByRole('dialog', { name: `Setup link for ${name}` });
	await expect(result.getByText(`On its way to ${address}`)).toBeVisible();
	// Add account's own close has to finish before Escape reaches the result.
	await expect(page.getByRole('dialog', { name: 'Add account' })).toBeHidden();
	await latestMailTo(request, address);
	const before = await mailCountTo(request, address);
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toBeHidden();

	await page.goto(`/settings/users/${name}`);
	await page.getByRole('button', { name: 'Manage the setup link' }).click();
	await page.getByRole('menuitem', { name: 'Create a new link' }).click();
	const step = page.getByRole('dialog', { name: new RegExp(`^Setup link for ${name}`, 'i') });
	await step.getByRole('radio', { name: 'Pass it on myself' }).click();
	await step.getByRole('button', { name: 'Show link' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(1);
	await expect(result.locator('textarea')).toHaveValue(/\/welcome#/);
	await expect(result.getByText(`On its way to ${address}`)).toHaveCount(0);
	await expect(result.getByRole('status')).toHaveCount(0);
	// A send would be in Mailpit well within this; nothing may arrive.
	await page.waitForTimeout(500);
	expect(await mailCountTo(request, address)).toBe(before);
});

test('a mail the server cannot take waits in the outbox, with the link on screen', async ({
	page
}) => {
	await login(page);
	await configure(page, 1); // nothing listens on port 1
	const name = `max${uniqueToken()}`;
	await addAccount(page, name, `${name}@example.com`);
	const dialog = page.getByRole('dialog', { name: `Setup link for ${name}` });
	// The answer comes before the server does: the mail is queued.
	await expect(dialog.getByText(`On its way to ${name}@example.com`)).toBeVisible();
	await expect(dialog.locator('textarea')).toHaveValue(/\/welcome#/);
	await page.keyboard.press('Escape');
	// The owner sees it waiting for its retry, and why.
	await page.goto('/settings/mail');
	const outbox = page.getByRole('region', { name: 'Outbox' });
	const row = outbox.getByRole('listitem').filter({ hasText: `${name}@example.com` });
	await expect(row.getByText('On the way')).toBeVisible();
	await expect(row.getByText(/connection refused/)).toBeVisible();
	const chip = outbox.getByRole('button', { name: /on the way/ });
	await chip.click();
	await expect(chip).toHaveAttribute('aria-pressed', 'true');
	await expect(row).toBeVisible();
	await expect(outbox.getByRole('listitem').filter({ hasNotText: 'On the way' })).toHaveCount(0);
	// Leave the instance configured for Mailpit for whatever runs next.
	await configure(page, mailpitSmtpPort);
});

/** Saves the own address through the profile's e-mail dialog. */
async function saveOwnAddress(page: Page, address: string) {
	await page.getByRole('button', { name: 'Change email' }).click();
	const dialog = page.getByRole('dialog', { name: 'Email address' });
	await dialog.getByLabel('Email', { exact: true }).fill(address);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toBeHidden();
}

/**
 * A fresh account with a password that sets its address in the profile and
 * opens the confirmation link: the page ends signed in as it.
 */
async function confirmedAccount(page: Page, request: APIRequestContext, prefix: string) {
	await login(page);
	const name = `${prefix}${uniqueToken()}`;
	await createUser(page, { username: name, role: 'user' });
	await switchTo(page, name);
	const address = `${name}@example.com`;
	await page.goto('/settings');
	await saveOwnAddress(page, address);
	// The row's card; the dialog closed on save and the toast named the address.
	await expect(page.getByText(`Saved. Confirmation mail on its way to ${address}.`)).toBeVisible();
	await expect(page.getByText('Mail sent', { exact: true })).toBeVisible();
	const mail = await latestMailTo(request, address);
	expect(mail.subject).toBe('Confirm your email address for Rezepte');
	await page.goto(linkIn(mail.text, '/confirm-email'));
	await expect(page.getByText('Address confirmed', { exact: true })).toBeVisible();
	return { name, address };
}

/** Waits until the newest mail to address has subject, and returns it. */
async function mailWithSubject(request: APIRequestContext, address: string, subject: string) {
	await expect
		.poll(async () => (await latestMailTo(request, address)).subject, { timeout: 10_000 })
		.toBe(subject);
	return latestMailTo(request, address);
}

test("an admin changes a member's address, sees the mail go out and sends it again", async ({
	page,
	request
}) => {
	await login(page);
	const token = uniqueToken();
	const member = `addr${token}`;
	const admin = `addradm${token}`;
	await createUser(page, { username: member, role: 'user' });
	await createUser(page, { username: admin, role: 'admin' });
	await switchTo(page, admin);
	await page.goto(`/settings/users/${member}`);
	await page.getByRole('button', { name: `Change ${member}’s email` }).click();
	const dialog = page.getByRole('dialog', { name: 'Email address' });
	const address = `${member}@example.com`;
	await dialog.getByLabel('Email').fill(address);
	// Before the click the dialog says what saving mails, and to whom.
	await expect(
		dialog.getByText(`When you save, a confirmation mail goes to ${address}.`)
	).toBeVisible();
	// The note is the button's description, so a screen reader hears it too.
	await expect(
		dialog.getByRole('button', { name: 'Save and send mail' })
	).toHaveAccessibleDescription(
		`When you save, a confirmation mail goes to ${address}. Until ${member} opens the link in it, the address stays unconfirmed.`
	);
	await dialog.getByRole('button', { name: 'Save and send mail' }).click();
	await expect(page.getByText(`Saved. Confirmation mail on its way to ${address}.`)).toBeVisible();
	const region = page.getByRole('region', { name: member, exact: true });
	await expect(region.getByText('unconfirmed', { exact: true })).toBeVisible();
	await expect(region.getByText('Mail sent', { exact: true })).toBeVisible();
	const mail = await latestMailTo(request, address);
	expect(mail.subject).toBe('Confirm your email address for Rezepte');
	expect(mail.text).toContain(admin);

	// An admin's change starts no minute, so the row sends again at once,
	// and a second click inside the minute waits.
	await region.getByRole('button', { name: 'Send again' }).click();
	await expect(
		page.getByText(`Confirmation mail on its way to ${address}`, { exact: true })
	).toBeVisible();
	await expect.poll(() => mailCountTo(request, address)).toBe(2);
	await region.getByRole('button', { name: 'Send again' }).click();
	await expect(
		page.getByText('A mail just went out. Wait a minute before sending again.')
	).toBeVisible();
	expect(await mailCountTo(request, address)).toBe(2);
});

test('a member invited by a mailed setup link shows the link in the email row', async ({
	page
}) => {
	await login(page);
	const name = `inv${uniqueToken()}`;
	await page.goto('/settings/users');
	const dialog = await openDialog(page, page.getByRole('button', { name: 'Add account' }).first());
	await dialog.getByLabel('Username').fill(name);
	await dialog.getByLabel(/^Email/).fill(`${name}@example.com`);
	await expect(
		dialog.getByText(`The setup link goes to ${name}@example.com; opening it confirms the address.`)
	).toBeVisible();
	await dialog.getByRole('button', { name: 'Create and send link' }).click();
	await page.keyboard.press('Escape');
	await page.goto(`/settings/users/${name}`);
	const region = page.getByRole('region', { name, exact: true });
	await expect(region.getByText('Setup link sent', { exact: true })).toBeVisible();
	// Redeeming the link confirms the address: no second mail to offer.
	await expect(region.getByRole('button', { name: /^Send/ })).toHaveCount(0);
});

test('a change in letter case alone announces no mail', async ({ page, request }) => {
	const { address } = await confirmedAccount(page, request, 'case');
	await page.goto('/settings');
	await page.getByRole('button', { name: 'Change email' }).click();
	const dialog = page.getByRole('dialog', { name: 'Email address' });
	await dialog.getByLabel('Email', { exact: true }).fill(address.toUpperCase());
	await expect(dialog.getByText(/confirmation mail goes to/)).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
});

test('a changed address is confirmed from its mail', async ({ page, request }) => {
	const { name } = await confirmedAccount(page, request, 'conf');
	await page.goto('/settings');
	await expect(page.getByText('confirmed', { exact: true })).toBeVisible();
	await switchTo(page);
	await page.goto('/settings/users');
	const row = page.getByRole('listitem').filter({ hasText: name });
	await expect(row.getByText('Address confirmed', { exact: true })).toHaveCount(1);
});

test('a forgotten password is reset by username', async ({ page, request }) => {
	const { name, address } = await confirmedAccount(page, request, 'reset');
	await page.context().clearCookies({ name: 'rezepte_session' });
	await page.goto('/login');
	await openLoginSheet(page);
	await page.getByLabel('Username').fill(name);
	// The link sits in the password label's row but comes last by keyboard.
	await page.locator('#username').focus();
	await page.keyboard.press('Tab');
	await expect(page.locator('#password')).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeFocused();
	await page.getByRole('link', { name: 'Forgot password?' }).click();
	// Carried in navigation state, never in the address bar.
	await expect(page).toHaveURL('/forgot-password');
	await expect(page.getByLabel('Username or email')).toHaveValue(name);
	await page.getByRole('button', { name: 'Send link' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();

	const mail = await mailWithSubject(request, address, 'A new password for Rezepte');
	await page.goto(linkIn(mail.text, '/welcome'));
	await expect(page.getByRole('heading', { name: `A new password for ${name}` })).toBeVisible();
	await page.getByLabel('New password', { exact: true }).fill(devPasswordNext(name));
	await page.getByLabel('Repeat the new password').fill(devPasswordNext(name));
	await page.getByRole('button', { name: 'Save password' }).click();
	await expect(page).toHaveURL('/');

	await page.context().clearCookies({ name: 'rezepte_session' });
	await login(page, name);
	await expect(page.getByRole('alert')).toContainText('That username or password is wrong');
	await login(page, name, devPasswordNext(name));
	await expect(page).toHaveURL('/');
});

test('a forgotten password is reset by address', async ({ page, request }) => {
	const { address } = await confirmedAccount(page, request, 'byaddr');
	await page.context().clearCookies({ name: 'rezepte_session' });
	await page.goto('/forgot-password');
	await page.getByLabel('Username or email').fill(address.toUpperCase());
	await page.getByRole('button', { name: 'Send link' }).click();
	await mailWithSubject(request, address, 'A new password for Rezepte');
});

test('an unknown name gets the same answer and no mail', async ({ page, request }) => {
	const address = `nobody${uniqueToken()}@example.com`;
	await page.goto('/forgot-password');
	await page.getByLabel('Username or email').fill(address);
	await page.getByRole('button', { name: 'Send link' }).click();
	// The form is gone, so focus moves to the answer.
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeFocused();
	await page.waitForTimeout(1000);
	expect(await mailCountTo(request, address)).toBe(0);
});

// Reached by URL while mail is off. Stubbed, since mail is instance-wide and
// this file keeps it on.
test('the forgot page says when resetting by mail is not set up', async ({ page }) => {
	await page.route('**/api/v1/auth/password', (route) =>
		route.fulfill({ json: { available: false } })
	);
	await page.goto('/forgot-password');
	await expect(page.getByText('Resetting by mail isn’t set up here')).toBeVisible();
	await expect(page.getByLabel('Username or email')).toHaveCount(0);
});

test('the reset page offers no provider sign-in', async ({ page, request }) => {
	const oidc = await (await request.get('/api/v1/auth/oidc')).json();
	requireService(oidc.enabled, 'Dex (mise run oidc:up)');
	const { name, address } = await confirmedAccount(page, request, 'nodex');
	await page.context().clearCookies({ name: 'rezepte_session' });
	// The provider is on, so the button would show if the page offered it.
	await page.goto('/login');
	await expect(page.getByRole('button', { name: `Continue with ${oidc.name}` })).toBeVisible();
	await page.goto('/forgot-password');
	await page.getByLabel('Username or email').fill(name);
	await page.getByRole('button', { name: 'Send link' }).click();
	const mail = await mailWithSubject(request, address, 'A new password for Rezepte');
	await page.goto(linkIn(mail.text, '/welcome'));
	await expect(page.getByRole('heading', { name: `A new password for ${name}` })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Continue with/ })).toHaveCount(0);
});

test('a used or made-up confirmation link no longer works', async ({ page, request }) => {
	const { address } = await confirmedAccount(page, request, 'used');
	const mail = await latestMailTo(request, address);
	// The page is still on /confirm-email, and a goto that only changes the
	// fragment would not load it again.
	await page.goto('about:blank');
	await page.goto(linkIn(mail.text, '/confirm-email'));
	await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
	await page.goto('about:blank');
	await page.goto('/confirm-email#made-up');
	await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
	// A new link is sent from the profile: signed in it leads there,
	// signed out to the login first.
	await page.getByRole('link', { name: 'Go to your profile' }).click();
	await expect(page).toHaveURL(/\/settings$/);
	await page.context().clearCookies({ name: 'rezepte_session' });
	await page.goto('/confirm-email#made-up');
	await expect(page.getByText('Sign in and send yourself a new one')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute(
		'href',
		'/login'
	);
});

test('sending again right after saving waits, and the first link still works', async ({
	page,
	request
}) => {
	await login(page);
	const name = `again${uniqueToken()}`;
	await createUser(page, { username: name, role: 'user' });
	await switchTo(page, name);
	const address = `${name}@example.com`;
	await page.goto('/settings');
	await saveOwnAddress(page, address);
	await expect(page.getByText('Mail sent', { exact: true })).toBeVisible();
	const mail = await latestMailTo(request, address);
	// The save's mail started the minute. "Send again" sits in the row.
	const account = page.getByRole('group', { name: 'Your account' });
	await account.getByRole('button', { name: 'Send again' }).click();
	await expect(
		page.getByText('A mail just went out. Wait a minute before sending again.')
	).toBeVisible();
	await expect(account.getByText('Mail sent', { exact: true })).toBeVisible();
	expect(await mailCountTo(request, address)).toBe(1);

	// Confirmed in another tab from the first mail: "Send again" then
	// catches up instead of claiming a failed send.
	const other = await page.context().newPage();
	await other.goto(linkIn(mail.text, '/confirm-email'));
	await expect(other.getByText('Address confirmed', { exact: true })).toBeVisible();
	await other.close();
	await account.getByRole('button', { name: 'Send again' }).click();
	await expect(account.getByText('confirmed', { exact: true })).toBeVisible();
	await expect(page.getByText('could not be sent')).toHaveCount(0);
});

test('an admin cannot save an address the service refuses', async ({ page }) => {
	await login(page);
	const member = `badaddr${uniqueToken()}`;
	await createUser(page, { username: member, role: 'user' });
	await page.goto(`/settings/users/${member}`);
	await page.getByRole('button', { name: `Change ${member}’s email` }).click();
	const dialog = page.getByRole('dialog', { name: 'Email address' });
	// The browser lets the double dot through; the service does not.
	await dialog.getByLabel('Email').fill(`a..b@example.com`);
	// Mail is on here, so the button names the mail the save would send.
	await dialog.getByRole('button', { name: 'Save and send mail' }).click();
	await expect(dialog.getByText('That is not an email address', { exact: true })).toBeVisible();
	await expect(dialog.getByText('One looks like name@example.com')).toBeVisible();
	await page.reload();
	await expect(page.getByText('No address')).toBeVisible();
});

test('a second request within five minutes mails nothing', async ({ page, request }) => {
	const { name, address } = await confirmedAccount(page, request, 'twice');
	await page.context().clearCookies({ name: 'rezepte_session' });
	for (let i = 0; i < 2; i++) {
		await page.goto('/forgot-password');
		await page.getByLabel('Username or email').fill(name);
		await page.getByRole('button', { name: 'Send link' }).click();
		await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
		if (i === 0) await mailWithSubject(request, address, 'A new password for Rezepte');
	}
	await page.waitForTimeout(1000);
	// The confirmation and one reset.
	expect(await mailCountTo(request, address)).toBe(2);
});

// Dex's demo@ account: oidc.test.ts uses mila@ and gast@.
test('an account that signs in only with Dex gets a hint', async ({ page, request, browser }) => {
	const oidc = await (await request.get('/api/v1/auth/oidc')).json();
	requireService(oidc.enabled, 'Dex (mise run oidc:up)');
	await login(page);
	const name = `dexhint${uniqueToken()}`;
	let created: { id?: string; setupLink?: { path: string } } | undefined;
	let context: BrowserContext | undefined;
	try {
		created = await (
			await page.request.post('/api/v1/users', {
				data: { username: name, role: 'user' }
			})
		).json();
		context = await browser.newContext();
		const invited = await context.newPage();
		await invited.goto(created!.setupLink!.path);
		await invited.getByRole('button', { name: 'Continue with Dex' }).click();
		await invited.getByLabel(/email/i).fill('demo@example.com');
		await invited.getByLabel(/password/i).fill('demo1234');
		await invited.getByRole('button', { name: /login/i }).click();
		await expect(invited).toHaveURL('/');
		const users = await (await page.request.get('/api/v1/users')).json();
		const row = users.items.find((u: { username: string }) => u.username === name);
		// Dex vouches for its static accounts' addresses.
		expect(row).toMatchObject({
			email: 'demo@example.com',
			emailVerified: true,
			hasPassword: false
		});

		await page.goto('/forgot-password');
		await page.getByLabel('Username or email').fill(name);
		await page.getByRole('button', { name: 'Send link' }).click();
		const mail = await mailWithSubject(request, 'demo@example.com', 'Signing in to Rezepte');
		expect(mail.text).toContain('with Dex; you have no password');
	} finally {
		await context?.close();
		if (created?.id) {
			await page.request.delete(`/api/v1/users/${created.id}`);
		}
	}
});

/** The URL after label in a mail's plain-text part. */
function urlAfter(text: string, label: string): string {
	const match = text.match(new RegExp(`${label}: (https?://\\S+)`));
	if (!match) throw new Error(`no "${label}" link in: ${text}`);
	return match[1];
}

test('a comment mails the cook, who unsubscribes and switches it back on', async ({
	page,
	browser,
	request
}) => {
	// The cook confirms an address, then writes a recipe.
	const { name: cook, address } = await confirmedAccount(page, request, 'cook');
	const title = `Notified ${uniqueToken()}`;
	const recipe = await createRecipe(page, { ...loadFixture(1), title });
	const guest = `guest${uniqueToken()}`;
	await switchTo(page, 'admin');
	await createUser(page, { username: guest, role: 'user' });

	await switchTo(page, guest);
	await addDiaryEntry(page, recipe.id, 'Lovely with capers.');
	const mail = await mailWithSubject(request, address, `${guest} commented on “${title}”`);

	// "View comment" opens the recipe on its comments.
	await switchTo(page, cook);
	await page.goto(urlAfter(mail.text, 'View comment'));
	await expect(page.getByRole('tab', { name: /^Comments/ })).toHaveAttribute(
		'aria-selected',
		'true'
	);

	// The unsubscribe link works without a session; opening it changes nothing.
	const strangers = await browser.newContext();
	try {
		const stranger = await strangers.newPage();
		await stranger.goto(urlAfter(mail.text, 'No more mails about new comments'));
		await expect(stranger.getByRole('heading', { name: 'Unsubscribe from mails' })).toBeVisible();
		await expect(stranger.getByText(cook, { exact: true })).toBeVisible();
		await stranger.getByRole('button', { name: 'No more mails about new comments' }).click();
		await expect(stranger.getByRole('heading', { name: 'Unsubscribed' })).toBeVisible();
		await expect(stranger.getByRole('link', { name: 'Manage all notifications' })).toHaveAttribute(
			'href',
			'/settings/notifications'
		);

		// A second comment mails nothing.
		const before = await mailCountTo(request, address);
		await switchTo(page, guest);
		await addDiaryEntry(page, recipe.id, 'And with lemon.');
		await page.waitForTimeout(1000);
		expect(await mailCountTo(request, address)).toBe(before);

		// The settings page shows it off; Undo on the link's page turns it on.
		await switchTo(page, cook);
		await page.goto('/settings/notifications');
		const byMail = page.getByRole('region', { name: 'By mail' });
		// The kind's "On" side: checked while the mail arrives.
		const comments = byMail
			.getByRole('radiogroup', { name: 'New comments' })
			.getByRole('radio', { name: 'On' });
		await expect(comments).toHaveAttribute('aria-checked', 'false');
		await expect(
			byMail.getByText('Confirmed. This is where Rezepte sends your mail.')
		).toBeVisible();
		await expect(page.getByText(address)).toBeVisible();
		await stranger.getByRole('button', { name: 'Undo' }).click();
		await expect(stranger.getByRole('heading', { name: 'Unsubscribe from mails' })).toBeVisible();
		await page.reload();
		await expect(comments).toHaveAttribute('aria-checked', 'true');

		// The toggle saves on flip.
		await byMail
			.getByRole('radiogroup', { name: 'New comments' })
			.getByRole('radio', { name: 'Off' })
			.click();
		await expect(comments).toHaveAttribute('aria-checked', 'false');
		await page.reload();
		await expect(comments).toHaveAttribute('aria-checked', 'false');
		// Opened again while off, the link offers only the group, whose new
		// recipes mail is still on.
		await stranger.reload();
		await expect(
			stranger.getByRole('button', { name: 'No more mails about what everyone else does' })
		).toBeVisible();
		await expect(
			stranger.getByRole('button', { name: /No more mails about new comments/ })
		).toHaveCount(0);
		// With the group's switch off, it offers nothing.
		const others = byMail.getByRole('switch', { name: 'Everyone else' });
		await others.click();
		await expect(others).toHaveAttribute('aria-checked', 'false');
		await stranger.reload();
		await expect(stranger.getByRole('heading', { name: 'Already unsubscribed' })).toBeVisible();
		await expect(
			stranger.getByRole('button', { name: /^No more mails about what everyone else does/ })
		).toHaveCount(0);
		// The group's switch is its own: on again, each kind keeps its choice.
		await others.click();
		await page.reload();
		await expect(others).toHaveAttribute('aria-checked', 'true');
		await expect(comments).toHaveAttribute('aria-checked', 'false');
		await expect(
			byMail.getByRole('radiogroup', { name: 'New recipes' }).getByRole('radio', { name: 'On' })
		).toHaveAttribute('aria-checked', 'true');
	} finally {
		await strangers.close();
	}
});

test('an unconfirmed address is named and the mail rows still switch', async ({ page }) => {
	await login(page);
	const name = `unconf${uniqueToken()}`;
	await createUser(page, { username: name, role: 'user' });
	await switchTo(page, name);
	const address = `${name}@example.com`;
	await page.goto('/settings');
	await saveOwnAddress(page, address);
	await expect(page.getByText('Mail sent', { exact: true })).toBeVisible();
	await page.goto('/settings/notifications');
	const byMail = page.getByRole('region', { name: 'By mail' });
	await expect(byMail.getByText(address)).toBeVisible();
	await expect(
		byMail.getByText('Not confirmed yet. Rezepte only writes to a confirmed address.')
	).toBeVisible();
	await expect(byMail.getByRole('link', { name: 'Confirm in profile' })).toHaveAttribute(
		'href',
		'/settings'
	);
	// Grayed, since nothing arrives yet, but the choice already counts.
	const off = byMail
		.getByRole('radiogroup', { name: 'New comments' })
		.getByRole('radio', { name: 'Off' });
	await off.click();
	await expect(off).toHaveAttribute('aria-checked', 'true');
});

// Both invitations are one template (share_invite), each kind with its own copy.
test('inviting someone to a shopping list or a meal plan mails them', async ({ page, request }) => {
	const { address } = await confirmedAccount(page, request, 'guest');
	const inviteeId = (await (await page.request.get('/api/v1/auth/me')).json()).id as string;
	await switchTo(page);
	const owner = `host${uniqueToken()}`;
	await createUser(page, { username: owner, role: 'user' });
	await switchTo(page, owner);
	const list = await (
		await page.request.post('/api/v1/shopping-lists', { data: { name: 'Picnic' } })
	).json();
	const res = await page.request.post(`/api/v1/shopping-lists/${list.id}/invitations`, {
		data: { userId: inviteeId }
	});
	expect(res.ok()).toBeTruthy();
	await mailWithSubject(request, address, `${owner} invites you to “Picnic”`);

	const plan = await (
		await page.request.post('/api/v1/meal-plans', { data: { name: 'Family week' } })
	).json();
	const planInvite = await page.request.post(`/api/v1/meal-plans/${plan.id}/invitations`, {
		data: { userId: inviteeId }
	});
	expect(planInvite.ok()).toBeTruthy();
	await mailWithSubject(request, address, `${owner} invites you to the meal plan “Family week”`);
});
