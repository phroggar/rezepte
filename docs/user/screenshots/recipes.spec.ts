import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { isMobile, prepare, shot } from './helpers';

const DETAIL = '/recipes/shepherd-s-pie';
/** Room above the comments tabs in its shot: the 64px sticky header plus air. */
const TAB_GAP = 110;

test('recipe-detail', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(DETAIL);
	await expect(page.getByRole('heading', { level: 1, name: "Shepherd's Pie" })).toBeVisible();
	await shot(page, 'recipe-detail');
});

test('comments', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(DETAIL);
	// The demo seeds two comments on Shepherd's Pie, by Mila and Jonas, both
	// new for the demo person, a week and a day before the frozen clock.
	// The comments wait behind their tab in the method column.
	const tab = page.getByRole('tab', { name: /^Comments/ });
	await tab.click();
	const comments = page.getByRole('tabpanel', { name: /^Comments/ });
	await expect(comments.getByText('Yesterday')).toBeVisible();
	// The tabs a little below the top, clear of the sticky header.
	await tab.evaluate(
		(el, gap) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - gap),
		TAB_GAP
	);
	// The photo and the composer both stay in frame: if the page is taller than
	// the viewport, scroll to the composer's bottom edge instead.
	await comments.getByRole('textbox').evaluate((el) => {
		const bottom = el.getBoundingClientRect().bottom;
		if (bottom > window.innerHeight - 16) window.scrollBy(0, bottom - window.innerHeight + 16);
	});
	await shot(page, 'comments');
});

test('lightbox', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(DETAIL);
	// The demo gives Shepherd's Pie three photos, so the label is
	// "Open photo 1 of 3"; the regex survives any count.
	await page.getByRole('button', { name: /^Open photo 1 of/ }).click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await shot(page, 'lightbox');
});

test('editor', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/recipes/new');
	// Role locators, like frontend/e2e: every editor list item repeats the
	// label of the field inside it, which leaves getByLabel ambiguous.
	await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Onion Tart');
	await shot(page, 'editor');
});

test('editor-ingredients', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(`${DETAIL}/edit`);
	await page.getByRole('heading', { name: 'Ingredients' }).scrollIntoViewIfNeeded();
	await shot(page, 'editor-ingredients');
});

test('editor-images', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(`${DETAIL}/edit`);
	// The section at the top of the band RecipeForm's observer counts as
	// current (80px under the top, 128px on a phone), so the sidebar and the
	// running head name Photos; scrolled only into view, the heading sat at
	// the bottom edge and the picture showed Basics.
	const gap = testInfo.project.name.startsWith('mobile') ? 128 : 80;
	await page
		.locator('#editor-section-images')
		.evaluate((el, gap) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - gap), gap);
	await shot(page, 'editor-images');
});

test('image-focus', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	// Lemon Drizzle Cake's upright cover is seeded centered: the dialog shows
	// it before a point is set, hint and all.
	await page.goto('/recipes/lemon-drizzle-cake/edit');
	await page.getByRole('button', { name: 'Photo focus', exact: true }).click();
	const dialog = page.getByRole('dialog');
	// The stage holds the cover and its neighbors; the point goes on the cover.
	const current = dialog.getByRole('application').locator('[data-current]');
	await expect(current.locator('img')).toHaveJSProperty('complete', true);
	// The point on the slice in front, low in the frame.
	const box = (await current.boundingBox())!;
	await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.7);
	await page.mouse.move(0, 0);
	// Let the point glide in and the sheet settle.
	await page.waitForTimeout(400);
	await shot(page, 'image-focus');
});

test('editor-editing', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(`${DETAIL}/edit`);
	// The hint names what Default means once the general setting has
	// loaded; before that it only says that it follows it.
	await expect(page.getByText('right now everyone may edit this recipe')).toBeVisible();
	await page.getByRole('radiogroup', { name: 'Who may edit this recipe' }).scrollIntoViewIfNeeded();
	await shot(page, 'editor-editing');
});

/** Opens the import dialog: the top bar's button, or on a phone "+" and then "Import". */
async function openImport(page: Page, testInfo: TestInfo) {
	await page.goto('/');
	if (isMobile(testInfo)) {
		await page.getByRole('button', { name: 'New', exact: true }).click();
		await page
			.getByRole('dialog')
			.getByRole('button', { name: /^Import/ })
			.click();
	} else {
		await page.getByRole('banner').getByRole('button', { name: 'Import', exact: true }).click();
	}
	await expect(page.getByRole('dialog', { name: 'Import recipe' })).toBeVisible();
}

test('import-dialog', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await openImport(page, testInfo);
	const dialog = page.getByRole('dialog', { name: 'Import recipe' });
	await dialog
		.getByLabel('Link or recipe text')
		.fill('https://www.example.com/recipes/onion-tart');
	await expect(dialog.getByText('to example.com')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
	await shot(page, 'import-dialog');
});

test('import-draft', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await openImport(page, testInfo);
	const dialog = page.getByRole('dialog', { name: 'Import recipe' });
	await dialog
		.getByLabel('Link or recipe text')
		.fill(
			'Onion Tart\nIngredients\n500 g onions\n200 g flour\nsalt to taste\nMethod\nSoften the onions.\n\nBake for 40 minutes.'
		);
	await dialog.getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page).toHaveURL('/recipes/new');
	await expect(dialog).toHaveCount(0);
	await expect(page.getByText('1 ingredient to check')).toBeVisible();
	if (isMobile(testInfo)) {
		// The hint, not the count: on a phone the rows stack and push it far down.
		await page.getByRole('button', { name: 'Looks right' }).scrollIntoViewIfNeeded();
	} else {
		// Through the rail, so the section it highlights is the one in view.
		const rail = page.getByRole('navigation', { name: 'Sections' });
		await rail.getByRole('button', { name: 'Ingredients' }).click();
		await expect(rail.getByRole('button', { name: 'Ingredients' })).toHaveAttribute(
			'aria-current',
			'true'
		);
		await expect(page.getByRole('heading', { name: /^Ingredients/ })).toBeInViewport();
		// Let the smooth scroll come to rest before the shot.
		await page.waitForFunction(
			() =>
				new Promise((done) => {
					const y = window.scrollY;
					requestAnimationFrame(() => requestAnimationFrame(() => done(window.scrollY === y)));
				})
		);
	}
	await shot(page, 'import-draft');
});

test('editor-times', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto('/recipes/new');
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	await step.fill('Bake for 25 to 30 minutes until golden.');
	await expect(page.getByRole('button', { name: '1 suggestion' })).toBeVisible();
	await step.scrollIntoViewIfNeeded();
	await shot(page, 'editor-times');
});

// The demo links Sausage Rolls step 4's phrase to the recipe's third photo.
const PHOTO_RECIPE = '/recipes/sausage-rolls';
const PHOTO_PHRASE = 'brush the tops';

test('editor-step-photo', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(`${PHOTO_RECIPE}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 4', exact: true });
	// High in the window, so the desktop picker has room to hang below the
	// step's "Link photo" instead of flipping up over the step.
	await step.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 160));
	await step.click();
	// The phrase selected through the editor, as frontend/e2e's selectInStep
	// does: a linked egg and the photo link split its text into several nodes,
	// but positions run on across them.
	await step.evaluate((field, wanted) => {
		const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
		let text = walker.nextNode();
		while (text && !text.textContent?.includes('brush')) text = walker.nextNode();
		if (!text) throw new Error('the phrase is not in step 4');
		const { editor } = field as any;
		const from = editor.view.posAtDOM(text, text.textContent!.indexOf('brush'));
		editor.chain().focus().setTextSelection({ from, to: from + wanted.length }).run();
	}, PHOTO_PHRASE);
	// "Photo" on a phone, "Link photo" elsewhere.
	await page.getByRole('button', { name: /^(Link photo|Photo)$/ }).click();
	// It opens on the photo the phrase links to now.
	await expect(page.getByRole('button', { name: 'Link photo 3', exact: true })).toBeVisible();
	await shot(page, 'editor-step-photo');
});

test('recipe-step-photo', async ({ page }, testInfo) => {
	await prepare(page, testInfo, { login: true });
	await page.goto(PHOTO_RECIPE);
	const phrase = page.locator('[data-step-photo]');
	// On a phone the step is centered, so it sits just above the sheet and the
	// top bar names the recipe. On desktop the page stays at the top: the
	// title and hero photo frame the step, and centering the phrase scrolled
	// both out of the shot.
	if (isMobile(testInfo)) await phrase.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	await phrase.click();
	await expect(page.getByRole('dialog').getByText('Photo 3 of 3')).toBeVisible();
	await shot(page, 'recipe-step-photo');
});
