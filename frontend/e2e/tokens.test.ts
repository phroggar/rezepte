import { expect, test, type Page } from '@playwright/test';
import { createUser, signIn, uniqueToken } from './helpers';

/**
 * Signs in an admin of the test's own: tokens pile up on whoever creates
 * them, and the shared `admin` is every worker's.
 */
async function signInFreshAdmin(page: Page): Promise<void> {
	const username = `tok${uniqueToken()}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username, role: 'admin' });
	await page.context().clearCookies();
	await signIn(page, username);
}

test('an admin creates, sees once and revokes an API token', async ({ page }) => {
	const name = `token-${uniqueToken()}`;
	await signInFreshAdmin(page);
	await page.goto('/settings/api');

	// One create button, in the token card, with or without tokens.
	await page.getByRole('button', { name: 'Create token' }).click();
	// Scoped to the dialog from here on: "Create" is otherwise a substring
	// match of the page's own "Create token" button(s) (getByRole's name
	// match is substring, not exact, unless asked), so the bare query is
	// ambiguous once the dialog is open too.
	const createDialog = page.getByRole('dialog');
	await createDialog.getByLabel('Name').fill(name);
	// The expiry control is a Bits UI Select, not a native <select>: Select.svelte
	// (settings.test.ts documents the same thing for the role picker) renders the
	// trigger as a plain <button> carrying only the aria-label passed as `label`
	// ("Lifetime" here), not role="combobox" - confirmed against
	// select-trigger.svelte in bits-ui, which renders `<button>` with no role
	// override. The popover items are real `role="option"`s.
	await createDialog.getByRole('button', { name: 'Lifetime' }).click();
	await page.getByRole('option', { name: 'No expiry' }).click();
	await createDialog.getByRole('button', { name: 'Create', exact: true }).click();

	// Shown exactly once, in the dialog that only its own button closes.
	const revealDialog = page.getByRole('dialog');
	const secret = revealDialog.getByText(/^rzp_/);
	await expect(secret).toBeVisible();
	const raw = (await secret.textContent()) ?? '';
	expect(raw.startsWith('rzp_')).toBe(true);
	await page.keyboard.press('Escape');
	await expect(secret).toBeVisible();
	await page.getByRole('button', { name: 'I have saved it' }).click();
	await expect(secret).toBeHidden();

	// With a valid token, step one of the AI-assistant recipe is done.
	await expect(page.getByText('Done. Your tokens are listed below.')).toBeVisible();

	// The list never shows the secret. TokenTable/TokenRow are a `<ul>`/`<li>`,
	// not a `<table>`, so this is a listitem rather than a row - see
	// settings.test.ts's own user-list flow for the same list/listitem pattern.
	const row = page
		.getByRole('list', { name: 'API tokens' })
		.getByRole('listitem')
		.filter({ hasText: name });
	await expect(row).toBeVisible();
	await expect(page.getByText(raw, { exact: true })).toBeHidden();

	await row.getByRole('button', { name: `Revoke the token “${name}”` }).click();
	// exact:true, scoped to the confirm dialog: the icon button just clicked
	// carries an aria-label ('Revoke the token "..."') that also substring-
	// matches a bare "Revoke" query.
	await page.getByRole('dialog').getByRole('button', { name: 'Revoke', exact: true }).click();
	await expect(row).toBeHidden();
});

test('a Delete recipes token carries the delete scope, a users-only one no MCP snippet', async ({
	page
}) => {
	await signInFreshAdmin(page);
	await test.step('a Delete recipes token carries the delete scope', async () => {
		const name = `full-${uniqueToken()}`;
		await page.goto('/settings/api');
		await page.getByRole('button', { name: 'Create token' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Name').fill(name);
		const recipes = dialog.getByRole('radiogroup', { name: 'Recipes' });
		await recipes.getByRole('radio', { name: 'Delete' }).click();
		// The levels stack, so the sentence under the ladder names all three.
		await expect(recipes).toHaveAccessibleDescription('Can read, write and delete recipes.');
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();

		const reveal = page.getByRole('dialog');
		await expect(reveal.getByRole('radio', { name: 'Claude Code' })).toBeVisible();
		await expect(
			reveal.getByText(/claude mcp add --transport http rezepte http:\/\/.+\/mcp/)
		).toBeVisible();
		await reveal.getByRole('radio', { name: 'JSON' }).click();
		await expect(reveal.getByText('"mcpServers"')).toBeVisible();

		await page.getByRole('dialog').getByRole('button', { name: 'I have saved it' }).click();

		// Scoped to this token's own row: parallel workers share the account,
		// and an unscoped text match can catch another test's row with the
		// identical scope list.
		const row = page
			.getByRole('list', { name: 'API tokens' })
			.getByRole('listitem')
			.filter({ hasText: name });
		// One plaque per area, naming the deepest level rather than the scopes.
		await expect(row.getByRole('listitem').filter({ hasText: 'Recipes' })).toContainText('Delete');
		await expect(row.getByRole('listitem').filter({ hasText: 'Accounts' })).toContainText('None');
	});
	await test.step('a users-only token gets no MCP snippet', async () => {
		const name = `users-${uniqueToken()}`;
		await page.goto('/settings/api');
		await page.getByRole('button', { name: 'Create token' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Name').fill(name);
		await dialog
			.getByRole('radiogroup', { name: 'Recipes' })
			.getByRole('radio', { name: 'None' })
			.click();
		await dialog
			.getByRole('radiogroup', { name: 'Accounts' })
			.getByRole('radio', { name: 'Read' })
			.click();
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();

		const reveal = page.getByRole('dialog');
		await expect(reveal.getByText(/^rzp_/)).toBeVisible();
		await expect(reveal.getByRole('radio', { name: 'Claude Code' })).toHaveCount(0);
		await reveal.getByRole('button', { name: 'I have saved it' }).click();
	});
});

test('a token with no access says so before it is submitted', async ({ page }) => {
	await signIn(page);
	await page.goto('/settings/api');
	await page.getByRole('button', { name: 'Create token' }).click();
	const dialog = page.getByRole('dialog');
	const hint = dialog.getByRole('alert').filter({ hasText: 'This token could do nothing' });
	const recipes = dialog.getByRole('radiogroup', { name: 'Recipes' });

	// Accounts start at None, so taking Recipes down to None leaves nothing.
	await expect(recipes.getByRole('radio', { name: 'Read' })).toBeChecked();
	await expect(hint).toBeHidden();
	await recipes.getByRole('radio', { name: 'None' }).click();
	await expect(hint).toBeVisible();
	await recipes.getByRole('radio', { name: 'Read' }).click();
	await expect(hint).toBeHidden();
});

test("an admin sees another admin's token only in the everyone view", async ({ page }) => {
	const issuer = `iss${uniqueToken()}`;
	const theirs = `theirs-${uniqueToken()}`;
	await signIn(page);
	await createUser(page, { username: issuer, role: 'admin' });

	// The other admin issues a token of their own.
	await page.context().clearCookies();
	await signIn(page, issuer);
	const created = await page.request.post('/api/v1/tokens', {
		data: { name: theirs, scopes: ['recipes:read'] }
	});
	expect(created.ok()).toBeTruthy();

	await page.context().clearCookies();
	await signIn(page);
	const listed = page.waitForResponse(
		(r) => new URL(r.url()).pathname === '/api/v1/tokens' && r.request().method() === 'GET'
	);
	await page.goto('/settings/api');
	await listed;
	const list = page.getByRole('region', { name: 'API tokens' });
	// Own tokens by default: theirs is not in the list.
	await expect(list.getByRole('heading', { name: theirs })).toHaveCount(0);

	await list.getByRole('switch', { name: 'Everyone’s tokens' }).click();
	await expect(page).toHaveURL(/all=1/);
	const tag = list
		.getByRole('listitem')
		.filter({ has: page.getByRole('heading', { name: theirs }) });
	await expect(tag).toBeVisible();
	// The everyone view names the issuer on the tag...
	await expect(tag).toContainText(issuer);
	// ...by mark and name only: the tag's edge stays neutral, never the issuer's color.
	await expect
		.poll(() =>
			tag.evaluate((el) => {
				const cs = getComputedStyle(el);
				return cs.borderLeftColor === cs.borderTopColor;
			})
		)
		.toBe(true);

	// ...and narrows to one issuer by chip.
	await list.getByRole('button', { name: new RegExp(`^${issuer}`) }).click();
	await expect(page).toHaveURL(new RegExp(`user=`));
	await expect(
		list.getByRole('list', { name: 'API tokens' }).getByRole('heading', { level: 3 })
	).toHaveText([theirs]);
});

test('a Shopping lists token reaches the lists API', async ({ page, request }) => {
	const name = `lists-${uniqueToken()}`;
	await signInFreshAdmin(page);
	await page.goto('/settings/api');
	await page.getByRole('button', { name: 'Create token' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Name').fill(name);
	await dialog
		.getByRole('radiogroup', { name: 'Shopping lists' })
		.getByRole('radio', { name: 'Write' })
		.click();
	await dialog.getByRole('button', { name: 'Create', exact: true }).click();

	const reveal = page.getByRole('dialog');
	const secret = reveal.getByText(/^rzp_/);
	await expect(secret).toBeVisible();
	const raw = (await secret.textContent()) ?? '';
	await reveal.getByRole('button', { name: 'I have saved it' }).click();

	const row = page
		.getByRole('list', { name: 'API tokens' })
		.getByRole('listitem')
		.filter({ hasText: name });
	await expect(row.getByRole('listitem').filter({ hasText: 'Shopping lists' })).toContainText(
		'Write'
	);

	const res = await request.get('/api/v1/shopping-lists', {
		headers: { Authorization: `Bearer ${raw}` }
	});
	expect(res.status()).toBe(200);
});
