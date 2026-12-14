import { expect, test } from '@playwright/test';
import { createUser, openDialog, signIn, switchTo, uniqueToken } from './helpers';

// The owner's Sign-in page, in whatever state the run left it: with Dex up
// (mise run oidc:up) the e2e task has saved Dex there, without it sign-in is
// off. Nothing here saves; the flows that need a provider that answers live
// in oidc.test.ts.

// The stubs below await route.fetch(); one still running at the end fails the teardown.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('owner sees the sign-in page; an admin is sent to settings', async ({ page }) => {
	await signIn(page);
	await page.goto('/settings/sign-in');
	const card = page.getByRole('region', { name: 'Sign-in' });
	await expect(card.getByText('Redirect URI for the provider')).toBeVisible();
	await expect(card.getByText(/\/api\/v1\/auth\/oidc\/callback$/)).toBeVisible();

	const name = `signin${uniqueToken()}`;
	await createUser(page, { username: name, role: 'admin' });
	await switchTo(page, name);
	await page.goto('/settings/sign-in');
	await expect(page).toHaveURL('/settings');
});

test('a wrong issuer shows a field error and saves nothing', async ({ page }) => {
	await signIn(page);
	// The card is told nobody is connected, so no switch warning stands
	// between the save and its error: oidc.test.ts may have an account linked
	// at Dex right now, and the warning has its own test there.
	await page.route('**/api/v1/settings/sign-in', async (route) => {
		if (route.request().method() !== 'GET') return route.continue();
		const response = await route.fetch();
		await route.fulfill({
			response,
			json: { ...(await response.json()), connected: 0, connectedWithoutPassword: 0 }
		});
	});

	await page.goto('/settings/sign-in');
	const card = page.getByRole('region', { name: 'Sign-in' });
	const dialog = await openDialog(
		page,
		card.getByRole('button', { name: /^(Set up sign-in|Edit)$/ }),
		'Set up sign-in'
	);
	await dialog.getByLabel('Issuer URL').fill('http://localhost:1/nothing');
	await dialog.getByLabel('Client ID').fill('rezepte');
	// With Dex up a secret is stored, and it never goes to another issuer: a
	// fresh one lets the save reach the server's discovery.
	await dialog.getByLabel('Client secret').fill('another-secret');
	const saved = page.waitForResponse(
		(r) => r.url().endsWith('/api/v1/settings/sign-in') && r.request().method() === 'PUT'
	);
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	expect((await saved).status()).toBe(422);
	await expect(dialog.getByText('No OpenID provider answers at this address.')).toBeVisible();
	await expect(dialog.getByLabel('Issuer URL')).toHaveAttribute('aria-invalid', 'true');
	// Read past the route: oidc.test.ts may change other fields meanwhile, never to this issuer.
	const stored = await (await page.request.get('/api/v1/settings/sign-in')).json();
	expect(stored.issuer).not.toBe('http://localhost:1/nothing');
});

test('a stored provider stays visible and can be turned off without a public URL', async ({
	page
}) => {
	await signIn(page);
	await page.route('**/api/v1/settings/sign-in', async (route) => {
		if (route.request().method() !== 'GET') return route.continue();
		await route.fulfill({
			json: {
				source: 'settings',
				issuer: 'https://id.example.org',
				clientId: 'rezepte',
				secretSet: true,
				name: 'Stored IdP',
				redirectUri: '',
				publicUrlMissing: true,
				connected: 0,
				connectedWithoutPassword: 0
			}
		});
	});
	await page.goto('/settings/sign-in');
	const card = page.getByRole('region', { name: 'Sign-in' });
	await expect(card.getByText('Stored IdP')).toBeVisible();
	await expect(card.getByText('rezepte', { exact: true })).toBeVisible();
	await expect(card.getByRole('button', { name: 'Turn off' })).toBeVisible();
	await expect(card.getByRole('button', { name: 'Edit' })).toHaveCount(0);

	// Nobody connected, and it still asks: the secret cannot be read back.
	await card.getByRole('button', { name: 'Turn off' }).click();
	const confirm = page.getByRole('dialog', { name: 'Turn off sign-in through Stored IdP?' });
	await expect(confirm).toContainText('removes the provider, the client ID and the secret');
	// Cancel only: the instance is shared with the other specs.
	await confirm.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirm).toBeHidden();
});

test('turning off lists the connected accounts behind a summary', async ({ page }) => {
	await signIn(page);
	await page.route('**/api/v1/settings/sign-in', async (route) => {
		if (route.request().method() !== 'GET') return route.continue();
		const response = await route.fetch();
		await route.fulfill({
			response,
			json: {
				...(await response.json()),
				source: 'settings',
				name: 'Stored IdP',
				connected: 4,
				connectedWithoutPassword: 1
			}
		});
	});
	// Four made-up accounts, so the box is the same whatever oidc.test.ts links.
	const account = (username: string, hasPassword: boolean) => ({
		id: username,
		username,
		displayName: `Person ${username}`,
		color: 'teal',
		role: 'member',
		avatarId: null,
		hasPassword,
		hasIdentity: true
	});
	await page.route('**/api/v1/users', (route) =>
		route.fulfill({
			json: {
				items: [
					account('ada', true),
					account('ben', false),
					account('cleo', true),
					account('dan', true),
					{ ...account('eve', true), hasIdentity: false }
				]
			}
		})
	);
	await page.goto('/settings/sign-in');
	await page
		.getByRole('region', { name: 'Sign-in' })
		.getByRole('button', { name: 'Turn off' })
		.click();
	const confirm = page.getByRole('dialog', { name: 'Turn off sign-in through Stored IdP?' });

	const summary = confirm.getByRole('button', { name: /4 connected accounts/ });
	await expect(summary).toContainText('1 needs a setup link');
	// Four slots hold all four faces; a count only takes the last slot beyond that.
	await expect(summary).not.toContainText('+');
	await expect(confirm.getByText('Person ada')).toBeHidden();

	await summary.click();
	// Who needs a setup link first, then who keeps their password.
	await expect(confirm.getByRole('listitem')).toHaveCount(4);
	await expect(confirm.getByRole('list')).toHaveText([
		/Person ben/,
		/Person ada.*Person cleo.*Person dan/
	]);
	await expect(confirm.getByText('Without a password · 1')).toBeVisible();
	await expect(confirm.getByText('With a password · 3')).toBeVisible();
	await confirm.getByRole('button', { name: 'Cancel' }).click();
});
