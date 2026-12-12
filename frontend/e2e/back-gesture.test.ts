import { expect, test, type Page } from '@playwright/test';
import {
	createRecipe,
	historyLength,
	loadFixture,
	login,
	loginFresh,
	openDialog,
	personalPlanId,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';
import {
	answerFor,
	createRecipeFromFixture,
	openRefine,
	refineDialog,
	sendNote,
	sse,
	stubRefine,
	toReview
} from './refine-helpers';
import { capsule, gemma, qwen, stubAi } from './scan-helpers';

// Android's Back is a close request: every covering layer holds a
// CloseWatcher while it is open (closeOnBack), and the newest one closes
// first. Chromium has the API but Playwright has no Back gesture, so an init
// script records the live watchers and `pressBack` asks the newest to close.

const recordWatchers = () => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const w = window as any;
	const Real = w.CloseWatcher;
	const live: unknown[] = [];
	const drop = (watcher: unknown) => {
		const i = live.indexOf(watcher);
		if (i >= 0) live.splice(i, 1);
	};
	w.__watchers = live;
	w.CloseWatcher = class extends Real {
		constructor(...args: unknown[]) {
			super(...args);
			live.push(this);
			this.addEventListener('close', () => drop(this));
		}
		destroy() {
			drop(this);
			super.destroy();
		}
	};
};

// Plays Android's Back: the newest live watcher, else a real history step.
// It follows creation order, not the platform's grouping of watchers made
// without user activation.
const pressBack = (page: Page) =>
	page.evaluate(() => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const top = (window as any).__watchers.at(-1);
		if (top) top.requestClose();
		else history.back();
	});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const watchers = (page: Page) => page.evaluate(() => (window as any).__watchers.length as number);

test.beforeEach(async ({ page }) => {
	await page.addInitScript(recordWatchers);
});

/** The meal plan's calendar dialog with the replace confirm over it. */
async function openStackedConfirm(page: Page) {
	await loginFresh(page);
	await page.goto(`/plans/${await personalPlanId(page)}`);
	const open = async () => {
		await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
		await page.getByRole('menuitem', { name: 'Subscribe in calendar' }).click();
		const dialog = page.getByRole('dialog', { name: 'Subscribe in calendar' });
		await expect(dialog).toBeVisible();
		return dialog;
	};
	let dialog = await open();
	await dialog.getByRole('button', { name: 'Create link' }).click();
	await expect(dialog.getByRole('textbox', { name: 'Your calendar link' })).toBeVisible();
	await dialog.getByRole('button', { name: 'Done' }).last().click();
	await expect(dialog).toBeHidden();
	dialog = await open();
	await dialog.getByRole('button', { name: 'Make a new link' }).click();
	const confirm = page.getByRole('dialog', { name: 'Make a new link?' });
	await expect(confirm).toBeVisible();
	return { dialog, confirm };
}

test('back closes the open sheet and stays on the page', async ({ page, isMobile }) => {
	await login(page);
	await expect(page).toHaveURL('/');
	let sheet;
	if (isMobile) {
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('button', { name: 'You' })
			.click();
		sheet = page.getByRole('dialog', { name: 'admin' });
	} else {
		await page.getByRole('button', { name: 'Filters' }).click();
		sheet = page.getByRole('dialog', { name: 'Filters' });
	}
	await expect(sheet).toBeVisible();
	await expect.poll(() => watchers(page)).toBe(1);
	const url = page.url();
	const length = await historyLength(page);

	await pressBack(page);
	await expect(sheet).toBeHidden();
	expect(page.url()).toBe(url);
	expect(await historyLength(page)).toBe(length);
	await expect.poll(() => watchers(page)).toBe(0);
});

test('back closes only the top of two stacked layers', async ({ page }) => {
	const { dialog, confirm } = await openStackedConfirm(page);
	await expect.poll(() => watchers(page)).toBe(2);

	await pressBack(page);
	await expect(confirm).toBeHidden();
	await expect(dialog).toBeVisible();
	await expect.poll(() => watchers(page)).toBe(1);
});

test('closing a sheet through its own button leaves no watcher', async ({ page }) => {
	await login(page);
	await expect(page).toHaveURL('/');
	await page.getByRole('button', { name: 'Filters' }).click();
	const panel = page.getByRole('dialog', { name: 'Filters' });
	await expect(panel).toBeVisible();
	await expect.poll(() => watchers(page)).toBe(1);

	await panel.getByRole('button', { name: 'Done' }).click();
	await expect(panel).toBeHidden();
	await expect.poll(() => watchers(page)).toBe(0);
});

test('back closes the lightbox and stays on the recipe', async ({ page }) => {
	await login(page);
	const recipe = await createRecipe(page, { ...loadFixture(1), title: `Back ${uniqueToken()}` });
	await uploadImage(page, recipe.id, tinyPng([200, 120, 40]));
	await uploadImage(page, recipe.id, tinyPng([40, 120, 200]));
	await page.goto(`/recipes/${recipe.slug}`);
	await page.getByRole('button', { name: 'Open photo 1 of 2' }).click();
	const lightbox = page.getByRole('dialog');
	await expect(lightbox.getByText('1 / 2')).toBeVisible();
	await expect.poll(() => watchers(page)).toBe(1);

	await pressBack(page);
	await expect(lightbox).toBeHidden();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect.poll(() => watchers(page)).toBe(0);
});

test('back closes the ingredient sheet in cooking mode before leaving it', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile, 'the ingredient sheet covers the step on a phone');
	await login(page);
	const recipe = await createRecipe(page, { ...loadFixture(0), title: `Cook ${uniqueToken()}` });
	await page.goto(`/recipes/${recipe.slug}/cook`);
	await page.getByRole('button', { name: /^Ingredients · / }).click();
	const sheet = page.getByRole('dialog', { name: 'Ingredients' });
	await expect(sheet).toBeVisible();
	await expect.poll(() => watchers(page)).toBe(1);

	await pressBack(page);
	await expect(sheet).toBeHidden();
	await expect(page).toHaveURL(/\/cook\?step=1$/);
	await expect.poll(() => watchers(page)).toBe(0);
});

// It refuses Back rather than having no watcher, or Back would leave the
// page and the secret with it; each refusal arms a fresh watcher.
test('the token reveal ignores back', async ({ page }) => {
	await login(page);
	await expect(page).toHaveURL('/');
	await page.goto('/settings/api');
	await page.getByRole('button', { name: 'Create token' }).click();
	const create = page.getByRole('dialog');
	await create.getByLabel('Name').fill(`back-${uniqueToken()}`);
	await create.getByRole('button', { name: 'Create', exact: true }).click();

	const secret = page.getByRole('dialog').getByText(/^rzp_/);
	await expect(secret).toBeVisible();
	await expect.poll(() => watchers(page)).toBe(1);
	for (let press = 0; press < 2; press++) {
		await pressBack(page);
		await expect.poll(() => watchers(page)).toBe(1);
	}
	await expect(secret).toBeVisible();
	await expect(page).toHaveURL('/settings/api');
	await page.getByRole('button', { name: 'I have saved it' }).click();
	await expect(secret).toBeHidden();
});

test('escape closes one layer at a time', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone has no Escape key');
	const { dialog, confirm } = await openStackedConfirm(page);

	await page.keyboard.press('Escape');
	await expect(confirm).toBeHidden();
	await expect(dialog).toBeVisible();
	await expect.poll(() => watchers(page)).toBe(1);
});

test('escape in the to-list calendar folds only the calendar', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone has no Escape key');
	await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
	await loginFresh(page);
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${uniqueToken()}` });
	const id = await personalPlanId(page);
	const made = await page.request.post(`/api/v1/meal-plans/${id}/entries`, {
		data: { day: '2026-11-18', recipeId: pie.id }
	});
	expect(made.ok(), await made.text()).toBe(true);
	await page.goto(`/plans/${id}?from=2026-11-16`);

	const dialog = await openDialog(
		page,
		page.getByRole('main').getByRole('button', { name: /^Put on the list/ }),
		'Put on the list'
	);
	const days = dialog.getByRole('button', { name: /^Days/ });
	await days.click();
	await expect(days).toHaveAttribute('aria-expanded', 'true');
	await dialog.locator('[data-bits-day][data-value="2026-11-20"]').focus();
	await page.keyboard.press('Escape');
	await expect(days).toHaveAttribute('aria-expanded', 'false');
	await expect(dialog).toBeVisible();
});

test.describe('the refine review', () => {
	// WebKit's service worker answers past `page.route`, so the stubs would miss.
	test.use({ serviceWorkers: 'block' });

	test('back steps to the wait, then closes, and keeps the choices', async ({ page }) => {
		await login(page);
		await stubAi(page, { text: qwen, image: gemma });
		const recipe = await createRecipeFromFixture(page);
		const seen = await stubRefine(page, () => answerFor(sse('happy'), recipe));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		await openRefine(page);
		await sendNote(page);
		await toReview(page);
		const review = page.getByRole('dialog', { name: 'Review suggestions' });
		const servings = review
			.getByRole('radiogroup', { name: 'Change: Servings' })
			.getByRole('radio', { name: /^New/ });
		await servings.locator('xpath=ancestor::label').click();
		await expect(servings).toBeChecked();
		const url = page.url();

		await pressBack(page);
		await expect(review).toBeHidden();
		const go = refineDialog(page).getByRole('button', { name: 'Review suggestions', exact: true });
		await expect(go).toBeVisible();
		await pressBack(page);
		await expect(refineDialog(page)).toBeHidden();
		expect(page.url()).toBe(url);
		await capsule(page).getByRole('button').click();
		await go.click();
		await expect(servings).toBeChecked();
		expect(seen.deletes).toEqual([]);
	});

	test('back on a reopened review steps to the wait', async ({ page }) => {
		await login(page);
		await stubAi(page, { text: qwen, image: gemma });
		const recipe = await createRecipeFromFixture(page);
		await stubRefine(page, () => answerFor(sse('happy'), recipe));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		await openRefine(page);
		await sendNote(page);
		await toReview(page);
		const review = page.getByRole('dialog', { name: 'Review suggestions' });
		await page.keyboard.press('Escape');
		await expect(review).toBeHidden();
		await page
			.getByRole('button', { name: 'Refine – suggestions open', exact: true })
			.filter({ visible: true })
			.click();
		await expect(review).toBeVisible();

		await pressBack(page);
		await expect(review).toBeHidden();
		await expect(
			refineDialog(page).getByRole('button', { name: 'Review suggestions', exact: true })
		).toBeVisible();
	});

	test('back with an edit row open closes only the edit', async ({ page }) => {
		await login(page);
		await stubAi(page, { text: qwen, image: gemma });
		const recipe = await createRecipeFromFixture(page);
		await stubRefine(page, () => answerFor(sse('happy'), recipe));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		await openRefine(page);
		await sendNote(page);
		await toReview(page);
		const review = page.getByRole('dialog', { name: 'Review suggestions' });
		await review
			.getByRole('radiogroup', { name: 'Change: Senf' })
			.getByRole('button', { name: 'Adjust new value' })
			.click();
		const done = review.getByRole('button', { name: 'Done' });
		await expect(done).toBeVisible();

		await pressBack(page);
		await expect(done).toBeHidden();
		await expect(review).toBeVisible();
		await pressBack(page);
		await expect(review).toBeHidden();
		await expect(refineDialog(page)).toBeVisible();
	});
});
