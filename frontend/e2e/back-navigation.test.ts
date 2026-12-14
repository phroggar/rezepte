import { expect, test, type Page } from '@playwright/test';
import {
	cards,
	createRecipe,
	historyLength,
	loadFixture,
	login,
	openNewRecipe,
	openRecipeMenu,
	uniqueToken
} from './helpers';

// A finished page (saved, canceled, discarded, deleted, gone) leaves no
// history entry behind: Back never lands on it again.

// The overview the sign-in opens is the first entry: a Back that skips a
// finished page lands there.
test.beforeEach(async ({ page }) => {
	await login(page);
});

const title = (page: Page) => page.getByRole('textbox', { name: 'Title', exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();

/** A fresh recipe, opened from the overview searched for it; returns its slug and title. */
async function openFromOverview(page: Page) {
	const token = uniqueToken();
	const name = `Detour ${token}`;
	const recipe = await createRecipe(page, { ...loadFixture(4), title: name });
	await page.goto(`/?q=${token}`);
	await cards(page).filter({ hasText: name }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	return { slug: recipe.slug, name, token };
}

async function openEditor(page: Page, slug: string) {
	await openRecipeMenu(page);
	await page.getByRole('menuitem', { name: 'Edit' }).click();
	await expect(page).toHaveURL(`/recipes/${slug}/edit`);
	await expect(title(page)).toBeVisible();
}

test(
	'back after saving an edit lands on the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { slug, token } = await openFromOverview(page);
		await openEditor(page, slug);
		const renamed = `Renamed ${token}`;
		await title(page).fill(renamed);
		await save(page);
		await expect(page).toHaveURL(`/recipes/${slug}`);
		await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();

		await page.goBack();
		await expect(page).toHaveURL(`/?q=${token}`);
		await expect(cards(page).filter({ hasText: renamed })).toBeVisible();
	}
);

test(
	'back after canceling an edit lands on the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { slug, token } = await openFromOverview(page);
		await openEditor(page, slug);
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(page).toHaveURL(`/recipes/${slug}`);

		await page.goBack();
		await expect(page).toHaveURL(`/?q=${token}`);
	}
);

test(
	'back after discarding an edit left with back lands on the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { slug, token } = await openFromOverview(page);
		await openEditor(page, slug);
		await title(page).fill(`Half done ${token}`);

		await page.goBack();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByText('Discard changes?')).toBeVisible();
		await dialog.getByRole('button', { name: 'Discard' }).click();
		await expect(page).toHaveURL(`/recipes/${slug}`);

		await page.goBack();
		await expect(page).toHaveURL(`/?q=${token}`);
	}
);

test(
	'back after discarding a canceled edit lands on the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { slug, token } = await openFromOverview(page);
		await openEditor(page, slug);
		await title(page).fill(`Half done ${token}`);

		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByText('Discard changes?')).toBeVisible();
		await dialog.getByRole('button', { name: 'Discard' }).click();
		await expect(page).toHaveURL(`/recipes/${slug}`);

		await page.goBack();
		await expect(page).toHaveURL(`/?q=${token}`);
	}
);

test(
	'keep editing after cancel leaves the editor where it was',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { slug, token } = await openFromOverview(page);
		await openEditor(page, slug);
		await title(page).fill(`Half done ${token}`);
		const before = await historyLength(page);

		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByText('Discard changes?')).toBeVisible();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toBeHidden();

		await expect(page).toHaveURL(`/recipes/${slug}/edit`);
		await expect(title(page)).toHaveValue(`Half done ${token}`);
		expect(await historyLength(page)).toBe(before);

		await page.goBack();
		await expect(page.getByRole('dialog').getByText('Discard changes?')).toBeVisible();
	}
);

test(
	'back after saving a new recipe lands on the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const name = `Fresh ${uniqueToken()}`;
		await page.goto('/');
		await openNewRecipe(page);
		await title(page).fill(name);
		await page.getByRole('textbox', { name: 'Ingredient', exact: true }).first().fill('Flour');
		await page.getByRole('textbox', { name: 'Step 1', exact: true }).fill('Stir.');
		await save(page);
		await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();

		await page.goBack();
		await expect(page).toHaveURL('/');
	}
);

test(
	'saving an edit opened directly stays in the app',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await createRecipe(page, {
			...loadFixture(4),
			title: `Direct ${uniqueToken()}`
		});
		await page.goto(`/recipes/${recipe.slug}/edit`);
		await expect(title(page)).toBeVisible();
		const before = await historyLength(page);

		await save(page);
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
		expect(await historyLength(page)).toBe(before);
	}
);

test(
	'back after reloading the editor still lands on the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { slug, token } = await openFromOverview(page);
		await openEditor(page, slug);
		await page.reload();
		await expect(title(page)).toBeVisible();
		await save(page);
		await expect(page).toHaveURL(`/recipes/${slug}`);

		await page.goBack();
		await expect(page).toHaveURL(`/?q=${token}`);
	}
);

test('back after deleting a recipe skips it', { tag: '@desktop-only' }, async ({ page }) => {
	const { token } = await openFromOverview(page);
	await openRecipeMenu(page);
	await page.getByRole('menuitem', { name: 'Delete' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(page).toHaveURL(`/?q=${token}`);
	await expect(page.getByRole('heading', { name: 'Nothing found' })).toBeVisible();

	await page.goBack();
	await expect(page).toHaveURL('/');
});

test('back after deleting a list skips it', async ({ page, isMobile }) => {
	const name = `Gone ${uniqueToken()}`;
	const created = await page.request.post('/api/v1/shopping-lists', { data: { name } });
	expect(created.ok()).toBeTruthy();
	const { id } = (await created.json()) as { id: string };

	await page.goto('/lists');
	await page.getByRole('link', { name: new RegExp(name) }).click();
	await expect(page).toHaveURL(`/lists/${id}`);
	await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
	// A hover on the back arrow would cache /lists with the list still on it
	// (hidden on a desktop, so the event goes to it directly).
	if (!isMobile) {
		await page
			.getByRole('main')
			.getByRole('link', { name: 'Back', exact: true, includeHidden: true })
			.dispatchEvent('mouseover');
	}

	await page.getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'Delete list' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page).toHaveURL('/lists');
	await expect(page.getByRole('heading', { level: 3, name })).toHaveCount(0);

	await page.goBack();
	await expect(page).toHaveURL('/');
});

test('canceling a new list goes back to the lists', async ({ page, isMobile }) => {
	await page.goto('/lists');
	if (isMobile) {
		await page.getByRole('button', { name: 'New list', exact: true }).click();
		await page
			.getByRole('dialog', { name: 'New list' })
			.getByRole('button', { name: /Start one yourself/ })
			.click();
	} else {
		await page.getByRole('banner').getByRole('button', { name: 'New list', exact: true }).click();
	}
	await expect(page).toHaveURL('/lists/new');

	await page.getByRole('link', { name: 'Cancel', exact: true }).filter({ visible: true }).click();
	await expect(page).toHaveURL('/lists');

	await page.goBack();
	await expect(page).toHaveURL('/');
});

test('finishing cooking returns to the recipe', { tag: '@desktop-only' }, async ({ page }) => {
	const { slug, token } = await openFromOverview(page);
	await page
		.getByRole('link', { name: /^(Start cook|Cook) mode$/ })
		.filter({ visible: true })
		.first()
		.click();
	await expect(page).toHaveURL(/\/cook\?step=1$/);
	await page.getByRole('button', { name: 'Back to the recipe' }).click();
	await expect(page).toHaveURL(`/recipes/${slug}`);

	await page.goBack();
	await expect(page).toHaveURL(`/?q=${token}`);
});

// The back button is the phone header's.
test(
	"the recipe's back button restores the overview's search",
	{ tag: '@mobile-only' },
	async ({ page }) => {
		const { token } = await openFromOverview(page);
		await page.getByRole('button', { name: 'Back', exact: true }).click();
		await expect(page).toHaveURL(`/?q=${token}`);
	}
);

// The back arrow is the phone header's.
test(
	"the plan's back arrow returns to the plans overview",
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.goto('/plans');
		await page.getByRole('article').getByRole('link', { name: 'My plan', exact: true }).click();
		await expect(page).toHaveURL(/\/plans\/[^/]+$/);

		await page.getByRole('main').getByRole('link', { name: 'Back', exact: true }).click();
		await expect(page).toHaveURL(/\/plans$/);

		await page.goBack();
		await expect(page).toHaveURL('/');
	}
);
