import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
	expect,
	test,
	type Browser,
	type Locator,
	type Page,
	type TestInfo
} from '@playwright/test';
import { limits } from '../src/lib/api/limits.gen';
import type { Recipe, RecipeInput } from '../src/lib/api/recipes';
import {
	createRecipe,
	createUser,
	loadFixture,
	login,
	openDialog,
	openNewRecipe,
	personalPlanId,
	searchField,
	uniqueToken,
	type Refusal
} from './helpers';
import { stubAi } from './scan-helpers';

// The fields that carry a limit through `rule`, each with its editor id.
// A field moved onto the pattern joins this list.
const gallery = ['editor-title', 'editor-sourceName', 'editor-sourceUrl', 'editor-description'];

const boxOf = (field: Locator) => field.locator('xpath=ancestor::*[@data-limit-box][1]');
const pillOf = (field: Locator) => boxOf(field).locator('[data-limit-pill]');

async function rect(l: Locator) {
	const box = await l.boundingBox();
	expect(box).not.toBeNull();
	return box!;
}

async function editor(page: Page) {
	await login(page);
	await openNewRecipe(page);
}

test('every listed field draws its fill line and count', async ({ page }) => {
	await editor(page);
	for (const id of gallery) {
		const field = page.locator(`#${id}`);
		await expect(boxOf(field).locator('[data-limit-line]')).toHaveCount(1);
		await expect(pillOf(field)).toHaveAttribute('aria-hidden', 'true');
	}
});

test('the count grows out of the line at two thirds and turns primary at 90%', async ({ page }) => {
	await editor(page);
	const title = page.locator('#editor-title');
	const pill = pillOf(title);

	await title.fill('a'.repeat(120));
	await expect(pill).toHaveAttribute('data-state', 'idle');

	await title.fill('a'.repeat(140));
	await expect(pill).toHaveAttribute('data-state', 'neutral');
	await expect(pill).toHaveText('60');

	await title.fill('a'.repeat(185));
	await expect(pill).toHaveAttribute('data-state', 'warn');
	await expect(pill).toHaveText('15');
	await expect(boxOf(title).getByRole('status')).toHaveText('15 characters left');
});

test('a paste far over the limit keeps the count inside the field', async ({ page }) => {
	await editor(page);
	const description = page.locator('#editor-description');
	await description.focus();
	await page.keyboard.insertText('x'.repeat(100_000));

	const pill = pillOf(description);
	await expect(pill).toHaveAttribute('data-state', 'over');
	await expect(pill).toHaveText(/^−/);
	const box = await rect(boxOf(description));
	const p = await rect(pill);
	expect(p.x).toBeGreaterThanOrEqual(box.x);
	expect(p.x + p.width).toBeLessThanOrEqual(box.x + box.width);

	// The bubble says why, and the field points at it.
	const bubble = page.locator('#editor-description-error');
	await expect(bubble).toContainText('98,000 characters too long');
	await expect(description).toHaveAttribute('aria-invalid', 'true');
	await expect(description).toHaveAttribute('aria-describedby', /editor-description-error/);
	await expect(description).toHaveAccessibleDescription(/98,000\scharacters too long/);

	// The excess is marked behind the text.
	await expect(boxOf(description).locator('mark')).toHaveCount(1);
});

test('the count stays clear of a scrolled text area’s scrollbar', async ({ page }) => {
	await editor(page);
	const description = page.locator('#editor-description');
	await description.fill('Line of a long description.\n'.repeat(70));
	await description.evaluate((el) => (el.scrollTop = el.scrollHeight));

	const area = await rect(description);
	const p = await rect(pillOf(description));
	const gutter = { x: area.x + area.width - 12, y: area.y, width: 12, height: area.height };
	const intersects =
		p.x < gutter.x + gutter.width &&
		p.x + p.width > gutter.x &&
		p.y < gutter.y + gutter.height &&
		p.y + p.height > gutter.y;
	expect(intersects).toBe(false);
});

test('the caret stays in view at the end of a long line', async ({ page }) => {
	await editor(page);
	const title = page.locator('#editor-title');
	await title.fill('A very long title that runs on '.repeat(6));
	await title.press('End');
	const view = await title.evaluate((el: HTMLInputElement) => ({
		atEnd: el.selectionEnd === el.value.length,
		shown: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
	}));
	expect(view).toEqual({ atEnd: true, shown: true });
});

test('the count’s ring is the color the field sits on', async ({ page }) => {
	await editor(page);
	const title = page.locator('#editor-title');
	await title.fill('a'.repeat(150));
	const [ring, ground] = await pillOf(title).evaluate((pill) => [
		getComputedStyle(pill).boxShadow,
		getComputedStyle(pill.closest('#editor-section-basics')!).backgroundColor
	]);
	expect(ring).toContain(ground);
});

test('a bottom sheet hands its own ground to the count', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the sheet is the phone’s');
	await login(page);
	await page.getByRole('button', { name: 'New', exact: true }).click();
	const sheet = page.getByRole('dialog');
	await expect(sheet).toBeVisible();
	const [ring, ground] = await sheet.evaluate((el) => [
		getComputedStyle(el).getPropertyValue('--limit-ring').trim(),
		getComputedStyle(el).backgroundColor
	]);
	expect(ring).not.toBe('');
	const probe = await page.evaluate((color) => {
		const el = document.createElement('div');
		el.style.color = color;
		document.body.append(el);
		const rgb = getComputedStyle(el).color;
		el.remove();
		return rgb;
	}, ring);
	expect(probe).toBe(ground);
});

test.describe('lists and plans', () => {
	/** A person of the test's own with a fresh list, its page open: the projects run at once. */
	async function ownList(page: Page) {
		const username = `lim${uniqueToken()}`.slice(0, 20);
		// The list import's submit follows the instance's AI model, which
		// ai-settings.test.ts sets while this file runs: pinned to none.
		await stubAi(page, { text: null, image: null });
		await login(page);
		await createUser(page, { username, role: 'user' });
		await page.context().clearCookies();
		await login(page, username);
		const made = await page.request.post('/api/v1/shopping-lists', { data: { name: 'Market' } });
		expect(made.ok()).toBe(true);
		const { id } = (await made.json()) as { id: string };
		await page.goto(`/lists/${id}`);
		await expect(page.getByRole('heading', { level: 1, name: 'Market' })).toBeVisible();
		return id;
	}

	async function ownPlan(page: Page) {
		await ownList(page);
		const id = await personalPlanId(page);
		await page.goto(`/plans/${id}`);
		return id;
	}

	const menu = (page: Page) => page.getByRole('main').getByRole('button', { name: 'More actions' });

	test('a list name over the limit keeps the rename open and sends nothing', async ({ page }) => {
		await ownList(page);
		const sent: string[] = [];
		page.on('request', (r) => r.method() === 'PATCH' && sent.push(r.url()));
		await menu(page).click();
		await page.getByRole('menuitem', { name: 'Rename' }).click();
		const dialog = page.getByRole('dialog', { name: 'Rename' });
		const name = dialog.getByLabel('Name');
		await name.fill('a'.repeat(95));
		await expect(pillOf(name)).toHaveText('−15');
		await expect(dialog.locator('#rename-list-name-error')).toContainText('15 characters too long');
		await name.press('Enter');
		await expect(dialog).toBeVisible();
		await name.press('Escape');
		await expect(dialog).toBeHidden();
		expect(sent).toEqual([]);
	});

	test('a refused rename lands on the name, not in a toast', async ({ page }) => {
		await ownList(page);
		await page.route('**/api/v1/shopping-lists/*', (route) =>
			route.request().method() === 'PATCH'
				? route.fulfill({
						status: 422,
						contentType: 'application/problem+json',
						body: JSON.stringify({
							status: 422,
							title: 'Unprocessable Entity',
							errors: [{ location: 'body.name', code: 'blank' }] satisfies Refusal[]
						})
					})
				: route.fallback()
		);
		await menu(page).click();
		await page.getByRole('menuitem', { name: 'Rename' }).click();
		const dialog = page.getByRole('dialog', { name: 'Rename' });
		await dialog.getByLabel('Name').fill('Weekly');
		await dialog.getByRole('button', { name: 'Save' }).click();
		await expect(dialog.locator('#rename-list-name-error')).toBeVisible();
		await expect(dialog.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true');
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
	});

	test('an item too long is not added', async ({ page }) => {
		await ownList(page);
		const posts: string[] = [];
		page.on('request', (r) => r.method() === 'POST' && posts.push(r.url()));
		const text = page.getByLabel('What do you need?');
		await text.fill('a'.repeat(210));
		await expect(pillOf(text)).toHaveText('−10');
		await expect(page.locator('#list-add-name-error')).toContainText('10 characters too long');
		const add = page.getByRole('button', { name: 'Add', exact: true });
		await add.click();
		await expect(text).toHaveValue('a'.repeat(210));
		// A short item after it lands: only its request was ever sent.
		await text.fill('Eggs');
		await add.click();
		await expect(page.getByRole('button', { name: 'Check off Eggs' })).toBeVisible();
		expect(posts.filter((u) => u.endsWith('/items'))).toHaveLength(1);
	});

	test('the item bubble keeps pointing at its field across a resize', async ({ page }) => {
		await ownList(page);
		const text = page.getByLabel('What do you need?');
		await text.fill('a'.repeat(210));
		const bubble = page.locator('#list-add-name-error');
		const pointsAtField = async () => {
			const arrow = parseFloat(
				await bubble.evaluate((el) => getComputedStyle(el).getPropertyValue('--arrow'))
			);
			const [b, f] = [await rect(bubble), await rect(text)];
			return Math.abs(b.x + arrow - (f.x + 22)) < 2;
		};
		// The row's bubble spans the whole row, the + button included.
		const spansRow = async () => {
			const b = await rect(bubble);
			const form = bubble.locator('xpath=ancestor::form[1]');
			const first = await rect(form.getByLabel('Amount', { exact: true }));
			const add = await rect(form.getByRole('button', { name: 'Add', exact: true }));
			return Math.abs(b.x - first.x) <= 1 && Math.abs(b.x + b.width - (add.x + add.width)) <= 1;
		};
		await expect.poll(pointsAtField).toBe(true);
		await expect.poll(spansRow).toBe(true);
		const { width, height } = page.viewportSize()!;
		await page.setViewportSize(width < 768 ? { width: 1280, height } : { width: 412, height });
		await expect.poll(pointsAtField).toBe(true);
		await expect.poll(spansRow).toBe(true);
	});

	test('a note over 120 is shown whole and not planned', async ({ page }) => {
		await ownPlan(page);
		const sheet = page.getByRole('dialog', { name: 'Plan a meal' });
		await page
			.getByRole('button', { name: 'Plan a meal', exact: true })
			.filter({ visible: true })
			.click();
		await expect(sheet).toBeVisible();
		const field = sheet.getByRole('combobox', { name: 'Recipe or note' });
		const long = 'n'.repeat(130);
		await field.fill(long);
		await expect(pillOf(field)).toHaveText('−10');
		await expect(sheet.locator('#plan-add-field-error')).toContainText('10 characters too long');
		await expect(sheet.locator('#plan-add-note')).toContainText(long);
		await expect(sheet.locator('#plan-add-note')).toHaveAttribute('aria-disabled', 'true');
		await expect(sheet.getByText('Add it as a note instead')).toHaveCount(0);
		const requests: string[] = [];
		page.on('request', (r) => r.method() === 'POST' && requests.push(r.url()));
		await field.press('Enter');
		await expect(sheet).toBeVisible();
		// Shortened, the same Enter plans it: only that request was ever sent.
		await field.fill('n'.repeat(120));
		await expect(sheet.locator('#plan-add-note')).toHaveAttribute('aria-disabled', 'false');
		await field.press('Enter');
		await expect(sheet).toBeHidden();
		expect(requests.filter((u) => u.includes('/entries'))).toHaveLength(1);
	});

	test('a search past 100 sends only the first 100', async ({ page }) => {
		await ownPlan(page);
		await page
			.getByRole('button', { name: 'Plan a meal', exact: true })
			.filter({ visible: true })
			.click();
		const field = page.getByRole('combobox', { name: 'Recipe or note' });
		const sent = page.waitForRequest(
			(r) =>
				r.url().includes('/api/v1/recipes?') &&
				(new URL(r.url()).searchParams.get('q') ?? '').length > 50
		);
		await field.fill('q'.repeat(110));
		expect(new URL((await sent).url()).searchParams.get('q')).toBe('q'.repeat(100));
	});

	test('a staple name over the limit is refused on the field', async ({ page }) => {
		await ownPlan(page);
		await menu(page).click();
		await page.getByRole('menuitem', { name: 'We always have it' }).click();
		const dialog = page.getByRole('dialog', { name: 'We always have it' });
		await dialog.getByRole('button', { name: 'Add ingredient' }).click();
		const field = dialog.getByRole('combobox', { name: 'Search ingredients' });
		await field.fill('s'.repeat(205));
		await expect(pillOf(field)).toHaveText('−5');
		await expect(dialog.locator('#staple-search-error')).toContainText('5 characters too long');
		await field.press('Enter');
		await expect(field).toHaveValue('s'.repeat(205));
	});

	test('a staple search past 100 asks with only the first 100', async ({ page }) => {
		await ownPlan(page);
		await menu(page).click();
		await page.getByRole('menuitem', { name: 'We always have it' }).click();
		const dialog = page.getByRole('dialog', { name: 'We always have it' });
		await dialog.getByRole('button', { name: 'Add ingredient' }).click();
		const sent = page.waitForRequest(
			(r) =>
				r.url().includes('/api/v1/ingredients?') &&
				(new URL(r.url()).searchParams.get('q') ?? '').length > 50
		);
		await dialog.getByRole('combobox', { name: 'Search ingredients' }).fill('ä'.repeat(150));
		expect([...(new URL((await sent).url()).searchParams.get('q') ?? '')]).toHaveLength(100);
	});

	test('a pasted list too long says to split it', async ({ page }) => {
		await ownList(page);
		await menu(page).click();
		await page.getByRole('menuitem', { name: 'Add from text' }).click();
		const dialog = page.getByRole('dialog');
		const field = dialog.getByRole('textbox', { name: 'Shopping list as text' });
		await field.fill(Array.from({ length: 201 }, (_, i) => `Item ${i + 1}`).join('\n'));
		await dialog.getByRole('button', { name: 'Add', exact: true }).click();
		const bubble = dialog.locator('#list-import-field-error');
		await expect(bubble).toContainText('No more than 200 items');
		await expect(bubble).toContainText('Split the list');
		await expect(field).toHaveAttribute('aria-invalid', 'true');
	});
});

test.describe('recipe editor', () => {
	// In German, the copy the owner approved: a throwaway account of its
	// own speaks it, as `admin` keeps its stored English.
	test.beforeEach(async ({ page }) => {
		const username = `limits${uniqueToken()}`;
		await login(page);
		await createUser(page, { username, role: 'user', locale: 'de' });
		await page.context().clearCookies();
		await login(page, username);
	});

	const plain = (title: string) => ({
		...loadFixture(0),
		title: `${title} ${uniqueToken()}`,
		steps: [{ text: 'Alles verrühren.', references: [], times: [] }]
	});

	const save = (page: Page) =>
		page.getByRole('button', { name: 'Speichern', exact: true }).first().click();

	test('a description over its limit blocks the save and the bar leads back to it', async ({
		page
	}) => {
		await page.goto('/recipes/new');
		await page.getByRole('textbox', { name: 'Titel', exact: true }).fill('Ofengemüse');
		await page.getByRole('textbox', { name: 'Zutat', exact: true }).fill('Kürbis');
		const description = page.locator('#editor-description');
		await description.focus();
		await page.keyboard.insertText('x'.repeat(2312));

		await expect(pillOf(description)).toHaveText('−312');
		const bubble = page.locator('#editor-description-error');
		await expect(bubble).toContainText('312 Zeichen zu lang');
		await expect(bubble).toContainText('oder schreib den Rest in einen Schritt');

		await save(page);
		const bar = page.locator('[data-problem-bar]');
		await expect(bar).toContainText('1 Stelle offen');
		await expect(page).toHaveURL(/\/recipes\/new$/);
		await page.getByRole('textbox', { name: 'Titel', exact: true }).focus();
		await bar.getByRole('button', { name: 'Zur Stelle' }).click();
		await expect(description).toBeFocused();

		await description.fill('Kurz.');
		await expect(bar).toHaveCount(0);
	});

	test('a source link only the server refuses says what a web address looks like', async ({
		page
	}) => {
		// No intercept: the browser parses a stray % that the server's parser refuses.
		const recipe = await createRecipe(page, plain('Quelle'));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const link = page.locator('#editor-sourceUrl');
		await link.fill('https://example.com/50%');
		await link.blur();
		await expect(page.locator('#editor-sourceUrl-error')).toHaveCount(0);
		await save(page);
		const bubble = page.locator('#editor-sourceUrl-error');
		await expect(bubble).toContainText('Das ist keine Webadresse');
		await expect(bubble).toContainText(
			'ohne Leerzeichen oder übrig gebliebene Sonderzeichen wie %'
		);
		await expect(link).toHaveAttribute('aria-invalid', 'true');
		await expect(page).toHaveURL(/\/edit$/);
	});

	test('a refused unit lands under the unit of its own row', async ({ page }) => {
		const recipe = await createRecipe(page, {
			...plain('Einheit'),
			ingredientGroups: [
				{ name: 'Teig', ingredients: [{ quantity: 200, unit: 'g', name: 'Mehl', note: null }] },
				{ name: 'Guss', ingredients: [{ quantity: 1, unit: 'Becher', name: 'Sahne', note: null }] }
			]
		});
		await page.route(`**/api/v1/recipes/${recipe.id}`, (route) =>
			route.request().method() === 'PUT'
				? route.fulfill({
						status: 422,
						contentType: 'application/problem+json',
						json: {
							title: 'Unprocessable Entity',
							status: 422,
							detail: 'validation failed',
							errors: [
								{
									location: 'body.ingredientGroups[1].ingredients[0].unit',
									code: 'too_long',
									limit: 30
								}
							] satisfies Refusal[]
						}
					})
				: route.fallback()
		);
		await page.goto(`/recipes/${recipe.slug}/edit`);
		await save(page);

		const unit = page.getByRole('combobox', { name: 'Einheit' }).nth(1);
		await expect(unit).toHaveAttribute('aria-invalid', 'true');
		const id = (await unit.getAttribute('id'))!.replace('ingredient-unit-', '');
		const bubble = page.locator(`#ingredient-unit-error-${id}`);
		await expect(bubble).toBeVisible();
		await expect(unit).toHaveAccessibleDescription(/Einheit/);
		const below = await rect(bubble);
		expect(below.y).toBeGreaterThan((await rect(unit)).y);
		await expect(page.locator('[data-problem-bar]')).toContainText('1 Stelle offen');
		// The field's name leads, a space after its colon.
		await expect(bubble.locator('p').first()).toHaveText('Einheit: Höchstens 30 Zeichen');
		// Revealed, not opened: the suggestions would cover the bubble.
		await expect(unit).toBeFocused();
		await expect(page.locator(`#ingredient-unit-${id}-listbox`)).toHaveCount(0);
		// The arrow points at the unit, not at the start of the row.
		const field = await rect(unit);
		const tip = await bubble.evaluate(
			(el) =>
				el.getBoundingClientRect().left +
				parseFloat(getComputedStyle(el).getPropertyValue('--arrow'))
		);
		expect(tip).toBeGreaterThanOrEqual(field.x - 4);
		expect(tip).toBeLessThanOrEqual(field.x + field.width);
	});

	test('a full list of groups keeps its add button, disabled, and says why', async ({ page }) => {
		const ingredientGroups = Array.from({ length: 20 }, (_, i) => ({
			name: `Gruppe ${i}`,
			ingredients: [{ quantity: 1, unit: 'g', name: 'Salz', note: null }]
		}));
		const recipe = await createRecipe(page, { ...plain('Gruppen'), ingredientGroups });
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const add = page.getByRole('button', { name: 'Gruppe hinzufügen' });
		await expect(add).toBeDisabled();
		const bubble = page.locator('#ingredient-group-add-error');
		await expect(bubble).toHaveAttribute('data-severity', 'info');
		await expect(bubble).toContainText('Höchstens 20 Gruppen');
		await expect(add).toHaveAccessibleDescription(/Höchstens 20 Gruppen/);
	});

	test('servings over the limit offer the nearest number', async ({ page }) => {
		await page.goto('/recipes/new');
		const servings = page.getByRole('textbox', { name: 'Portionen', exact: true });
		await servings.fill('120');
		await expect(page.locator('#editor-servings-error')).toHaveCount(0);
		await servings.blur();
		const bubble = page.locator('#editor-servings-error');
		await expect(bubble).toContainText('Mehr Gäste? Schreib es in die Beschreibung.');
		await bubble.getByRole('button', { name: '99 eintragen' }).click();
		await expect(servings).toHaveValue('99');
		await expect(bubble).toHaveCount(0);
	});

	test('a full tag list keeps its field, disabled, and says why', async ({ page }) => {
		const tags = Array.from({ length: 20 }, (_, i) => `tag${i}`);
		const recipe = await createRecipe(page, { ...plain('Schlagworte'), tags });
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const field = page.locator('#editor-tags');
		// Full, the field takes no room beside the chips but stays in the page.
		await expect(field).toBeAttached();
		await expect(field).toBeDisabled();
		const bubble = page.locator('#editor-tags-error');
		await expect(bubble).toHaveAttribute('data-severity', 'info');
		await expect(bubble).toContainText('Höchstens 20 Tags');

		// Backspace still takes the last one off, and the field opens again.
		await field.focus();
		await page.keyboard.press('Backspace');
		await expect(field).toBeEnabled();
		await expect(bubble).toHaveCount(0);
	});

	test('a step over its limit grows, counts on its bottom edge and says why', async ({ page }) => {
		await page.goto('/recipes/new');
		const step = page.getByRole('textbox', { name: 'Schritt 1', exact: true });
		await step.focus();
		await page.keyboard.insertText('Rühren. '.repeat(256) + 'xx');

		const id = (await step.getAttribute('id'))!;
		const pill = pillOf(step);
		await expect(pill).toHaveText('−50');
		const bubble = page.locator(`#${id.replace('step-', 'step-error-')}`);
		await expect(bubble).toContainText('50 Zeichen zu lang');
		await expect(step).toHaveAttribute('aria-invalid', 'true');
		await expect(step).toHaveAccessibleDescription(/50\sZeichen zu lang/);
		// The excess is marked in the text, as in every multi-line field.
		await expect(step.locator('.limit-excess')).toHaveText('Rühren. '.repeat(6) + 'xx');

		// It grows with its text rather than scrolling inside.
		const fits = await step.evaluate((el) => el.scrollHeight <= el.clientHeight + 1);
		expect(fits).toBe(true);

		// The count clears the step's own controls.
		const p = await rect(pill);
		const item = step.locator('xpath=ancestor::li[1]');
		for (const control of await item.getByRole('button').all()) {
			if (!(await control.isVisible())) continue;
			const c = await rect(control);
			const overlaps =
				p.x < c.x + c.width && p.x + p.width > c.x && p.y < c.y + c.height && p.y + p.height > c.y;
			expect(overlaps, (await control.getAttribute('aria-label')) ?? undefined).toBe(false);
		}
	});

	test('a link to a deleted ingredient offers to remove it', async ({ page }) => {
		const recipe = await createRecipe(page, {
			...plain('Gelöscht'),
			ingredientGroups: [
				{
					name: 'Grütze',
					ingredients: [
						{ quantity: 400, unit: 'ml', name: 'Saft', note: null },
						{ quantity: 100, unit: 'g', name: 'Zucker', note: null }
					]
				}
			],
			steps: [
				{
					text: 'Saft aufkochen.',
					references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
					times: []
				}
			]
		});
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const marked = page.locator('[data-ref-word="Saft"]');
		await expect(marked).toHaveClass('ref-confirmed');
		await page.getByRole('button', { name: 'Zutat entfernen' }).first().click();
		await expect(marked).toHaveClass('ref-broken');
		// Before a save shows the step's own bubble, the links line says it.
		await expect(page.locator('[id^="step-broken-"]')).toContainText('Saft: Zutat fehlt');

		await save(page);
		const bubble = page.locator('[id^="step-error-"]');
		await expect(bubble).toContainText('Diese Verknüpfung zeigt auf eine gelöschte Zutat');
		await expect(bubble).toContainText('Entferne die Verknüpfung oder verknüpfe das Wort neu.');
		// Said once: the links line lists the link but does not repeat the warning.
		await expect(page.locator('[id^="step-broken-"]')).toHaveCount(0);
		await expect(page.getByText('Zutat fehlt')).toHaveCount(0);
		await bubble.getByRole('button', { name: 'Verknüpfung entfernen' }).click();
		await expect(bubble).toHaveCount(0);
		await expect(page.getByRole('textbox', { name: 'Schritt 1', exact: true })).toBeFocused();
		await expect(page.locator('.ref-broken')).toHaveCount(0);
	});

	test('a full list of steps keeps its add button, disabled, and says why', async ({ page }) => {
		const steps = Array.from({ length: 50 }, (_, i) => ({
			text: `Schritt Nummer ${i + 1}.`,
			references: [],
			times: []
		}));
		const recipe = await createRecipe(page, { ...plain('Schritte'), steps });
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const add = page.getByRole('button', { name: 'Schritt hinzufügen' });
		await expect(add).toBeDisabled();
		const bubble = page.locator('#step-add-error');
		await expect(bubble).toHaveAttribute('data-severity', 'info');
		await expect(bubble).toContainText('Höchstens 50 Schritte');
		await expect(add).toHaveAccessibleDescription(/Höchstens 50 Schritte/);
	});

	const twoRows = (title: string) => ({
		...plain(title),
		ingredientGroups: [
			{
				name: null,
				ingredients: [
					{ quantity: 200, unit: 'g', name: 'Mehl', note: null },
					{ quantity: 1, unit: 'Prise', name: 'Salz', note: null }
				]
			}
		]
	});

	/** How far a line or count is to be seen: 0 hidden, 1 shown. */
	const opacity = (l: Locator) => l.evaluate((el) => Number(getComputedStyle(el).opacity));

	test('an ingredient row shows its line only while focused, its count only over', async ({
		page
	}) => {
		const recipe = await createRecipe(page, twoRows('Leise'));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const name = page.getByRole('textbox', { name: 'Zutat', exact: true }).first();
		const line = boxOf(name).locator('[data-limit-line]');
		const pill = pillOf(name);

		// 100 of 120: a counted field anywhere else shows line and count.
		await name.fill('Mehl '.repeat(20));
		await page.getByRole('textbox', { name: 'Titel', exact: true }).focus();
		await expect.poll(() => opacity(line)).toBe(0);
		await expect.poll(() => opacity(pill)).toBe(0);
		// The title, no row field, keeps its line unfocused.
		await expect
			.poll(() =>
				opacity(
					boxOf(page.getByRole('textbox', { name: 'Titel', exact: true })).locator(
						'[data-limit-line]'
					)
				)
			)
			.toBeGreaterThan(0);

		const nextRow = page.getByRole('textbox', { name: 'Zutat', exact: true }).nth(1);
		const below = async () => (await rect(nextRow)).y - (await rect(name)).y;
		const restingAt = await below();
		await name.focus();
		await expect.poll(() => opacity(line)).toBeGreaterThan(0);
		// Nothing below moves when the line comes.
		expect(await below()).toBe(restingAt);
		await expect.poll(() => opacity(pill)).toBe(0);

		await name.fill('Mehl '.repeat(26));
		await page.getByRole('textbox', { name: 'Titel', exact: true }).focus();
		await expect(pill).toHaveText('−9');
		await expect.poll(() => opacity(pill)).toBe(1);
		await expect.poll(() => opacity(line)).toBe(1);
	});

	/**
	 * The gaps around a bubble: from the bottom of what stands above it to
	 * its top, and from its bottom to the top of `next`.
	 */
	async function gaps(bubble: Locator, above: Locator, next: Locator) {
		const b = await rect(bubble);
		const a = await rect(above);
		const n = await rect(next);
		return { above: b.y - (a.y + a.height), below: n.y - (b.y + b.height) };
	}

	/** Room above and below a bubble alike, once it has come in. */
	const evenly = (bubble: Locator, above: Locator, next: Locator) =>
		expect(async () => {
			const g = await gaps(bubble, above, next);
			expect(Math.abs(g.above - g.below), JSON.stringify(g)).toBeLessThanOrEqual(2);
		}).toPass();

	test('a bubble keeps as much room below as above', async ({ page, isMobile }) => {
		const recipe = await createRecipe(page, twoRows('Abstand'));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const names = page.getByRole('textbox', { name: 'Zutat', exact: true });
		const amount = page.getByRole('textbox', { name: 'Menge', exact: true }).first();
		const fieldOf = (l: Locator) => l.locator('xpath=ancestor::fieldset[1]');
		// On two lines a row ends in the next one's hairline, on one line in its fields.
		const nextRow = isMobile
			? names.nth(1).locator('xpath=ancestor::div[contains(@class,"border-t")][1]')
			: fieldOf(names.nth(1));
		await names.first().fill('Mehl '.repeat(26));
		await amount.fill('-2');
		await page.getByRole('textbox', { name: 'Titel', exact: true }).focus();
		const id = (await names.first().getAttribute('id'))!.replace('ingredient-name-', '');
		const nameBubble = page.locator(`#ingredient-name-error-${id}`);
		const amountBubble = page.locator(`#ingredient-quantity-error-${id}`);
		await expect(amountBubble).toBeVisible();

		// On two lines the name's bubble stands between the name and the amount's line.
		await evenly(nameBubble, fieldOf(names.first()), isMobile ? fieldOf(amount) : amountBubble);
		// The amount's bubble stands under the row.
		await evenly(amountBubble, isMobile ? fieldOf(amount) : nameBubble, nextRow);

		// A focused step shows its links line under the bubble.
		const step = page.getByRole('textbox', { name: 'Schritt 1', exact: true });
		await step.focus();
		await page.keyboard.insertText('Rühren. '.repeat(256));
		const stepId = (await step.getAttribute('id'))!.replace('step-', '');
		const links = step.locator('xpath=ancestor::li[1]').locator('[data-links-line] button').first();
		await expect(links).toBeVisible();
		await evenly(page.locator(`#step-error-${stepId}`), boxOf(step), links);
	});

	/**
	 * From a bubble's bottom to the top of the nearest thing drawn below it
	 * that it overlaps sideways: a field, a button, a list, the links line.
	 */
	const roomBelow = (bubble: Locator) =>
		bubble.evaluate((el) => {
			const b = el.getBoundingClientRect();
			let top = Infinity;
			for (const o of document.querySelectorAll(
				'[contenteditable="true"], input, button, [role="button"], ul, [data-field-bubble]'
			)) {
				const r = o.getBoundingClientRect();
				if (el.contains(o) || r.height === 0 || getComputedStyle(o).visibility === 'hidden')
					continue;
				if (r.top >= b.bottom - 0.5 && r.left < b.right && r.right > b.left)
					top = Math.min(top, r.top);
			}
			return top - b.bottom;
		});
	const roomAbove = async (bubble: Locator, above: Locator) =>
		(await rect(bubble)).y - ((await rect(above)).y + (await rect(above)).height);
	const evenStep = (bubble: Locator, above: Locator) =>
		expect(async () => {
			const g = { above: await roomAbove(bubble, above), below: await roomBelow(bubble) };
			expect(Math.abs(g.above - g.below), JSON.stringify(g)).toBeLessThanOrEqual(2);
		}).toPass();

	test('a step’s bubble keeps as much room below as above in every state', async ({ page }) => {
		const recipe = await createRecipe(page, {
			...plain('Stufen'),
			ingredientGroups: [
				{
					name: 'Grütze',
					ingredients: [
						{ quantity: 400, unit: 'ml', name: 'Saft', note: null },
						{ quantity: 100, unit: 'g', name: 'Zucker', note: null }
					]
				}
			],
			steps: [
				{ text: 'Zucker einrühren.', references: [], times: [] },
				{
					text: 'Saft aufkochen.',
					references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
					times: []
				},
				{ text: 'Abkühlen lassen.', references: [], times: [] }
			]
		});
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const title = page.getByRole('textbox', { name: 'Titel', exact: true });

		// Over its limit, left, without links: the next step follows the bubble.
		const first = page.getByRole('textbox', { name: 'Schritt 1', exact: true });
		await first.focus();
		await page.keyboard.insertText('Rühren. '.repeat(256));
		await title.focus();
		const firstBubble = page.locator(
			`#${(await first.getAttribute('id'))!.replace('step-', 'step-error-')}`
		);
		await evenStep(firstBubble, boxOf(first));

		// A link to a deleted ingredient: the links line's own bubble under its list.
		await page.getByRole('button', { name: 'Zutat entfernen' }).first().click();
		const broken = page.locator('[id^="step-broken-"]');
		await expect(broken).toBeVisible();
		await evenStep(broken, broken.locator('xpath=../preceding-sibling::ul[1]'));

		// Saved, the step's own bubble stands over the list of broken links.
		await save(page);
		const second = page.getByRole('textbox', { name: 'Schritt 2', exact: true });
		const secondBubble = page.locator(
			`#${(await second.getAttribute('id'))!.replace('step-', 'step-error-')}`
		);
		await expect(secondBubble).toContainText('gelöschte Zutat');
		await title.focus();
		await evenStep(secondBubble, boxOf(second));
	});

	test('a group name’s bubble stands in its card under the tab', async ({ page }) => {
		await page.goto('/recipes/new');
		const name = page.locator('input[id^="ingredient-group-name-"]').first();
		await name.fill('Für den Mürbeteig '.repeat(4));
		const id = (await name.getAttribute('id'))!.replace('ingredient-group-name-', '');
		const bubble = await rect(page.locator(`#ingredient-group-error-${id}`));
		const tab = await rect(boxOf(name));
		const row = await rect(page.getByRole('textbox', { name: 'Zutat', exact: true }).first());
		// Clear of the card's border, as far in as the rows' content goes…
		expect(bubble.x).toBeGreaterThan(tab.x + 4);
		expect(bubble.x).toBeLessThanOrEqual(row.x);
		// …and never past the tab.
		expect(bubble.x + bubble.width).toBeLessThanOrEqual(tab.x + tab.width + 0.5);
	});

	test('a short group name’s refusal keeps a readable bubble', async ({ page, isMobile }) => {
		test.skip(isMobile, 'both widths from one project');
		const recipe = await createRecipe(page, {
			...twoRows('Kurz'),
			ingredientGroups: [
				{ name: 'Teig', ingredients: [{ quantity: 200, unit: 'g', name: 'Mehl', note: null }] }
			]
		});
		await page.route(`**/api/v1/recipes/${recipe.id}`, (route) =>
			route.request().method() === 'PUT'
				? route.fulfill({
						status: 422,
						contentType: 'application/problem+json',
						json: {
							title: 'Unprocessable Entity',
							status: 422,
							detail: 'validation failed',
							errors: [
								{
									location: 'body.ingredientGroups[0].name',
									code: 'too_long',
									limit: 60
								}
							] satisfies Refusal[]
						}
					})
				: route.fallback()
		);
		for (const width of [320, 1280]) {
			await page.setViewportSize({ width, height: 900 });
			await page.goto(`/recipes/${recipe.slug}/edit`);
			await save(page);
			const bubble = page.locator('[id^="ingredient-group-error-"]');
			await expect(bubble).toBeVisible();
			// Every word on one line: a word split across lines has two boxes.
			const split = await bubble.evaluate((el) => {
				const broken: string[] = [];
				const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				for (let n = walk.nextNode(); n; n = walk.nextNode()) {
					for (const m of n.textContent!.matchAll(/\S+/g)) {
						const range = document.createRange();
						range.setStart(n, m.index!);
						range.setEnd(n, m.index! + m[0].length);
						const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
						if (lines.size > 1) broken.push(m[0]);
					}
				}
				return broken;
			});
			expect(split, `${width}px`).toEqual([]);
			const box = await rect(bubble);
			expect(box.width, `${width}px`).toBeGreaterThanOrEqual(Math.min(256, width - 80));
		}
	});

	test('a row bubble spans the row’s fields, not the remove column', async ({ page, isMobile }) => {
		// One line at 1280, two lines on the phone.
		if (!isMobile) await page.setViewportSize({ width: 1280, height: 900 });
		const recipe = await createRecipe(page, twoRows('Breite'));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const name = page.getByRole('textbox', { name: 'Zutat', exact: true }).first();
		await name.fill('Mehl '.repeat(26));
		const amount = page.getByRole('textbox', { name: 'Menge', exact: true }).first();
		await amount.fill('-2');
		await page.getByRole('textbox', { name: 'Titel', exact: true }).focus();
		const id = (await name.getAttribute('id'))!.replace('ingredient-name-', '');
		const field = await rect(boxOf(name));
		// The fields end with the note on one line; on two lines with the row,
		// where the note field on line 3 and the × column end.
		const end = await rect(
			isMobile
				? page.locator(`#ingredient-remove-${id}`)
				: boxOf(page.locator(`#ingredient-note-${id}`))
		);
		for (const which of ['name', 'quantity']) {
			const bubble = await rect(page.locator(`#ingredient-${which}-error-${id}`));
			expect(Math.abs(bubble.x - field.x), which).toBeLessThanOrEqual(1);
			expect(Math.abs(bubble.x + bubble.width - (end.x + end.width)), which).toBeLessThanOrEqual(1);
		}
	});

	test('the jump bar shows a step taller than the window with its bubble', async ({
		page,
		isMobile
	}) => {
		test.skip(!isMobile, 'a step outgrows the window on a phone');
		const recipe = await createRecipe(page, twoRows('Sprung'));
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const step = page.getByRole('textbox', { name: 'Schritt 1', exact: true });
		await step.focus();
		await page.keyboard.insertText('Gut rühren, dann ruhen lassen. '.repeat(70));
		// The caret at the top: focusing the step, ProseMirror would scroll it
		// into view and cut the reveal short.
		await page.keyboard.press('ControlOrMeta+Home');
		await page.getByRole('textbox', { name: 'Titel', exact: true }).fill('');
		await save(page);
		// The save went to the title first; the bar goes on to the step.
		await expect(page.getByRole('textbox', { name: 'Titel', exact: true })).toBeFocused();
		// Every scroll of the window from here: the reveal's one, and nothing
		// that cut it short or had to correct it.
		await page.evaluate(() => {
			const calls: unknown[] = [];
			(window as unknown as { scrolls: unknown[] }).scrolls = calls;
			const by = window.scrollBy.bind(window);
			const to = window.scrollTo.bind(window);
			window.scrollBy = ((...a: [ScrollToOptions]) => (
				calls.push(a),
				by(...a)
			)) as typeof window.scrollBy;
			window.scrollTo = ((...a: [ScrollToOptions]) => (
				calls.push(a),
				to(...a)
			)) as typeof window.scrollTo;
		});
		await page.locator('[data-problem-bar]').getByRole('button').click();
		await expect(step).toBeFocused();
		const viewport = page.viewportSize()!;
		expect((await rect(step)).height).toBeGreaterThan(viewport.height);
		const bubble = page.locator(
			`#${(await step.getAttribute('id'))!.replace('step-', 'step-error-')}`
		);
		const bar = page.locator('[data-problem-bar]');
		const top = await rect(page.locator('[data-editor-bar]'));
		await expect(async () => {
			const b = await rect(bubble);
			expect(b.y).toBeGreaterThanOrEqual(top.y + top.height);
			expect(b.y + b.height).toBeLessThanOrEqual((await rect(bar)).y);
		}).toPass();
		// Once it has rested, so a correction would have come by now.
		await page.waitForTimeout(600);
		expect(
			await page.evaluate(() => (window as unknown as { scrolls: unknown[] }).scrolls)
		).toHaveLength(1);
	});
});

test.describe('diary, settings and sign-in', () => {
	const fieldBox = (field: Locator) => field.locator('xpath=ancestor::*[@data-limit-box][1]');

	test('a diary entry over its limit shows the count and the bubble and cannot be sent', async ({
		page
	}) => {
		await login(page);
		const recipe = await createRecipe(page, { ...loadFixture(1), title: `Diary ${uniqueToken()}` });
		await page.goto(`/recipes/${recipe.slug}`);
		await page.getByRole('tab', { name: /^Comments/ }).click();
		const field = page.getByPlaceholder('What did you notice?');
		await field.fill('a'.repeat(2012));

		const pill = fieldBox(field).locator('[data-limit-pill]');
		await expect(pill).toHaveAttribute('data-state', 'over');
		await expect(pill).toHaveText('−12');
		await expect(field).toHaveAttribute('aria-invalid', 'true');
		await expect(field).toHaveAccessibleDescription(/12\scharacters too long/);
		await expect(page.locator('[data-field-bubble]')).toContainText('12 characters too long');
		await expect(page.locator('[data-field-bubble]')).toContainText('Shorten the marked part');
		await expect(fieldBox(field).locator('mark.limit-excess')).toHaveText('a'.repeat(12));
		await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();

		// The count stops short of Send, round on a phone or with its word.
		const p = await rect(pill);
		const send = await rect(page.getByRole('button', { name: 'Send' }));
		expect(p.x + p.width).toBeLessThanOrEqual(send.x);
	});

	test('a taken username lands on the username field', async ({ page }) => {
		await login(page);
		await page.goto('/settings/users');
		const dialog = await openDialog(page, page.getByRole('button', { name: 'Add account' }));
		const username = dialog.getByLabel('Username');
		await username.fill('admin');
		await dialog.getByRole('button', { name: 'Add', exact: true }).click();
		const bubble = dialog.locator('#new-user-name-error');
		await expect(bubble).toContainText('That username is taken');
		await expect(bubble).toContainText('Choose another, for example with a last name.');
		await expect(username).toHaveAttribute('aria-invalid', 'true');
		await username.fill('admin2');
		await expect(bubble).toHaveCount(0);
	});

	test('a new password over its limit says by how much', async ({ page }) => {
		const username = `pwlong${uniqueToken()}`;
		await login(page);
		await createUser(page, { username, role: 'user', locale: 'de' });
		await page.context().clearCookies();
		await login(page, username);
		await page.goto('/settings');
		const dialog = await openDialog(
			page,
			page.getByRole('button', { name: 'Passwort ändern' }),
			'Passwort ändern'
		);
		await dialog.getByLabel('Neues Passwort', { exact: true }).fill('x'.repeat(130));
		const bubble = dialog.locator('#new-password-error');
		await expect(bubble).toContainText('2 Zeichen zu lang');
		await expect(bubble).toContainText('Kürze den Text.');
	});

	test('a token name over its limit shows the count and the bubble', async ({ page }) => {
		await login(page);
		await page.goto('/settings/api');
		const dialog = await openDialog(page, page.getByRole('button', { name: 'Create token' }));
		const name = dialog.getByLabel('Name');
		await name.fill('t'.repeat(70));
		await expect(fieldBox(name).locator('[data-limit-pill]')).toHaveText('−6');
		await expect(dialog.locator('#new-token-name-error')).toContainText('6 characters too long');
	});

	test('a refused from address lands under From, not in the test box', async ({ page }) => {
		await page.route('**/api/v1/settings/mail', (route) =>
			route.request().method() === 'GET'
				? route.fulfill({
						json: {
							source: 'settings',
							host: 'mail.example.org',
							port: 587,
							security: 'starttls',
							username: 'rezepte',
							passwordSet: true,
							from: 'rezepte@example.org',
							fromName: '',
							publicUrlMissing: false
						}
					})
				: route.fulfill({
						status: 422,
						contentType: 'application/problem+json',
						json: {
							title: 'Unprocessable Entity',
							status: 422,
							detail: 'validation failed',
							errors: [
								{
									location: 'body.from',
									code: 'not_email'
								}
							] satisfies Refusal[]
						}
					})
		);
		await login(page);
		await page.goto('/settings/mail');
		await page.getByRole('region', { name: 'Email' }).getByRole('button', { name: 'Edit' }).click();
		const dialog = page.getByRole('dialog', { name: 'Set up mail' });
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog.locator('#mail-from-error')).toContainText(
			'Enter just the address, like rezepte@example.org, with no name, quotes or brackets.'
		);
		await expect(dialog.getByLabel('From address')).toHaveAttribute('aria-invalid', 'true');
		await expect(dialog.locator('[data-problem-bar]')).toContainText('1 thing to fix');
	});

	test('the jump bar in a dialog never scrolls the page under it', async ({ page }) => {
		await page.route('**/api/v1/settings/mail', (route) =>
			route.fulfill({
				json: {
					source: 'settings',
					host: 'mail.example.org',
					port: 587,
					security: 'starttls',
					username: 'rezepte',
					passwordSet: true,
					from: 'rezepte@example.org',
					fromName: '',
					publicUrlMissing: false
				}
			})
		);
		await login(page);
		// Tall enough that the dialog's own body does not scroll: the case
		// where the nearest scroller would otherwise be the page.
		const scrolled = async () => {
			// Room to scroll whatever the page's length at this width.
			await page.evaluate(() => {
				document.body.style.paddingBottom = '1500px';
				window.scrollTo(0, 150);
			});
			const y = await page.evaluate(() => window.scrollY);
			expect(y).toBeGreaterThan(0);
			return y;
		};
		const scrollY = () => page.evaluate(() => window.scrollY);
		// The scroll lock may hold the page in place its own way while open;
		// the jumps leave that alone, and closing gives back where it stood.
		const next = async (dialog: Locator, y: number) => {
			await dialog.getByRole('button', { name: 'Save', exact: true }).click();
			const bar = dialog.locator('[data-problem-bar]');
			await expect(bar).toBeVisible();
			await page.waitForTimeout(400);
			const open = await scrollY();
			for (let i = 0; i < 2; i++) {
				await bar.getByRole('button').click();
				await page.waitForTimeout(400);
				expect(await scrollY()).toBe(open);
			}
			await dialog.getByRole('button', { name: 'Cancel' }).click();
			await expect(dialog).toBeHidden();
			await expect.poll(scrollY).toBe(y);
		};

		await page.goto('/settings');
		await expect(page.getByRole('button', { name: 'Change password' }).first()).toBeVisible();
		const y = await scrolled();
		await page.getByRole('button', { name: 'Change password' }).first().dispatchEvent('click');
		const password = page.getByRole('dialog', { name: 'Change password' });
		await expect(password).toBeVisible();
		await next(password, y);

		await page.goto('/settings/mail');
		const edit = page.getByRole('region', { name: 'Email' }).getByRole('button', { name: 'Edit' });
		await expect(edit).toBeVisible();
		const y2 = await scrolled();
		await edit.dispatchEvent('click');
		const mail = page.getByRole('dialog', { name: 'Set up mail' });
		await expect(mail).toBeVisible();
		await mail.getByLabel('Server', { exact: true }).fill('');
		await mail.getByLabel('From address').fill('');
		await next(mail, y2);
	});

	test('a display name over its limit keeps the field open on Enter', async ({ page }) => {
		await login(page);
		await page.goto('/settings');
		await page.getByRole('button', { name: 'Change name' }).click();
		const name = page.getByLabel('Display name');
		await name.fill('n'.repeat(70));
		await expect(fieldBox(name).locator('[data-limit-pill]')).toHaveText('−6');
		let saved = false;
		page.on('request', (r) => {
			if (r.url().endsWith('/api/v1/auth/me') && r.method() === 'PATCH') saved = true;
		});
		await name.press('Enter');
		await expect(name).toBeVisible();
		await expect(name).toHaveAttribute('aria-invalid', 'true');
		expect(saved).toBe(false);
		await name.press('Escape');
		await expect(name).toHaveCount(0);
	});

	test('a long search is capped quietly at the server’s limit', async ({ page }) => {
		await login(page);
		// Every query sent, in code points: none may pass the cap.
		const sent: number[] = [];
		page.on('request', (r) => {
			const q = new URL(r.url()).searchParams.get('q');
			if (r.url().includes('/api/v1/recipes?') && q) sent.push([...q].length);
		});
		await searchField(page).fill('🍋'.repeat(150));
		await expect(searchField(page)).toHaveValue('🍋'.repeat(100));
		await expect.poll(() => sent.at(-1)).toBe(100);
		expect(Math.max(...sent)).toBe(100);
		await expect(fieldBox(searchField(page)).locator('[data-limit-pill]')).toHaveCount(0);
	});
});

// The owner's evidence that every validated field scales: each one near and
// over its limit, with its format, count, server and bar states, at seven
// widths from 320 to 1920, light and dark, in German (English for the
// editor's basics). Run with GALLERY=1 (see docs/memory/content/howtos/add-a-validated-field.mdx);
// it writes $GALLERY_DIR/<area>/<field>-<state>-<viewport>-<theme>.png and an
// index.html, and checks each count and bubble while it is there.
test.describe('gallery', () => {
	test.skip(process.env.GALLERY !== '1', 'photographs every field: GALLERY=1');

	type State = 'near' | 'over' | 'format' | 'count' | 'server' | 'bar' | 'cap';
	/** What a state shows: the field it is about and anything else the picture needs. */
	type Shot = { field: Locator; also?: Locator[] };
	type Ctx = {
		page: Page;
		phone: boolean;
		recipe: (extra?: Partial<RecipeInput>) => Promise<Recipe>;
		list: () => Promise<string>;
		plan: () => Promise<string>;
	};
	type Entry = {
		area: string;
		field: string;
		/** Reaches the field from wherever the page is. */
		open?: (c: Ctx) => Promise<Locator>;
		/** Its length limit: `near` and `over` type to 90% and past it. */
		max?: number;
		/** How text goes in: `fill`, or typed into a rich editor. */
		input?: 'fill' | 'insert';
		/** What the field really holds, repeated to length; recipe prose otherwise. */
		sample?: string;
		lines?: boolean;
		/** A length checked without a count (a password). */
		quiet?: boolean;
		/** One of the editor's basics, shot in English as well. */
		basics?: boolean;
		states?: Partial<Record<Exclude<State, 'near' | 'over'>, (c: Ctx) => Promise<Shot>>>;
	};

	const viewports = [
		{ name: '320', width: 320, height: 640, mobile: true },
		{ name: '360', width: 360, height: 780, mobile: true },
		{ name: '412', width: 412, height: 915, mobile: true },
		{ name: '768', width: 768, height: 1024, mobile: true },
		{ name: '1024', width: 1024, height: 768, mobile: true },
		{ name: '1280', width: 1280, height: 900, mobile: false },
		{ name: '1920', width: 1920, height: 1080, mobile: false }
	] as const;
	const themes = ['light', 'dark'] as const;
	const dir = process.env.GALLERY_DIR ?? 'test-results/gallery';
	const L = limits;

	/** German prose of `n` code points, in lines for a text area. */
	function prose(n: number, lines = false) {
		const sentence = 'Die Zwiebeln fein würfeln und in Butter glasig dünsten. ';
		const line = lines ? sentence.trimEnd() + '\n' : sentence;
		return [...line.repeat(Math.ceil(n / line.length) + 1)].slice(0, n).join('');
	}
	/** `sample` repeated to `n` code points: a long value of the field's own kind. */
	const repeated = (sample: string, n: number) =>
		[...sample.repeat(Math.ceil(n / [...sample].length) + 1)].slice(0, n).join('');
	const link = (n: number) =>
		[...('https://www.beispiel.de/rezepte/' + 'ofengemuese-mit-feta-'.repeat(n))]
			.slice(0, n)
			.join('');

	async function put(entry: Entry, field: Locator, text: string) {
		if (entry.input === 'insert') {
			await field.focus();
			await field.page().keyboard.press('ControlOrMeta+a');
			await field.page().keyboard.insertText(text);
		} else {
			await field.fill(text);
		}
	}

	/**
	 * The room a single-line field's box takes, its margin included: the same
	 * empty and near full, since a counted box keeps its count's room from the
	 * first render and nothing below it moves while someone types. Null for a
	 * field that grows with its text.
	 */
	const room = (field: Locator) =>
		field.evaluate((el) => {
			const box = el.closest<HTMLElement>('[data-limit-box]');
			if (el.tagName !== 'INPUT' || !box) return null;
			return box.getBoundingClientRect().height + parseFloat(getComputedStyle(box).marginBottom);
		});

	const goto = async (c: Ctx, path: string) => {
		await c.page.goto(path);
		await c.page.getByRole('main').waitFor();
	};
	const byId = (c: Ctx, id: string) => c.page.locator(`#${id}`);
	const first = (c: Ctx, css: string) => c.page.locator(css).first();
	const mainMenu = (c: Ctx) =>
		c.page.getByRole('main').getByRole('button', { name: 'Weitere Aktionen' });
	const blurred = async (field: Locator, value: string) => {
		await field.fill(value);
		await field.blur();
		return { field };
	};
	const refuse = (location: string, code: Refusal['code'], limit?: number) => ({
		status: 422,
		contentType: 'application/problem+json',
		json: {
			title: 'Unprocessable Entity',
			status: 422,
			detail: 'validation failed',
			errors: [{ location, code, limit }] satisfies Refusal[]
		}
	});
	const saveEditor = (c: Ctx) =>
		c.page
			.getByRole('button', { name: /^(Speichern|Save)$/ })
			.first()
			.click();

	const newRecipe = async (c: Ctx) => goto(c, '/recipes/new');
	const editRecipe = async (c: Ctx, extra: Partial<RecipeInput>) => {
		const recipe = await c.recipe(extra);
		await goto(c, `/recipes/${recipe.slug}/edit`);
	};
	const noteOf = async (c: Ctx) => {
		const note = first(c, 'input[id^="ingredient-note-"]');
		if (!(await note.isVisible()))
			await first(c, 'button[aria-controls^="ingredient-note-"]').click();
		return note;
	};
	const listPage = async (c: Ctx) => goto(c, `/lists/${await c.list()}`);
	const renameList = async (c: Ctx) => {
		await listPage(c);
		await mainMenu(c).click();
		await c.page.getByRole('menuitem', { name: 'Umbenennen' }).click();
		return byId(c, 'rename-list-name');
	};
	const pasteList = async (c: Ctx) => {
		await listPage(c);
		await mainMenu(c).click();
		await c.page.getByRole('menuitem', { name: 'Aus Text hinzufügen' }).click();
		return c.page.getByRole('dialog').getByRole('textbox', { name: 'Einkaufsliste als Text' });
	};
	const importList = async (c: Ctx) => {
		await goto(c, '/lists');
		if (c.phone) {
			await c.page.getByRole('button', { name: 'Neue Liste', exact: true }).click();
			await c.page
				.getByRole('dialog', { name: 'Neue Liste' })
				.getByRole('button', { name: /^Importieren/ })
				.click();
		} else {
			await c.page
				.getByRole('banner')
				.getByRole('button', { name: 'Liste importieren', exact: true })
				.click();
		}
		const dialog = c.page.getByRole('dialog', { name: 'Liste importieren' });
		await dialog.getByRole('textbox', { name: 'Einkaufsliste als Text' }).fill('Milch\nEier');
		await dialog.getByRole('button', { name: 'Eigenen Namen vergeben' }).click();
		return byId(c, 'list-import-name');
	};
	const toList = async (c: Ctx) => {
		const recipe = await c.recipe();
		await goto(c, `/recipes/${recipe.slug}`);
		await c.page.getByRole('button', { name: 'Auf die Einkaufsliste' }).first().click();
		const dialog = c.page.getByRole('dialog');
		const name = dialog.getByLabel('Name', { exact: true });
		if (!(await name.isVisible()))
			await dialog.getByRole('button', { name: '+ Neue Liste' }).click();
		return name;
	};
	const planPage = async (c: Ctx) => goto(c, `/plans/${await c.plan()}`);
	const renamePlan = async (c: Ctx) => {
		// A shared plan: the personal one keeps its name.
		const made = await c.page.request.post('/api/v1/meal-plans', {
			data: { name: 'Familienwoche' }
		});
		expect(made.ok()).toBe(true);
		await goto(c, `/plans/${((await made.json()) as { id: string }).id}`);
		await mainMenu(c).click();
		await c.page.getByRole('menuitem', { name: 'Umbenennen' }).click();
		return byId(c, 'rename-plan-name');
	};
	const planEntry = async (c: Ctx) => {
		await planPage(c);
		await c.page
			.getByRole('button', { name: 'Eintragen', exact: true })
			.filter({ visible: true })
			.click();
		return byId(c, 'plan-add-field');
	};
	const staple = async (c: Ctx) => {
		await planPage(c);
		await mainMenu(c).click();
		await c.page.getByRole('menuitem', { name: 'Haben wir immer' }).click();
		await c.page
			.getByRole('dialog', { name: 'Haben wir immer' })
			.getByRole('button', { name: 'Zutat hinzufügen' })
			.click();
		return byId(c, 'staple-search');
	};
	const diary = async (c: Ctx) => {
		const recipe = await c.recipe();
		await goto(c, `/recipes/${recipe.slug}`);
		await c.page.getByRole('tab', { name: /^Kommentare/ }).click();
		return c.page.getByPlaceholder('Was ist dir aufgefallen?');
	};
	const importRecipe = async (c: Ctx) => {
		await goto(c, '/');
		if (c.phone) {
			await c.page.getByRole('button', { name: 'Neu', exact: true }).click();
			await c.page
				.getByRole('dialog')
				.getByRole('button', { name: /^Importieren/ })
				.click();
		} else {
			await c.page
				.getByRole('banner')
				.getByRole('button', { name: 'Importieren', exact: true })
				.click();
		}
		return byId(c, 'import-field');
	};
	const settingsDialog = async (c: Ctx, path: string, trigger: string | RegExp, field: string) => {
		await goto(c, path);
		await openDialog(c.page, c.page.getByRole('button', { name: trigger }).first());
		return c.page.getByRole('dialog').getByLabel(field, { exact: true });
	};
	const newUser = (c: Ctx, field: string) =>
		settingsDialog(c, '/settings/users', 'Benutzer anlegen', field);
	const password = (c: Ctx) => settingsDialog(c, '/settings', 'Passwort ändern', 'Neues Passwort');
	/**
	 * Mail and sign-in are the owner's pages alone, and `admin` is the one
	 * owner: it is switched to German for the rest of the run, which the
	 * gallery, run on its own, can afford (the helpers sign `admin` in through
	 * the API and read no text).
	 */
	const asOwner = async (c: Ctx) => {
		await c.page.context().clearCookies();
		await login(c.page);
		const de = await c.page.request.patch('/api/v1/auth/me/profile', { data: { locale: 'de' } });
		expect(de.ok(), await de.text()).toBe(true);
	};
	const mailDialog = async (c: Ctx, field: string, save?: 'refuse') => {
		await asOwner(c);
		await c.page.route('**/api/v1/settings/mail', (route) =>
			route.request().method() === 'GET'
				? route.fulfill({
						json: {
							source: 'settings',
							host: 'mail.beispiel.de',
							port: 587,
							security: 'starttls',
							username: 'rezepte',
							passwordSet: true,
							from: 'rezepte@beispiel.de',
							fromName: '',
							publicUrlMissing: false
						}
					})
				: save
					? route.fulfill(refuse('body.from', 'not_email'))
					: route.fallback()
		);
		await goto(c, '/settings/mail');
		await openDialog(
			c.page,
			c.page.getByRole('button', { name: /^(Bearbeiten|Mail-Versand einrichten)$/ }).first()
		);
		return byId(c, field);
	};
	const signIn = async (c: Ctx, field: string) => {
		await asOwner(c);
		await goto(c, '/settings/sign-in');
		await openDialog(
			c.page,
			c.page.getByRole('button', { name: /^(Anmeldung einrichten|Bearbeiten)$/ }).first()
		);
		return byId(c, field);
	};
	const dialogBar = async (c: Ctx, field: Locator, save: string) => {
		const dialog = c.page.getByRole('dialog');
		await dialog.getByRole('button', { name: save, exact: true }).click();
		const bar = dialog.locator('[data-problem-bar]');
		await expect(bar).toBeVisible();
		// The buttons under the bar belong in the picture, whole.
		const button = dialog.getByRole('button', { name: save, exact: true });
		return { field: bar, also: [field, button] };
	};

	const recipeLimit = L['create-recipe'];
	const entries: Entry[] = [
		// The recipe editor.
		{
			area: 'editor',
			field: 'title',
			basics: true,
			max: recipeLimit.title.maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-title'))
		},
		{
			area: 'editor',
			field: 'description',
			basics: true,
			max: recipeLimit.description.maxLength,
			lines: true,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-description')),
			states: {
				bar: async (c) => {
					await newRecipe(c);
					await byId(c, 'editor-title').fill('Ofengemüse');
					await first(c, 'input[id^="ingredient-name-"]').fill('Kürbis');
					const field = byId(c, 'editor-description');
					await field.fill(prose(recipeLimit.description.maxLength + 312, true));
					await saveEditor(c);
					const bar = c.page.locator('[data-problem-bar]');
					await expect(bar).toBeVisible();
					return { field: bar };
				}
			}
		},
		{
			area: 'editor',
			field: 'source-name',
			basics: true,
			max: recipeLimit.sourceName.maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-sourceName'))
		},
		{
			area: 'editor',
			field: 'source-url',
			basics: true,
			max: recipeLimit.sourceUrl.maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-sourceUrl')),
			states: {
				format: async (c) => (
					await newRecipe(c),
					blurred(byId(c, 'editor-sourceUrl'), 'www.beispiel.de/rezept')
				)
			}
		},
		{
			area: 'editor',
			field: 'servings',
			basics: true,
			states: {
				format: async (c) => (await newRecipe(c), blurred(byId(c, 'editor-servings'), '120'))
			}
		},
		{
			area: 'editor',
			field: 'prep-minutes',
			basics: true,
			states: {
				format: async (c) => (await newRecipe(c), blurred(byId(c, 'editor-prepMinutes'), '2000'))
			}
		},
		{
			area: 'editor',
			field: 'cook-minutes',
			basics: true,
			states: {
				format: async (c) => (await newRecipe(c), blurred(byId(c, 'editor-cookMinutes'), '2000'))
			}
		},
		{
			area: 'editor',
			field: 'tag',
			basics: true,
			max: recipeLimit['tags[]'].maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-tags')),
			states: {
				count: async (c) => {
					await editRecipe(c, { tags: Array.from({ length: 20 }, (_, i) => `schlagwort${i}`) });
					return { field: byId(c, 'editor-tags') };
				}
			}
		},
		{
			area: 'editor',
			field: 'group-name',
			sample: 'Für den Mürbeteig ',
			max: recipeLimit['ingredientGroups[].name'].maxLength,
			open: async (c) => (await newRecipe(c), first(c, 'input[id^="ingredient-group-name-"]')),
			states: {
				count: async (c) => {
					await editRecipe(c, {
						ingredientGroups: Array.from({ length: 20 }, (_, i) => ({
							name: `Gruppe ${i + 1}`,
							ingredients: [{ quantity: 1, unit: 'g', name: 'Salz', note: null }]
						}))
					});
					return { field: byId(c, 'ingredient-group-add') };
				}
			}
		},
		{
			area: 'editor',
			field: 'ingredient-quantity',
			states: {
				format: async (c) => (
					await newRecipe(c),
					blurred(first(c, 'input[id^="ingredient-quantity-"]'), '-2')
				)
			}
		},
		{
			area: 'editor',
			field: 'ingredient-unit',
			sample: 'gehäufte Esslöffel ',
			max: recipeLimit['ingredientGroups[].ingredients[].unit'].maxLength,
			open: async (c) => (await newRecipe(c), first(c, 'input[id^="ingredient-unit-"]')),
			states: {
				server: async (c) => {
					const recipe = await c.recipe({
						ingredientGroups: [
							{
								name: 'Teig',
								ingredients: [{ quantity: 200, unit: 'g', name: 'Mehl', note: null }]
							},
							{
								name: 'Guss',
								ingredients: [{ quantity: 1, unit: 'Becher', name: 'Sahne', note: null }]
							}
						]
					});
					await c.page.route(`**/api/v1/recipes/${recipe.id}`, (route) =>
						route.request().method() === 'PUT'
							? route.fulfill(
									refuse('body.ingredientGroups[1].ingredients[0].unit', 'too_long', 30)
								)
							: route.fallback()
					);
					await goto(c, `/recipes/${recipe.slug}/edit`);
					await saveEditor(c);
					const field = c.page.locator('input[id^="ingredient-unit-"]').nth(1);
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				}
			}
		},
		{
			area: 'editor',
			field: 'ingredient-name',
			max: recipeLimit['ingredientGroups[].ingredients[].name'].maxLength,
			open: async (c) => (await newRecipe(c), first(c, 'input[id^="ingredient-name-"]')),
			states: {
				count: async (c) => {
					await editRecipe(c, {
						ingredientGroups: [
							{
								name: 'Alles',
								ingredients: Array.from({ length: 100 }, (_, i) => ({
									quantity: i + 1,
									unit: 'g',
									name: `Zutat ${i + 1}`,
									note: null
								}))
							}
						]
					});
					return { field: first(c, 'button[id^="ingredient-add-"]') };
				}
			}
		},
		{
			area: 'editor',
			field: 'ingredient-note',
			max: recipeLimit['ingredientGroups[].ingredients[].note'].maxLength,
			open: async (c) => (await newRecipe(c), noteOf(c))
		},
		{
			area: 'editor',
			field: 'step',
			max: recipeLimit['steps[].text'].maxLength,
			input: 'insert',
			open: async (c) => (
				await newRecipe(c),
				c.page.getByRole('textbox', { name: 'Schritt 1', exact: true })
			),
			states: {
				count: async (c) => {
					await editRecipe(c, {
						steps: Array.from({ length: 50 }, (_, i) => ({
							text: `Schritt Nummer ${i + 1}.`,
							references: [],
							times: []
						}))
					});
					return { field: byId(c, 'step-add') };
				}
			}
		},

		// Shopping.
		{
			area: 'shopping',
			field: 'item-quantity',
			states: {
				format: async (c) => (await listPage(c), blurred(byId(c, 'list-add-quantity'), '200000'))
			}
		},
		{
			area: 'shopping',
			field: 'item-unit',
			sample: 'gehäufte Esslöffel ',
			max: L['add-shopping-item'].unit.maxLength,
			open: async (c) => (await listPage(c), byId(c, 'list-add-unit'))
		},
		{
			area: 'shopping',
			field: 'item-text',
			max: L['add-shopping-item'].text.maxLength,
			open: async (c) => (await listPage(c), byId(c, 'list-add-name'))
		},
		{
			area: 'shopping',
			field: 'rename-list',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['rename-shopping-list'].name.maxLength,
			open: renameList,
			states: {
				server: async (c) => {
					await c.page.route('**/api/v1/shopping-lists/*', (route) =>
						route.request().method() === 'PATCH'
							? route.fulfill(refuse('body.name', 'too_long', 80))
							: route.fallback()
					);
					const field = await renameList(c);
					await field.fill('Wocheneinkauf');
					await c.page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				}
			}
		},
		{
			area: 'shopping',
			field: 'new-list-page',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['create-shopping-list'].name.maxLength,
			open: async (c) => (await goto(c, '/lists/new'), byId(c, 'list-new-name'))
		},
		{
			area: 'shopping',
			field: 'new-list-picker',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['create-shopping-list'].name.maxLength,
			open: toList
		},
		{
			area: 'shopping',
			field: 'pasted-list',
			max: L['import-shopping-list'].text.maxLength,
			lines: true,
			open: pasteList,
			states: {
				count: async (c) => {
					const field = await pasteList(c);
					await field.fill(Array.from({ length: 201 }, (_, i) => `Artikel ${i + 1}`).join('\n'));
					await c.page
						.getByRole('dialog')
						.getByRole('button', { name: 'Hinzufügen', exact: true })
						.click();
					return { field };
				}
			}
		},
		{
			area: 'shopping',
			field: 'import-list-name',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['import-shopping-list'].name.maxLength,
			open: importList
		},

		// The meal plan.
		{
			area: 'plan',
			field: 'new-plan',
			sample: 'Familienwoche im Ferienhaus am See ',
			max: L['create-meal-plan'].name.maxLength,
			open: async (c) => (await goto(c, '/plans/new'), byId(c, 'plan-new-name'))
		},
		{
			area: 'plan',
			field: 'rename-plan',
			sample: 'Familienwoche im Ferienhaus am See ',
			max: L['rename-meal-plan'].name.maxLength,
			open: renamePlan
		},
		{
			area: 'plan',
			field: 'entry-note',
			max: L['add-meal-plan-entry'].title.maxLength,
			open: planEntry
		},
		{
			area: 'plan',
			field: 'staple',
			max: L['set-meal-plan-staple'].name.maxLength,
			open: staple
		},

		// The kitchen diary and the imports.
		{
			area: 'diary-import',
			field: 'diary-entry',
			max: L['add-comment'].body.maxLength,
			lines: true,
			open: diary,
			states: {
				server: async (c) => {
					await c.page.route('**/api/v1/recipes/*/comments', (route) =>
						route.request().method() === 'POST'
							? route.fulfill(refuse('body.body', 'invalid_characters'))
							: route.fallback()
					);
					const field = await diary(c);
					await field.fill('Mit weniger Zucker war es besser.');
					await c.page.getByRole('button', { name: 'Senden' }).click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				}
			}
		},
		{
			area: 'diary-import',
			field: 'import-link',
			max: L['create-recipe-draft'].url.maxLength,
			open: importRecipe
		},
		{
			area: 'diary-import',
			field: 'import-text',
			max: L['create-recipe-draft'].text.maxLength,
			lines: true,
			open: importRecipe
		},
		{
			area: 'diary-import',
			field: 'zip-import',
			states: {
				format: async (c) => {
					await goto(c, '/settings/transfer');
					await c.page.locator('#import input[type="file"]').setInputFiles({
						name: 'rezepte.zip',
						mimeType: 'application/zip',
						buffer: Buffer.from('kein zip')
					});
					const bubble = byId(c, 'import-file-error');
					await expect(bubble).toBeVisible();
					return {
						field: c.page.locator('#import-drop'),
						also: [bubble]
					};
				}
			}
		},

		// Settings, accounts, tokens and sign-in.
		{
			area: 'settings',
			field: 'display-name',
			sample: 'Johanna Müller-Lüdenscheid ',
			max: L['update-own-profile'].displayName.maxLength,
			open: async (c) => {
				await goto(c, '/settings');
				await c.page.getByRole('button', { name: 'Namen ändern' }).click();
				return c.page.getByLabel('Anzeigename');
			}
		},
		{
			area: 'settings',
			field: 'own-email',
			sample: 'johanna.mueller-luedenscheid@kochclub-',
			max: L['update-own-profile'].email.maxLength,
			open: (c) => settingsDialog(c, '/settings', 'E-Mail ändern', 'E-Mail')
		},
		{
			area: 'settings',
			field: 'new-password',
			sample: 'korrekt-Pferd-Batterie-Heftklammer-',
			max: L['change-own-password'].password.maxLength,
			open: password,
			states: {
				format: async (c) => blurred(await password(c), 'kurz'),
				bar: async (c) => dialogBar(c, await password(c), 'Speichern')
			}
		},
		{
			area: 'settings',
			field: 'username',
			sample: 'johanna.mueller-luedenscheid.',
			max: L['create-user'].username.maxLength,
			open: (c) => newUser(c, 'Benutzername'),
			states: {
				server: async (c) => {
					const field = await newUser(c, 'Benutzername');
					await field.fill('admin');
					await c.page
						.getByRole('dialog')
						.getByRole('button', { name: 'Anlegen', exact: true })
						.click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				},
				bar: async (c) => dialogBar(c, await newUser(c, 'Benutzername'), 'Anlegen')
			}
		},
		{
			area: 'settings',
			field: 'user-display-name',
			sample: 'Johanna Müller-Lüdenscheid ',
			max: L['create-user'].displayName.maxLength,
			open: (c) => newUser(c, 'Anzeigename')
		},
		{
			area: 'settings',
			field: 'user-email',
			sample: 'johanna.mueller-luedenscheid@kochclub-',
			max: L['create-user'].email.maxLength,
			open: async (c) => (await newUser(c, 'Benutzername'), c.page.locator('#new-user-email'))
		},
		{
			area: 'settings',
			field: 'token-name',
			sample: 'Kalender auf dem Küchentablet ',
			max: L['create-api-token'].name.maxLength,
			open: (c) => settingsDialog(c, '/settings/api', 'Token erstellen', 'Name')
		},
		{
			area: 'settings',
			field: 'mail-from',
			states: {
				format: async (c) =>
					blurred(await mailDialog(c, 'mail-from'), 'Rezepte <rezepte@beispiel.de>'),
				server: async (c) => {
					const field = await mailDialog(c, 'mail-from', 'refuse');
					await c.page
						.getByRole('dialog')
						.getByRole('button', { name: 'Speichern', exact: true })
						.click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				},
				bar: async (c) => {
					const field = await mailDialog(c, 'mail-from');
					await field.fill('');
					const host = c.page.locator('#mail-host');
					await host.fill('');
					// On a phone only the open field nearest the bar fits with it.
					return dialogBar(c, host, 'Speichern');
				}
			}
		},
		{
			area: 'settings',
			field: 'mail-port',
			states: { format: async (c) => blurred(await mailDialog(c, 'mail-port'), '70000') }
		},
		{
			area: 'settings',
			field: 'sign-in',
			states: {
				bar: async (c) => {
					const field = await signIn(c, 'sign-in-issuer');
					await field.fill('');
					const client = c.page.locator('#sign-in-client-id');
					await client.fill('');
					return dialogBar(c, client, 'Speichern');
				}
			}
		},
		{
			area: 'settings',
			field: 'login',
			states: {
				server: async (c) => {
					await c.page.context().clearCookies();
					await c.page.route('**/api/v1/auth/login', (route) =>
						route.fulfill(refuse('body.username', 'too_long', 64))
					);
					await c.page.goto('/login');
					// The phone's cover holds the form behind its own button.
					const cover = c.page.locator('[data-auth-cover]');
					await expect(
						cover.or(c.page.getByLabel('Benutzername')).filter({ visible: true })
					).toHaveCount(1);
					if (await cover.isVisible())
						await cover.getByRole('button', { name: 'Anmelden' }).click();
					await c.page.getByLabel('Benutzername').fill('koch');
					await c.page.getByLabel('Passwort').fill('koch1234');
					await c.page.getByRole('button', { name: 'Anmelden' }).last().click();
					const bubble = byId(c, 'login-error');
					await expect(bubble).toBeVisible();
					return { field: c.page.getByLabel('Passwort'), also: [bubble] };
				}
			}
		},

		// Searches cap quietly at the server's limit: no count, no bubble.
		{
			area: 'search',
			field: 'overview',
			states: {
				cap: async (c) => {
					await goto(c, '/');
					const field = c.page.getByRole('combobox', { name: 'Rezepte durchsuchen' });
					await field.fill(prose(150));
					await expect.poll(async () => [...(await field.inputValue())].length).toBe(100);
					return { field, also: [field.locator('xpath=../..')] };
				}
			}
		},
		{
			area: 'search',
			field: 'palette',
			states: {
				cap: async (c) => {
					await goto(c, '/');
					await c.page.keyboard.press('ControlOrMeta+k');
					const field = c.page.getByRole('dialog').getByRole('combobox');
					await field.fill(prose(150));
					return { field, also: [field.locator('xpath=../..')] };
				}
			}
		}
	];

	const states = (entry: Entry): State[] => [
		...(entry.max !== undefined ? (['near', 'over'] as const) : []),
		...(Object.keys(entry.states ?? {}) as State[])
	];

	/**
	 * Scrolls the shot into view, checks it, and returns the rectangle to
	 * photograph: the field's box, its label, count, bubbles and `also`.
	 */
	async function inspect(page: Page, shot: Shot, counted: boolean) {
		const field = (await shot.field.elementHandle())!;
		const also = await Promise.all((shot.also ?? []).map(async (l) => (await l.elementHandle())!));
		return page.evaluate(
			([el, also, counted]) => {
				const box = el.closest('[data-limit-box]') ?? el;
				box.scrollIntoView({ block: 'center' });
				const pill = box.querySelector<HTMLElement>('[data-limit-pill]');
				if (pill && pill.dataset.state !== 'idle') {
					// With the room under it, as someone scrolled to the end sees it.
					pill.style.scrollMarginBlock = '12px';
					pill.scrollIntoView({ block: 'nearest' });
				}
				const ids = [...(el.getAttribute('aria-describedby') ?? '').split(/\s+/), `${el.id}-error`];
				const bubbles = [
					...new Set(
						ids
							.map((id) => (id ? document.getElementById(id) : null))
							.filter((b): b is HTMLElement => !!b?.matches('[data-field-bubble]'))
					)
				];
				// A box taller than the screen (a growing step, a full tag list):
				// its foot, where the count and the bubble are, is what shows.
				for (const b of bubbles) {
					b.style.scrollMarginBlock = '24px';
					b.scrollIntoView({ block: 'nearest' });
				}
				// Whether an element lies whole inside the view and its scrollers.
				const fits = (e: Element) => {
					let [top, bottom] = [0, innerHeight];
					for (let p = e.parentElement; p; p = p.parentElement)
						if (/auto|scroll/.test(getComputedStyle(p).overflowY)) {
							const r = p.getBoundingClientRect();
							[top, bottom] = [Math.max(top, r.top), Math.min(bottom, r.bottom)];
						}
					const r = e.getBoundingClientRect();
					return r.top >= top - 0.5 && r.bottom <= bottom + 0.5;
				};
				// A bar's shot shows its field, with label and bubble, above the
				// bar where both fit; a field or buttons that do not fit whole
				// stay out of the picture, not half in.
				const first = el.matches('[data-problem-bar]') ? also[0] : undefined;
				const firstParts: Element[] = [];
				if (first?.id) {
					also.at(-1)?.scrollIntoView({ block: 'nearest' });
					const firstBox = (first.closest('[data-limit-box]') ?? first) as HTMLElement;
					const firstLabel = document.querySelector(`label[for="${first.id}"]`);
					const firstBubble = document.getElementById(`${first.id}-error`);
					firstBox.style.scrollMarginTop = '48px';
					firstBox.scrollIntoView({ block: 'nearest' });
					if (firstBubble) {
						firstBubble.style.scrollMarginBottom = '16px';
						firstBubble.scrollIntoView({ block: 'nearest' });
					}
					if (fits(el) && (!firstLabel || fits(firstLabel)))
						firstParts.push(...[firstLabel, firstBubble].filter((e) => e !== null));
					else also.at(-1)?.scrollIntoView({ block: 'nearest' });
				}
				const shown = first ? also.filter(fits) : also;
				const last = also.at(-1);
				const cut = first && last && !fits(last) ? last.getBoundingClientRect().top : innerHeight;
				const label = el.id ? document.querySelector(`label[for="${el.id}"]`) : null;
				const vw = innerWidth;
				const vh = innerHeight;
				const failures: string[] = [];
				const fmt = (r: DOMRect) =>
					`${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}`;
				const meets = (
					a: DOMRect,
					b: { left: number; right: number; top: number; bottom: number }
				) =>
					a.left < b.right - 0.5 &&
					a.right > b.left + 0.5 &&
					a.top < b.bottom - 0.5 &&
					a.bottom > b.top + 0.5;

				if (document.documentElement.scrollWidth > vw)
					failures.push(
						`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`
					);

				const pillShown = !!pill && pill.dataset.state !== 'idle';
				if (counted && pillShown) {
					const p = pill!.getBoundingClientRect();
					// 1px for the whole pixels Chromium scrolls to.
					if (p.left < -1 || p.right > vw + 1 || p.top < -1 || p.bottom > vh + 1)
						failures.push(`the count leaves the viewport: ${fmt(p)}`);
					const scope = el.closest('[role="dialog"]') ?? document;
					const controls = scope.querySelectorAll<HTMLElement>(
						'button, a[href], input, textarea, select, [role="button"], [role="combobox"], [role="checkbox"], [contenteditable="true"]'
					);
					for (const c of controls) {
						if (c === el || c.contains(el) || el.contains(c)) continue;
						const style = getComputedStyle(c);
						// A bare icon button (a chevron at the box's end) shows only its
						// glyph; the count, which takes no taps, may hang under the rest
						// of its hit area.
						const glyph =
							style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
							style.borderTopWidth === '0px' &&
							style.boxShadow === 'none'
								? c.querySelector('svg')
								: null;
						const r = (glyph ?? c).getBoundingClientRect();
						if (
							r.width <= 2 ||
							r.height <= 2 ||
							style.visibility === 'hidden' ||
							style.opacity === '0'
						)
							continue;
						if (meets(p, r))
							failures.push(
								`the count ${fmt(p)} covers ${c.tagName.toLowerCase()} "${c.getAttribute('aria-label') ?? c.textContent?.trim().slice(0, 30) ?? c.id}" ${fmt(r)}`
							);
					}
					if (el.tagName === 'TEXTAREA') {
						const t = el.getBoundingClientRect();
						if (meets(p, { left: t.right - 14, right: t.right, top: t.top, bottom: t.bottom }))
							failures.push(`the count ${fmt(p)} sits in the scrollbar lane of ${fmt(t)}`);
					}
				}

				const target = box.getBoundingClientRect();
				for (const b of bubbles) {
					const r = b.getBoundingClientRect();
					if (r.left < -0.5 || r.right > vw + 0.5)
						failures.push(`the bubble ${b.id} leaves the viewport: ${fmt(r)}`);
					// Nothing lies over it (a suggestion list, a bar).
					const [cx, cy] = [r.left + r.width / 2, r.top + Math.min(r.height / 2, 20)];
					const hit = cy >= 0 && cy <= vh ? document.elementFromPoint(cx, cy) : null;
					if (hit && !b.contains(hit))
						failures.push(
							`the bubble ${b.id} lies under ${hit.tagName.toLowerCase()}#${hit.id} ${hit.className}`.slice(
								0,
								160
							)
						);
					const arrow = getComputedStyle(b, '::before');
					if (arrow.display !== 'none' && b.dataset.arrow !== 'none') {
						const x = r.left + parseFloat(arrow.left) + parseFloat(arrow.width) / 2;
						if (x < target.left || x > target.right)
							failures.push(
								`the arrow of ${b.id} at x=${Math.round(x)} misses its field ${fmt(target)}`
							);
					}
				}

				// A button in the bubble or the bar (a fix, "Next") keeps its label on one line inside it.
				// Not the field's own text actions: a drop zone's "choose a file"
				// grows its target past its line on purpose.
				const holders = [el.matches('[data-problem-bar]') ? el : null, ...bubbles, ...also];
				for (const holder of holders.filter((h) => h !== null))
					for (const button of holder.querySelectorAll('button'))
						if (
							button.scrollHeight > button.clientHeight + 1 ||
							button.scrollWidth > button.clientWidth + 1
						)
							failures.push(
								`the label of "${button.textContent?.trim()}" spills out of its button`
							);

				// An open suggestion list is part of what the field shows.
				const list = document.getElementById(el.getAttribute('aria-controls') ?? '');
				const parts = [
					box,
					label,
					pillShown ? pill : null,
					...bubbles,
					list,
					...shown,
					...firstParts
				].filter((e): e is Element => !!e && e.getBoundingClientRect().width > 0);
				const rects = parts.map((e) => e.getBoundingClientRect());
				const pad = 16;
				const left = Math.max(0, Math.min(...rects.map((r) => r.left)) - pad);
				const top = Math.max(0, Math.min(...rects.map((r) => r.top)) - pad);
				const right = Math.min(vw, Math.max(...rects.map((r) => r.right)) + pad);
				const bottom = Math.min(vh, cut, Math.max(...rects.map((r) => r.bottom)) + pad);
				return {
					failures,
					pill: pill?.dataset.state ?? null,
					bubbles: bubbles.length,
					clip: { x: left, y: top, width: right - left, height: bottom - top }
				};
			},
			[field, also, counted] as const
		);
	}

	async function gallery(
		browser: Browser,
		testInfo: TestInfo,
		area: string,
		vp: (typeof viewports)[number],
		theme: (typeof themes)[number],
		locale: 'de' | 'en'
	) {
		test.setTimeout(15 * 60_000);
		const context = await browser.newContext({
			baseURL: testInfo.project.use.baseURL,
			viewport: { width: vp.width, height: vp.height },
			deviceScaleFactor: 2,
			isMobile: vp.mobile,
			hasTouch: vp.mobile,
			colorScheme: theme,
			reducedMotion: 'reduce',
			locale: locale === 'de' ? 'de-DE' : 'en-US'
		});
		await context.addInitScript((t) => localStorage.setItem('rezepte-theme', t), theme);
		const page = await context.newPage();
		// A state that cannot be reached fails on its own and the next one goes on.
		page.setDefaultTimeout(10_000);
		const username = `gal${uniqueToken()}`.slice(0, 20);
		await login(page);
		await createUser(page, { username, role: 'admin', locale });
		await page.context().clearCookies();
		await login(page, username);

		const fixture = loadFixture(0, 'de');
		let listId: string | undefined;
		const c: Ctx = {
			page,
			// Below `md` the bottom nav and its sheets take the top bar's place.
			phone: vp.width < 768,
			recipe: (extra = {}) =>
				createRecipe(page, {
					...fixture,
					title: `${fixture.title} ${uniqueToken()}`,
					steps: [{ text: 'Alles verrühren.', references: [], times: [] }],
					...extra
				}),
			list: async () => {
				if (listId) return listId;
				const made = await page.request.post('/api/v1/shopping-lists', {
					data: { name: 'Wochenmarkt' }
				});
				expect(made.ok()).toBe(true);
				return (listId = ((await made.json()) as { id: string }).id);
			},
			plan: async () => {
				return personalPlanId(page);
			}
		};

		const problems: string[] = [];
		const chosen = entries.filter(
			(e) =>
				e.area === area.replace(/-en$/, '') &&
				(locale === 'de' || e.basics) &&
				// GALLERY_ONLY=<field>,<field> photographs just those, while fixing one.
				(!process.env.GALLERY_ONLY || process.env.GALLERY_ONLY.split(',').includes(e.field))
		);
		for (const entry of chosen) {
			for (const state of states(entry)) {
				const name = `${entry.field}-${state}-${vp.name}-${theme}`;
				await test.step(name, async () => {
					try {
						await page.unrouteAll({ behavior: 'ignoreErrors' });
						let shot: Shot;
						if (state === 'near' || state === 'over') {
							const field = await entry.open!(c);
							await expect(field).toBeVisible();
							const empty = await room(field);
							const max = entry.max!;
							const n =
								state === 'near' ? Math.ceil(max * 0.9) : max + Math.max(12, Math.ceil(max * 0.05));
							const text = entry.sample
								? repeated(entry.sample, n)
								: /url|link/.test(entry.field)
									? link(n)
									: prose(n, entry.lines);
							await put(entry, field, text);
							if (state === 'near')
								expect
									.soft(await room(field), `${name}: nothing moves while typing`)
									.toEqual(empty);
							shot = { field };
						} else {
							shot = await entry.states![state]!(c);
						}
						// A text area shows its end, where the excess is; nothing is
						// selected (a refused sign-in selects its password) or hovered,
						// and every transition settled.
						await shot.field.evaluate((el) => {
							if (el instanceof HTMLTextAreaElement) el.scrollTop = el.scrollHeight;
							const at = document.activeElement;
							// An email field has no selection API and throws on it.
							if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement)
								try {
									at.setSelectionRange(at.value.length, at.value.length);
								} catch {
									/* nothing to clear */
								}
							getSelection()?.removeAllRanges();
						});
						await page.mouse.move(0, 0);
						await page.waitForTimeout(400);
						const seen = await inspect(page, shot, state === 'near' || state === 'over');
						if (state === 'near' && !entry.quiet)
							expect.soft(seen.pill, `${name}: the count shows`).toMatch(/neutral|warn/);
						if (state === 'over') {
							if (!entry.quiet) expect.soft(seen.pill, `${name}: the count is over`).toBe('over');
							expect.soft(seen.bubbles, `${name}: a bubble says why`).toBeGreaterThan(0);
						}
						expect.soft(seen.failures, name).toEqual([]);
						const png = await page.screenshot({ clip: seen.clip, animations: 'disabled' });
						const file = join(dir, area, `${name}.png`);
						mkdirSync(dirname(file), { recursive: true });
						writeFileSync(file, png);
						await testInfo.attach(name, { body: png, contentType: 'image/png' });
					} catch (error) {
						problems.push(`${name}: ${(error as Error).message.split('\n')[0]}`);
						// What the page showed instead, beside the shots, to see why.
						const file = join(dir, '_unreached', area, `${name}.png`);
						mkdirSync(dirname(file), { recursive: true });
						writeFileSync(file, await page.screenshot().catch(() => Buffer.alloc(0)));
					}
				});
			}
		}
		await context.close();
		expect(problems, 'states that could not be reached').toEqual([]);
	}

	const areas = [...new Set(entries.map((e) => e.area))];
	for (const area of [...areas, 'editor-en'])
		for (const vp of viewports)
			for (const theme of themes)
				test(`${area} at ${vp.name} in ${theme}`, async ({ browser }, testInfo) =>
					gallery(browser, testInfo, area, vp, theme, area.endsWith('-en') ? 'en' : 'de'));

	// Every worker writes it when done; the last one to finish has every shot.
	test.afterAll(() => {
		const sections = [...areas, 'editor-en'].map((area) => {
			const rows = entries
				.filter((e) => e.area === area.replace(/-en$/, '') && (!area.endsWith('-en') || e.basics))
				.map((e) => {
					const cells = states(e).map((state) => {
						const lines = themes.map((theme) => {
							const imgs = viewports.map((vp) => {
								const name = `${e.field}-${state}-${vp.name}-${theme}.png`;
								return existsSync(join(dir, area, name))
									? `<figure><img src="${area}/${name}"><figcaption>${name}</figcaption></figure>`
									: `<figure class="missing"><figcaption>${name} missing</figcaption></figure>`;
							});
							return `<div class="line">${imgs.join('')}</div>`;
						});
						return `<h4>${state}</h4>${lines.join('')}`;
					});
					return `<section class="field"><h3>${e.field}</h3>${cells.join('')}</section>`;
				});
			return `<section><h2>${area}</h2>${rows.join('')}</section>`;
		});
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, 'index.html'),
			`<!doctype html><meta charset="utf-8"><title>Field gallery</title><style>
body{font:14px system-ui;margin:24px;background:#f4f1ec;color:#222}
h2{margin-top:48px;border-bottom:2px solid #222}h3{margin:24px 0 4px}h4{margin:12px 0 4px;color:#666}
.line{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;margin-bottom:8px}
figure{margin:0}img{display:block;zoom:.5;border:2px solid #ccc;background:#fff}
figcaption{font:11px ui-monospace,monospace;color:#555;margin-top:2px}.missing figcaption{color:#b00}
</style><h1>Field gallery</h1>${sections.join('')}`
		);
	});
});
