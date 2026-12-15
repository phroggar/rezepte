import { expect, test, type Locator, type Page } from '@playwright/test';
import {
	createRecipe,
	createFreshUser,
	createUser,
	frames,
	loadFixture,
	login,
	openDialog,
	openNewRecipe,
	personalPlanId,
	searchField,
	signIn,
	uniqueToken,
	type Refusal
} from './helpers';
import { stubAi } from './scan-helpers';

// The fields that carry a limit through `rule`, each with its editor id.
// A field moved onto the pattern joins this list.
const listed = ['editor-title', 'editor-sourceName', 'editor-sourceUrl', 'editor-description'];

const boxOf = (field: Locator) => field.locator('xpath=ancestor::*[@data-limit-box][1]');
const pillOf = (field: Locator) => boxOf(field).locator('[data-limit-pill]');

async function rect(l: Locator) {
	const box = await l.boundingBox();
	expect(box).not.toBeNull();
	return box!;
}

/** Whether two boxes share any area. */
const overlap = (
	a: { x: number; y: number; width: number; height: number },
	b: { x: number; y: number; width: number; height: number }
) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

async function editor(page: Page) {
	await login(page);
	await openNewRecipe(page);
}

// The count's levels (idle, neutral from two thirds, warn from 90%) are
// input.test.ts's; this checks what the page adds: the ring and the status.
test(
	'every listed field draws its fill line and count',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await editor(page);
		for (const id of listed) {
			const field = page.locator(`#${id}`);
			await expect(boxOf(field).locator('[data-limit-line]')).toHaveCount(1);
			await expect(pillOf(field)).toHaveAttribute('aria-hidden', 'true');
		}

		const title = page.locator('#editor-title');
		const pill = pillOf(title);
		await test.step('the count’s ring is the color the field sits on', async () => {
			await title.fill('a'.repeat(150));
			await expect(pill).toHaveAttribute('data-state', 'neutral');
			await expect
				.poll(() =>
					pill.evaluate((el) =>
						getComputedStyle(el).boxShadow.includes(
							getComputedStyle(el.closest('#editor-section-basics')!).backgroundColor
						)
					)
				)
				.toBe(true);
		});

		await test.step('at 90% the count turns primary and says what is left', async () => {
			await title.fill('a'.repeat(185));
			await expect(pill).toHaveAttribute('data-state', 'warn');
			await expect(pill).toHaveText('15');
			await expect(boxOf(title).getByRole('status')).toHaveText('15 characters left');
		});
	}
);

test('a paste far over the limit keeps the count inside the field', async ({ page }) => {
	await editor(page);
	const description = page.locator('#editor-description');
	await description.focus();
	await page.keyboard.insertText('x'.repeat(100_000));

	const pill = pillOf(description);
	await expect(pill).toHaveAttribute('data-state', 'over');
	await expect(pill).toHaveText(/^−/);
	await expect(async () => {
		const box = await rect(boxOf(description));
		const p = await rect(pill);
		expect(p.x).toBeGreaterThanOrEqual(box.x);
		expect(p.x + p.width).toBeLessThanOrEqual(box.x + box.width);
	}).toPass();

	// The bubble says why, and the field points at it.
	const bubble = page.locator('#editor-description-error');
	await expect(bubble).toContainText('98,000 characters too long');
	await expect(description).toHaveAttribute('aria-invalid', 'true');
	await expect(description).toHaveAttribute('aria-describedby', /editor-description-error/);
	await expect(description).toHaveAccessibleDescription(/98,000\scharacters too long/);

	// The excess is marked behind the text.
	await expect(boxOf(description).locator('mark')).toHaveCount(1);
});

test(
	'the count stays clear of a scrolled text area’s scrollbar',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await editor(page);
		const description = page.locator('#editor-description');
		await description.fill('Line of a long description.\n'.repeat(70));
		await description.evaluate((el) => (el.scrollTop = el.scrollHeight));
		await expect
			.poll(() =>
				description.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
			)
			.toBe(true);

		await expect(async () => {
			const area = await rect(description);
			const gutter = { x: area.x + area.width - 12, y: area.y, width: 12, height: area.height };
			expect(overlap(await rect(pillOf(description)), gutter)).toBe(false);
		}).toPass();
	}
);

test(
	'a bottom sheet hands its own ground to the count',
	{ tag: '@mobile-only' },
	async ({ page }) => {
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
	}
);

test.describe('lists and plans', { tag: '@desktop-only' }, () => {
	/** A person of the test's own with a fresh list, its page open: the projects run at once. */
	async function ownList(page: Page) {
		const username = `lim${uniqueToken()}`.slice(0, 20);
		// The list import's submit follows the instance's AI model, which
		// ai-settings.test.ts sets while this file runs: pinned to none.
		await stubAi(page, { text: null, image: null });
		await signIn(page);
		await createUser(page, { username, role: 'user' });
		await page.context().clearCookies();
		await signIn(page, username);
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
		await frames(page);
		expect(sent).toEqual([]);

		await test.step('a refused rename lands on the name, not in a toast', async () => {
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
			await dialog.getByLabel('Name').fill('Weekly');
			await dialog.getByRole('button', { name: 'Save' }).click();
			await expect(dialog.locator('#rename-list-name-error')).toBeVisible();
			await expect(dialog.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true');
			await frames(page);
			await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
		});
	});

	test('an item too long is not added', async ({ page }) => {
		await ownList(page);
		const posts: string[] = [];
		page.on('request', (r) => r.method() === 'POST' && posts.push(r.url()));
		const text = page.getByLabel('What do you need?');
		await text.fill('a'.repeat(210));
		await expect(pillOf(text)).toHaveText('−10');
		const bubble = page.locator('#list-add-name-error');
		await expect(bubble).toContainText('10 characters too long');

		await test.step('the item bubble keeps pointing at its field across a resize', async () => {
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
			await page.setViewportSize({ width: 412, height });
			await expect.poll(pointsAtField).toBe(true);
			await expect.poll(spansRow).toBe(true);
			await page.setViewportSize({ width, height });
		});

		const add = page.getByRole('button', { name: 'Add', exact: true });
		await add.click();
		await expect(text).toHaveValue('a'.repeat(210));
		// A short item after it lands: only its request was ever sent.
		await text.fill('Eggs');
		await add.click();
		await expect(page.getByRole('button', { name: 'Check off Eggs' })).toBeVisible();
		expect(posts.filter((u) => u.endsWith('/items'))).toHaveLength(1);
	});

	test('a note over 120 is shown whole and not planned', async ({ page }) => {
		await ownPlan(page);
		const sheet = page.getByRole('dialog', { name: 'Plan a meal' });
		const open = page
			.getByRole('button', { name: 'Plan a meal', exact: true })
			.filter({ visible: true });
		await open.click();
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

		await test.step('a search past 100 sends only the first 100', async () => {
			await open.click();
			await expect(sheet).toBeVisible();
			const sent = page.waitForRequest(
				(r) =>
					r.url().includes('/api/v1/recipes?') &&
					(new URL(r.url()).searchParams.get('q') ?? '').startsWith('q')
			);
			await field.fill('q'.repeat(110));
			expect(new URL((await sent).url()).searchParams.get('q')).toBe('q'.repeat(100));
		});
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

		await test.step('a staple search past 100 asks with only the first 100', async () => {
			const sent = page.waitForRequest(
				(r) =>
					r.url().includes('/api/v1/ingredients?') &&
					(new URL(r.url()).searchParams.get('q') ?? '').startsWith('ä')
			);
			await field.fill('ä'.repeat(150));
			expect([...(new URL((await sent).url()).searchParams.get('q') ?? '')]).toHaveLength(100);
		});
	});

	test('a pasted list too long says to split it', async ({ page }) => {
		await ownList(page);
		await page.getByRole('button', { name: /^Add several/ }).click();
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
		await signIn(page);
		await createUser(page, { username, role: 'user', locale: 'de' });
		await page.context().clearCookies();
		await signIn(page, username);
	});

	const plain = (title: string) => ({
		...loadFixture(0),
		title: `${title} ${uniqueToken()}`,
		steps: [{ text: 'Alles verrühren.', references: [], times: [] }]
	});

	const save = (page: Page) =>
		page.getByRole('button', { name: 'Speichern', exact: true }).first().click();

	test(
		'a description over its limit blocks the save and the bar leads back to it',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
		}
	);

	test(
		'a source link only the server refuses says what a web address looks like',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
		}
	);

	test(
		'a refused unit lands under the unit of its own row',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			const recipe = await createRecipe(page, {
				...plain('Einheit'),
				ingredientGroups: [
					{ name: 'Teig', ingredients: [{ quantity: 200, unit: 'g', name: 'Mehl', note: null }] },
					{
						name: 'Guss',
						ingredients: [{ quantity: 1, unit: 'Becher', name: 'Sahne', note: null }]
					}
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
			await expect(async () =>
				expect((await rect(bubble)).y).toBeGreaterThan((await rect(unit)).y)
			).toPass();
			await expect(page.locator('[data-problem-bar]')).toContainText('1 Stelle offen');
			// The field's name leads, a space after its colon.
			await expect(bubble.locator('p').first()).toHaveText('Einheit: Höchstens 30 Zeichen');
			// Revealed, not opened: the suggestions would cover the bubble.
			await expect(unit).toBeFocused();
			await frames(page);
			await expect(page.locator(`#ingredient-unit-${id}-listbox`)).toHaveCount(0);
			// The arrow points at the unit, not at the start of the row.
			await expect(async () => {
				const field = await rect(unit);
				const tip = await bubble.evaluate(
					(el) =>
						el.getBoundingClientRect().left +
						parseFloat(getComputedStyle(el).getPropertyValue('--arrow'))
				);
				expect(tip).toBeGreaterThanOrEqual(field.x - 4);
				expect(tip).toBeLessThanOrEqual(field.x + field.width);
			}).toPass();
		}
	);

	test(
		'a full list of groups keeps its add button, disabled, and says why',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			const ingredientGroups = Array.from({ length: 20 }, (_, i) => ({
				name: `Gruppe ${i}`,
				ingredients: [{ quantity: 1, unit: 'g', name: 'Salz', note: null }]
			}));
			const tags = Array.from({ length: 20 }, (_, i) => `tag${i}`);
			const steps = Array.from({ length: 50 }, (_, i) => ({
				text: `Schritt Nummer ${i + 1}.`,
				references: [],
				times: []
			}));
			const recipe = await createRecipe(page, {
				...plain('Voll'),
				ingredientGroups,
				tags,
				steps
			});
			await page.goto(`/recipes/${recipe.slug}/edit`);
			const add = page.getByRole('button', { name: 'Gruppe hinzufügen' });
			await expect(add).toBeDisabled();
			const bubble = page.locator('#ingredient-group-add-error');
			await expect(bubble).toHaveAttribute('data-severity', 'info');
			await expect(bubble).toContainText('Höchstens 20 Gruppen');
			await expect(add).toHaveAccessibleDescription(/Höchstens 20 Gruppen/);

			await test.step('a full list of steps keeps its add button, disabled, and says why', async () => {
				const add = page.getByRole('button', { name: 'Schritt hinzufügen' });
				await expect(add).toBeDisabled();
				const bubble = page.locator('#step-add-error');
				await expect(bubble).toHaveAttribute('data-severity', 'info');
				await expect(bubble).toContainText('Höchstens 50 Schritte');
				await expect(add).toHaveAccessibleDescription(/Höchstens 50 Schritte/);
			});

			await test.step('a full tag list keeps its field, disabled, and says why', async () => {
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
		}
	);

	test(
		'servings over the limit offer the nearest number',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
		}
	);

	test(
		'a step over its limit grows, counts on its bottom edge and says why',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
			await expect
				.poll(() => step.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
				.toBe(true);

			// The count clears the step's own controls.
			const controls = step
				.locator('xpath=ancestor::li[1]')
				.getByRole('button')
				.filter({ visible: true });
			await expect(controls.first()).toBeVisible();
			await expect(async () => {
				const p = await rect(pill);
				for (const control of await controls.all()) {
					const label = (await control.getAttribute('aria-label')) ?? undefined;
					expect(overlap(p, await rect(control)), label).toBe(false);
				}
			}).toPass();
		}
	);

	test(
		'a link to a deleted ingredient offers to remove it',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
		}
	);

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

	test(
		'an ingredient row shows its line only while focused, its count only over',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
			// Nothing below moves when the line comes: one read, once it is there.
			await frames(page);
			expect(await below()).toBe(restingAt);
			await expect.poll(() => opacity(pill)).toBe(0);

			await name.fill('Mehl '.repeat(26));
			await page.getByRole('textbox', { name: 'Titel', exact: true }).focus();
			await expect(pill).toHaveText('−9');
			await expect.poll(() => opacity(pill)).toBe(1);
			await expect.poll(() => opacity(line)).toBe(1);
		}
	);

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

	test(
		'a step’s bubble keeps as much room below as above in every state',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
		}
	);

	test('a group name’s bubble stands in its card under the tab', async ({ page }) => {
		await page.goto('/recipes/new');
		const name = page.locator('input[id^="ingredient-group-name-"]').first();
		await name.fill('Für den Mürbeteig '.repeat(4));
		const id = (await name.getAttribute('id'))!.replace('ingredient-group-name-', '');
		const shown = page.locator(`#ingredient-group-error-${id}`);
		await expect(shown).toBeVisible();
		await expect(async () => {
			const bubble = await rect(shown);
			const tab = await rect(boxOf(name));
			const row = await rect(page.getByRole('textbox', { name: 'Zutat', exact: true }).first());
			// Clear of the card's border, as far in as the rows' content goes…
			expect(bubble.x).toBeGreaterThan(tab.x + 4);
			expect(bubble.x).toBeLessThanOrEqual(row.x);
			// …and never past the tab.
			expect(bubble.x + bubble.width).toBeLessThanOrEqual(tab.x + tab.width + 0.5);
		}).toPass();
	});

	test(
		'a short group name’s refusal keeps a readable bubble',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			// Both widths from one project.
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
				const split = () =>
					bubble.evaluate((el) => {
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
				await expect.poll(split, { message: `${width}px` }).toEqual([]);
				await expect
					.poll(async () => (await rect(bubble)).width, { message: `${width}px` })
					.toBeGreaterThanOrEqual(Math.min(256, width - 80));
			}
		}
	);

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
		for (const which of ['name', 'quantity']) {
			const shown = page.locator(`#ingredient-${which}-error-${id}`);
			await expect(shown).toBeVisible();
			await expect(async () => {
				const field = await rect(boxOf(name));
				// The fields end with the note on one line; on two lines with the row,
				// where the note field on line 3 and the × column end.
				const end = await rect(
					isMobile
						? page.locator(`#ingredient-remove-${id}`)
						: boxOf(page.locator(`#ingredient-note-${id}`))
				);
				const bubble = await rect(shown);
				expect(Math.abs(bubble.x - field.x), which).toBeLessThanOrEqual(1);
				expect(Math.abs(bubble.x + bubble.width - (end.x + end.width)), which).toBeLessThanOrEqual(
					1
				);
			}).toPass();
		}
	});

	test(
		'the jump bar shows a step taller than the window with its bubble',
		{ tag: '@mobile-only' },
		async ({ page }) => {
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
			// The save went to the title first and its reveal has ended; the bar
			// goes on to the step.
			const title = page.getByRole('textbox', { name: 'Titel', exact: true });
			await expect(title).toBeFocused();
			await expect(title).not.toHaveAttribute('data-revealing');
			await page.locator('[data-problem-bar]').getByRole('button').click();
			await expect(step).toBeFocused();
			// The reveal has rested, its one correction included.
			await expect(step).not.toHaveAttribute('data-revealing');
			const viewport = page.viewportSize()!;
			await expect.poll(async () => (await rect(step)).height).toBeGreaterThan(viewport.height);
			const bubble = page.locator(
				`#${(await step.getAttribute('id'))!.replace('step-', 'step-error-')}`
			);
			const bar = page.locator('[data-problem-bar]');
			await expect(async () => {
				const top = await rect(page.locator('[data-editor-bar]'));
				const b = await rect(bubble);
				expect(b.y).toBeGreaterThanOrEqual(top.y + top.height);
				expect(b.y + b.height).toBeLessThanOrEqual((await rect(bar)).y);
			}).toPass();
		}
	);
});

test.describe('diary, settings and sign-in', () => {
	const fieldBox = (field: Locator) => field.locator('xpath=ancestor::*[@data-limit-box][1]');

	test('a diary entry over its limit shows the count and the bubble and cannot be sent', async ({
		page
	}) => {
		await signIn(page);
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
		await expect(async () => {
			const p = await rect(pill);
			const send = await rect(page.getByRole('button', { name: 'Send' }));
			expect(p.x + p.width).toBeLessThanOrEqual(send.x);
		}).toPass();
	});

	test(
		'a taken username lands on the username field',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await signIn(page);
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
		}
	);

	test(
		'a new password over its limit says by how much',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			const username = `pwlong${uniqueToken()}`;
			await signIn(page);
			await createUser(page, { username, role: 'user', locale: 'de' });
			await page.context().clearCookies();
			await signIn(page, username);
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
		}
	);

	test(
		'a token name over its limit shows the count and the bubble',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await signIn(page);
			await page.goto('/settings/api');
			const dialog = await openDialog(page, page.getByRole('button', { name: 'Create token' }));
			const name = dialog.getByLabel('Name');
			await name.fill('t'.repeat(70));
			await expect(fieldBox(name).locator('[data-limit-pill]')).toHaveText('−6');
			await expect(dialog.locator('#new-token-name-error')).toContainText('6 characters too long');
		}
	);

	test(
		'a refused from address lands under From, not in the test box',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
			await signIn(page);
			await page.goto('/settings/mail');
			await page
				.getByRole('region', { name: 'Email' })
				.getByRole('button', { name: 'Edit' })
				.click();
			const dialog = page.getByRole('dialog', { name: 'Set up mail' });
			await dialog.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(dialog.locator('#mail-from-error')).toContainText(
				'Enter just the address, like rezepte@example.org, with no name, quotes or brackets.'
			);
			await expect(dialog.getByLabel('From address')).toHaveAttribute('aria-invalid', 'true');
			await expect(dialog.locator('[data-problem-bar]')).toContainText('1 thing to fix');
		}
	);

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
		await signIn(page);
		const scrollY = () => page.evaluate(() => window.scrollY);
		// Tall enough that the dialog's own body does not scroll: the case
		// where the nearest scroller would otherwise be the page.
		const scrolled = async () => {
			// The web fonts first: a face landing after the scroll reflows the
			// card, and Chromium's scroll anchoring moves the page 29px.
			await page.evaluate(() => document.fonts.ready);
			// Room to scroll whatever the page's length at this width.
			await page.evaluate(() => {
				document.body.style.paddingBottom = '1500px';
				window.scrollTo(0, 150);
			});
			await expect.poll(scrollY).toBeGreaterThan(0);
			return scrollY();
		};
		// The scroll lock may hold the page in place its own way while open;
		// the jumps leave that alone, and closing gives back where it stood.
		const next = async (dialog: Locator, y: number) => {
			await dialog.getByRole('button', { name: 'Save', exact: true }).click();
			const bar = dialog.locator('[data-problem-bar]');
			await expect(bar).toBeVisible();
			// A jump has landed: a field of the dialog has the focus and its
			// reveal has rested.
			const landed = async () => {
				await expect(dialog.locator('input:focus, textarea:focus')).toHaveCount(1);
				await expect(page.locator('[data-revealing]')).toHaveCount(0);
				await frames(page);
			};
			// The save keeps the focus on Save and marks the fields.
			await expect(dialog.locator('[aria-invalid="true"]').first()).toBeVisible();
			await frames(page);
			const open = await scrollY();
			for (let i = 0; i < 2; i++) {
				await bar.getByRole('button').click();
				await landed();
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

	test(
		'a display name over its limit keeps the field open on Enter',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			// A person of its own: a slip here would rename the shared `admin`.
			await signIn(page, await createFreshUser(page));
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
			// Escape closing the field is the signal both keys were handled; a
			// save the Enter started would have asked by then.
			await name.press('Escape');
			await expect(name).toHaveCount(0);
			await frames(page);
			expect(saved).toBe(false);
		}
	);

	test(
		'a long search is capped quietly at the server’s limit',
		{ tag: '@desktop-only' },
		async ({ page }) => {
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
		}
	);
});
