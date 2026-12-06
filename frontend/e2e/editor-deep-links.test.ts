import { expect, test, type Page } from '@playwright/test';
import { createRecipe, loadFixture, login, openNewRecipe, uniqueToken } from './helpers';

test.beforeEach(async ({ page }) => {
	await login(page);
});

// A recipe with nothing in the section the link points at.
async function openSparse(page: Page, section: string) {
	const recipe = await createRecipe(page, {
		...loadFixture(0),
		title: `Sparse ${uniqueToken()}`,
		ingredientGroups: [{ name: null, ingredients: [] }],
		steps: []
	});
	await page.goto(`/recipes/${recipe.slug}/edit#editor-section-${section}`);
}

// The section settles at its scroll offset (under `EditorBar` on a phone),
// or lower when the page is too short to scroll it that far.
async function expectAtTop(page: Page, section: string) {
	const at = page.locator(`#editor-section-${section}`);
	// The page's `scroll-padding-top` (the bar) plus the section's own margin.
	const margin = await at.evaluate(
		(el) =>
			parseFloat(getComputedStyle(el).scrollMarginTop) +
			(parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0)
	);
	await expect(async () => {
		const box = await at.boundingBox();
		expect(box!.y).toBeGreaterThanOrEqual(margin - 4);
		const atEnd = await page.evaluate(
			() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 80
		);
		if (!atEnd) expect(box!.y).toBeLessThanOrEqual(margin + 4);
	}).toPass();
}

test('opens at the ingredients section with its first field focused', async ({ page }) => {
	await openSparse(page, 'ingredients');
	await expect(page.getByRole('textbox', { name: 'Amount' }).first()).toBeFocused();
	await expectAtTop(page, 'ingredients');
});

test('opens at the steps section with its first field focused', async ({ page }) => {
	await openSparse(page, 'steps');
	await expect(page.getByRole('textbox', { name: 'Step 1' })).toBeFocused();
	await expectAtTop(page, 'steps');
});

test('opens at the images section with its dropzone focused', async ({ page }) => {
	await openSparse(page, 'images');
	await expect(page.getByLabel('Choose photos')).toBeFocused();
	await expectAtTop(page, 'images');
});

test('saves a recipe without an ingredient', async ({ page }) => {
	await openNewRecipe(page);
	await page.getByRole('textbox', { name: 'Title', exact: true }).fill(`Plain ${uniqueToken()}`);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(/\/recipes\/(?!new)[^/]+$/);
});
