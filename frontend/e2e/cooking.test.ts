import { expect, test, type Locator, type Page } from '@playwright/test';
import type { RecipeCard, RecipeInput, RecipePage } from '../src/lib/api/recipes';
import { coverMotifs } from '../src/lib/recipe/motif';
import {
	createRecipe,
	createUser,
	login,
	frames,
	near,
	recipeEdges,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';

// Written for `mise run e2e`, but NOT executed in Phase 5: Chromium cannot
// start on the development machine. Role-based locators throughout so the
// suite runs unchanged once a browser is available.

/** A 4-servings recipe with round numbers, so scaled quantities are easy to assert. */
function scalingRecipe(title: string): RecipeInput {
	return {
		title,
		description: '',
		servings: 4,
		prepMinutes: null,
		cookMinutes: null,
		sourceUrl: null,
		sourceName: null,
		tags: [],
		ingredientGroups: [
			{
				name: null,
				ingredients: [
					{ quantity: 200, unit: 'g', name: 'Flour', note: null },
					{ quantity: 1, unit: 'pinch', name: 'Salt', note: null }
				]
			}
		],
		steps: [
			{ text: 'Mix the flour and salt.', references: [], times: [] },
			{ text: 'Add the water.', references: [], times: [] },
			{ text: 'Knead and leave to rest.', references: [], times: [] }
		]
	};
}

/** An ingredient's row; its number and its unit are separate cells of the list's grid. */
function ingredient(scope: Page | Locator, name: string) {
	// `has` resolves against each row, so the checkbox locator starts at the page.
	const page = 'page' in scope ? scope.page() : scope;
	return scope
		.getByRole('listitem')
		.filter({ has: page.getByRole('checkbox', { name, exact: true }) });
}

/**
 * Follows whichever cook-mode entry point the viewport shows (top bar link or
 * sticky CTA). Both are in the DOM on every project - the top bar is only
 * `hidden md:flex` - so the visible one has to be picked, not the first one.
 */
async function startCookMode(page: Page) {
	await page
		.getByRole('link', { name: /^(Start cook|Cook) mode$/ })
		.filter({ visible: true })
		.first()
		.click();
	// The step on screen is in the URL.
	await expect(page).toHaveURL(/\/recipes\/[^/]+\/cook\?step=1$/);
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

test(
	'scales quantities with the servings stepper and keeps the choice',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await createRecipe(page, scalingRecipe(`Scaled ${uniqueToken()}`));

		await page.goto(`/recipes/${recipe.slug}`);
		await expect(page.getByText('4 servings', { exact: true })).toBeVisible();
		await expect(ingredient(page, 'Flour')).toHaveText(/^\s*200\s*g\s*Flour\s*$/);
		await expect(page.getByRole('button', { name: 'Back to 4 servings' })).toHaveCount(0);

		const more = page.getByRole('button', { name: 'More servings' });
		for (let i = 0; i < 4; i++) {
			await more.click();
		}
		await expect(page.getByText('8 servings', { exact: true })).toBeVisible();
		await expect(ingredient(page, 'Flour')).toHaveText(/^\s*400\s*g\s*Flour\s*$/);
		await expect(ingredient(page, 'Salt')).toHaveText(/^\s*2\s*pinch\s*Salt\s*$/);
		await expect(page.getByText('For 8 servings · ×2')).toBeVisible();

		// The choice lives in localStorage under the recipe id, so a reload keeps it.
		await page.reload();
		await expect(page.getByText('8 servings', { exact: true })).toBeVisible();
		await expect(ingredient(page, 'Flour')).toHaveText(/^\s*400\s*g\s*Flour\s*$/);

		await page.getByRole('button', { name: 'Back to 4 servings' }).click();
		await expect(page.getByText('4 servings', { exact: true })).toBeVisible();
		await expect(ingredient(page, 'Flour')).toHaveText(/^\s*200\s*g\s*Flour\s*$/);
		await expect(page.getByRole('button', { name: 'Back to 4 servings' })).toHaveCount(0);

		// "Back to 4" removes the stored choice, it does not store the baseline:
		// after a reload the page is back to the recipe's own servings.
		await page.reload();
		await expect(page.getByText('4 servings', { exact: true })).toBeVisible();
		await expect(ingredient(page, 'Flour')).toHaveText(/^\s*200\s*g\s*Flour\s*$/);
		await expect(page.getByRole('button', { name: 'Back to 4 servings' })).toHaveCount(0);
	}
);

test(
	'copies the open ingredients as a shopping list and the whole list',
	{ tag: '@desktop-only' },
	async ({ page, context }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const recipe = await createRecipe(page, scalingRecipe(`Slip ${uniqueToken()}`));
		await page.goto(`/recipes/${recipe.slug}`);
		const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
		const slip = page.getByRole('button', { name: 'Copy', exact: true });

		await expect(slip).toHaveAccessibleDescription('2 of 2 ingredients · for 4 servings');
		await page.getByRole('checkbox', { name: 'Salt' }).click();
		await page.getByRole('button', { name: 'More servings' }).click();
		await expect(slip).toHaveAccessibleDescription('1 of 2 ingredients · for 5 servings');

		await slip.click();
		await expect(page.getByText('Shopping list copied')).toBeVisible();
		await expect.poll(clipboard).toBe('250 g Flour');

		await page.getByRole('button', { name: 'Copy full list' }).click();
		await expect(page.getByText('Ingredients copied')).toBeVisible();
		await expect.poll(clipboard).toBe('250 g Flour\n1 ¼ pinch Salt');

		// With nothing left to buy the copy button goes; adding to a list stays.
		await page.getByRole('checkbox', { name: 'Flour' }).click();
		await expect(slip).toHaveCount(0);
		await expect(page.getByText('Everything is in the house')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Add to shopping list' })).toBeVisible();
	}
);

test(
	'an ingredient tick takes a 44px tap on a phone',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// From md the rows are denser than 44px, as every dense row there is.
		await page.setViewportSize({ width: 390, height: 844 });
		const recipe = await createRecipe(page, scalingRecipe(`Tap ${uniqueToken()}`));
		await page.goto(`/recipes/${recipe.slug}`);
		const tick = page.getByRole('checkbox', { name: 'Flour' });
		await expect(tick).toBeVisible();
		// Hits, not classes: how far from the circle's center a tap still lands on it.
		const reach = await tick.evaluate((b) => {
			const q = b.getBoundingClientRect();
			const [cx, cy] = [q.left + q.width / 2, q.top + q.height / 2];
			const at = (dx: number, dy: number) => document.elementFromPoint(cx + dx, cy + dy) === b;
			const walk = (dx: number, dy: number) => {
				let n = 0;
				while (at(dx * (n + 1), dy * (n + 1))) n++;
				return n;
			};
			return { width: walk(-1, 0) + walk(1, 0) + 1, height: walk(0, -1) + walk(0, 1) + 1 };
		});
		expect(reach.width).toBeGreaterThanOrEqual(44);
		expect(reach.height).toBeGreaterThanOrEqual(44);
		// A tap beside the circle ticks it.
		const box = (await tick.boundingBox())!;
		await page.mouse.click(box.x - 8, box.y + box.height / 2);
		await expect(tick).toBeChecked();
	}
);

test("a tap on an ingredient's name or amount ticks it", async ({ page, isMobile }) => {
	const recipe = await createRecipe(page, scalingRecipe(`Row ${uniqueToken()}`));
	const press = (target: Locator) => (isMobile ? target.tap() : target.click());
	await page.goto(`/recipes/${recipe.slug}`);
	const row = ingredient(page, 'Flour');
	const tick = page.getByRole('checkbox', { name: 'Flour' });
	await press(row.getByText('Flour'));
	await expect(tick).toBeChecked();
	await press(row.getByText('200'));
	await expect(tick).not.toBeChecked();

	// The cook-mode sheet renders the same list.
	await page.goto(`/recipes/${recipe.slug}/cook`);
	await page.getByRole('button', { name: 'Ingredients · 2' }).click();
	const sheet = page.getByRole('dialog', { name: 'Ingredients' });
	await press(ingredient(sheet, 'Salt').getByText('Salt'));
	await expect(sheet.getByRole('checkbox', { name: 'Salt' })).toBeChecked();
});

test(
	'opens cook mode from the recipe and walks the steps with the keyboard',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await createRecipe(page, scalingRecipe(`Cooking ${uniqueToken()}`));

		await page.goto(`/recipes/${recipe.slug}`);
		await startCookMode(page);

		// Full screen: the app shell (bottom nav is a <nav>) is not rendered.
		await expect(page.getByRole('navigation')).toHaveCount(0);
		await expect(page.getByText('Step 1 of 3')).toBeVisible();
		await expect(page.getByText('Mix the flour and salt.')).toBeVisible();
		const progress = page.getByRole('progressbar', { name: 'Progress' });
		await expect(progress).toHaveAttribute('aria-valuenow', '1');
		await expect(progress).toHaveAttribute('aria-valuemax', '3');
		await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();

		await page.keyboard.press('ArrowRight');
		await expect(page.getByText('Step 2 of 3')).toBeVisible();
		await expect(page.getByText('Add the water.')).toBeVisible();
		await expect(progress).toHaveAttribute('aria-valuenow', '2');

		await page.keyboard.press('ArrowLeft');
		await expect(page.getByText('Step 1 of 3')).toBeVisible();
		await expect(progress).toHaveAttribute('aria-valuenow', '1');

		// The buttons do the same as the keys; the last step swaps "Next" for "Done".
		await page.getByRole('button', { name: 'Next' }).click();
		await page.getByRole('button', { name: 'Next' }).click();
		await expect(page.getByText('Step 3 of 3')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Next' })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
		// ArrowRight on the last step stays put.
		await page.keyboard.press('ArrowRight');
		await expect(page.getByText('Step 3 of 3')).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	}
);

test(
	'back and forward return to the step the cook was on',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await createRecipe(page, scalingRecipe(`Return ${uniqueToken()}`));

		await page.goto(`/recipes/${recipe.slug}`);
		await startCookMode(page);
		await page.getByRole('button', { name: 'Next' }).click();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}/cook?step=2`);

		// The step is written with replaceState, which leaves `page.url` at
		// ?step=1; forward loaded that one and showed step 1 under ?step=2.
		await page.goBack();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
		await page.goForward();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}/cook?step=2`);
		await expect(page.getByText('Step 2 of 3')).toBeVisible();

		// A step past the end opens the last one, and the URL says so.
		await page.goto(`/recipes/${recipe.slug}/cook?step=99`);
		await expect(page).toHaveURL(`/recipes/${recipe.slug}/cook?step=3`);
	}
);

test(
	'"Done" and the back button return to the recipe',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await createRecipe(page, scalingRecipe(`Done ${uniqueToken()}`));

		await page.goto(`/recipes/${recipe.slug}/cook`);
		await page.getByRole('button', { name: 'Back to the recipe' }).click();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);

		await page.goto(`/recipes/${recipe.slug}/cook`);
		await page.getByRole('button', { name: 'Next' }).click();
		await page.getByRole('button', { name: 'Next' }).click();
		await page.getByRole('button', { name: 'Done' }).click();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	}
);

test(
	'toggles the ingredient sheet and shares the servings with the recipe page',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await createRecipe(page, scalingRecipe(`Sheet ${uniqueToken()}`));

		await page.goto(`/recipes/${recipe.slug}/cook`);
		await page.getByRole('button', { name: 'Ingredients · 2' }).click();
		const sheet = page.getByRole('dialog', { name: 'Ingredients' });
		await expect(sheet).toBeVisible();
		await expect(sheet.getByText('Flour')).toBeVisible();
		await expect(ingredient(sheet, 'Flour')).toHaveText(/^\s*200\s*g\s*Flour\s*$/);

		await sheet.getByRole('button', { name: 'More servings' }).click();
		await expect(sheet.getByText('5 servings', { exact: true })).toBeVisible();
		await expect(ingredient(sheet, 'Flour')).toHaveText(/^\s*250\s*g\s*Flour\s*$/);

		// Ticks are the same session state the detail page uses.
		await sheet.getByRole('checkbox', { name: 'Salt' }).click();
		await expect(sheet.getByRole('checkbox', { name: 'Salt' })).toBeChecked();

		// Tapping the backdrop closes the sheet.
		await page.getByRole('button', { name: 'Close the ingredients' }).click();
		await expect(sheet).toBeHidden();
		await expect(page).toHaveURL(/\/cook\?step=\d+$/);

		// Escape closes the sheet first and only then leaves cook mode.
		await page.getByRole('button', { name: 'Ingredients · 2' }).click();
		await expect(sheet).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
		await expect(page).toHaveURL(/\/cook\?step=\d+$/);

		// The arrows are inert while the sheet is open: the cook is reading the list.
		await page.getByRole('button', { name: 'Ingredients · 2' }).click();
		await expect(sheet).toBeVisible();
		await page.keyboard.press('ArrowRight');
		await expect(page.getByText('Step 1 of 3')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();

		await page.goto(`/recipes/${recipe.slug}`);
		await expect(page.getByText('5 servings', { exact: true })).toBeVisible();
		await expect(ingredient(page, 'Flour')).toHaveText(/^\s*250\s*g\s*Flour\s*$/);
		await expect(page.getByRole('checkbox', { name: 'Salt' })).toBeChecked();
	}
);

test('swipes between steps on touch', { tag: '@mobile-only' }, async ({ page }) => {
	// Real touch input needs CDP: a mouse pointer ignores `touch-action`, so a
	// browser that takes the pan and cancels the pointer would still pass.
	const recipe = await createRecipe(page, scalingRecipe(`Swipe ${uniqueToken()}`));

	await page.goto(`/recipes/${recipe.slug}/cook`);
	const step = page.getByText('Mix the flour and salt.');
	const box = await step.boundingBox();
	if (!box) {
		throw new Error('step text has no bounding box');
	}
	const y = box.y + box.height / 2;
	const cdp = await page.context().newCDPSession(page);
	async function swipe(fromX: number, toX: number) {
		await cdp.send('Input.dispatchTouchEvent', {
			type: 'touchStart',
			touchPoints: [{ x: fromX, y }]
		});
		for (let i = 1; i <= 6; i++) {
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ x: fromX + ((toX - fromX) * i) / 6, y }]
			});
		}
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	}

	// 120px leftwards: well past the 50px threshold.
	await swipe(box.x + 200, box.x + 80);
	await expect(page.getByText('Step 2 of 3')).toBeVisible();

	// 20px is below the threshold and must not page.
	await swipe(box.x + 100, box.x + 120);
	await expect(page.getByText('Step 2 of 3')).toBeVisible();

	// Rightwards pages back.
	await swipe(box.x + 80, box.x + 200);
	await expect(page.getByText('Step 1 of 3')).toBeVisible();
});

/** The computed font size of the paragraph that sets the current step. */
async function stepFontSize(page: Page, text: string) {
	return page
		.getByText(text)
		.evaluate((node) => getComputedStyle(node.closest('p') ?? node).fontSize);
}

test('sets the step type size for this visit to cook mode only', async ({ page, isMobile }) => {
	// A phone gets the smaller end of the scale, a large screen the larger;
	// the default in the middle is the same on both.
	const largest = isMobile ? '40px' : '52px';
	const smallest = isMobile ? '19px' : '22px';
	const recipe = await createRecipe(page, scalingRecipe(`Type ${uniqueToken()}`));

	await page.goto(`/recipes/${recipe.slug}`);
	await startCookMode(page);
	await expect.poll(() => stepFontSize(page, 'Mix the flour and salt.')).toBe('30px');

	await page.getByRole('button', { name: 'Type size' }).click();
	const sizes = page.getByRole('radiogroup', { name: 'Type size' });
	await expect(sizes.getByRole('radio', { name: 'Pica', exact: true })).toBeChecked();
	await sizes.getByRole('radio', { name: 'Double Pica' }).click();
	await expect(sizes.getByRole('radio', { name: 'Double Pica' })).toBeChecked();
	await expect.poll(() => stepFontSize(page, 'Mix the flour and salt.')).toBe(largest);
	await sizes.getByRole('radio', { name: 'Brevier' }).click();
	await expect.poll(() => stepFontSize(page, 'Mix the flour and salt.')).toBe(smallest);
	await sizes.getByRole('radio', { name: 'Double Pica' }).click();

	// Escape closes the specimen, not cook mode.
	await page.keyboard.press('Escape');
	await expect(sizes).toBeHidden();
	await expect(page).toHaveURL(/\/cook\?step=\d+$/);

	// The size holds across steps.
	await page.keyboard.press('ArrowRight');
	await expect(page.getByText('Step 2 of 3')).toBeVisible();
	await expect.poll(() => stepFontSize(page, 'Add the water.')).toBe(largest);

	// Leaving cook mode forgets it: the next visit starts at the default again.
	await page.getByRole('button', { name: 'Back to the recipe' }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await startCookMode(page);
	await expect.poll(() => stepFontSize(page, 'Mix the flour and salt.')).toBe('30px');
});

test(
	'keeps the start of a long step readable at the largest size',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const opening = 'Heat the oven to 200 degrees';
		const long = `${opening}, ${'then stir the sauce slowly while it thickens, '.repeat(8)}and serve.`;
		const recipe = await createRecipe(page, {
			...scalingRecipe(`Long ${uniqueToken()}`),
			steps: [{ text: long, references: [], times: [] }]
		});

		await page.goto(`/recipes/${recipe.slug}/cook`);
		await page.getByRole('button', { name: 'Type size' }).click();
		await page.getByRole('radio', { name: 'Double Pica' }).click();
		await page.keyboard.press('Escape');
		await expect.poll(() => stepFontSize(page, opening)).toBe('52px');

		// A centered, overflowing step would push its first line above the
		// scroll container, out of reach; it must start at the top instead.
		const step = page.getByText(opening, { exact: false });
		await expect(async () => {
			const [top, scroller] = await step.evaluate((node) => [
				node.getBoundingClientRect().top,
				node.closest('section')!.getBoundingClientRect().top
			]);
			expect(top).toBeGreaterThanOrEqual(scroller);
		}).toPass();
	}
);

test(
	'keeps a linked word and a long time inside a narrow phone at the largest size',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// A word with its quantity attached ("Bratenfond(500 ml)") is one block
		// Chromium measures without hyphenation. The step must still take the
		// column's width, not that block's, or it is clipped on both sides.
		await page.setViewportSize({ width: 360, height: 740 });
		const recipe = await createRecipe(page, {
			...scalingRecipe(`Narrow ${uniqueToken()}`),
			ingredientGroups: [
				{ name: null, ingredients: [{ quantity: 500, unit: 'ml', name: 'Bratenfond', note: null }] }
			],
			steps: [
				{
					text: 'Zwischendurch mit Bratenfond übergießen und 20 bis 25 Minuten garziehen lassen.',
					references: [{ word: 'Bratenfond', groupName: null, ingredientName: 'Bratenfond' }],
					times: [{ phrase: '20 bis 25 Minuten', seconds: 1200, maxSeconds: 1500 }]
				}
			]
		});

		await page.goto(`/recipes/${recipe.slug}/cook`);
		await page.getByRole('button', { name: 'Type size' }).click();
		await page.getByRole('radio', { name: 'Double Pica' }).click();
		await page.keyboard.press('Escape');

		const step = page.locator('section p');
		await expect(step).toContainText('(500 ml)');
		await expect.poll(() => stepFontSize(page, 'Zwischendurch')).toBe('40px');
		await expect(async () => {
			// The column is the section's content box: its padding is the gutter.
			const [stepWidth, contentWidth, columnWidth] = await step.evaluate((node) => {
				const column = node.parentElement!;
				const style = getComputedStyle(column);
				return [
					node.getBoundingClientRect().width,
					node.scrollWidth,
					column.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
				];
			});
			expect(stepWidth).toBeLessThanOrEqual(columnWidth);
			expect(contentWidth).toBeLessThanOrEqual(columnWidth);
			// The time is wider than the line here, so it wraps inside its own box.
			const [timeLeft, timeRight, columnLeft, columnRight] = await page
				.locator('[data-time]')
				.evaluate((node) => {
					const column = node.closest('p')!.getBoundingClientRect();
					const box = node.getBoundingClientRect();
					return [box.left, box.right, column.left, column.right];
				});
			expect(timeLeft).toBeGreaterThanOrEqual(columnLeft);
			expect(timeRight).toBeLessThanOrEqual(columnRight);
		}).toPass();
	}
);

test(
	'keeps long units and wide numbers inside the ingredient list on a narrow phone',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// The number has a column as wide as the widest number; the unit leads the
		// name and wraps with it, and a German compound hyphenates rather than
		// running past the card.
		await page.setViewportSize({ width: 320, height: 740 });
		const recipe = await createRecipe(page, {
			...scalingRecipe(`Units ${uniqueToken()}`),
			ingredientGroups: [
				{
					name: 'Klopse',
					ingredients: [
						{ quantity: 1, unit: 'Messerspitze', name: 'Muskatnuss', note: 'frisch gerieben' },
						{
							quantity: 1250,
							unit: 'g',
							name: 'gemischtes Hackfleisch vom Rind und Schwein',
							note: null
						},
						{ quantity: null, unit: 'Prise', name: 'Salz', note: null }
					]
				},
				{
					name: 'Sauce',
					ingredients: [
						{ quantity: 2, unit: 'Messerspitzen', name: 'Zitronenabrieb', note: null },
						{ quantity: 500, unit: 'g', name: 'Rinderhackfleischbällchen', note: null }
					]
				}
			]
		});

		await page.goto(`/recipes/${recipe.slug}`);
		await expect(ingredient(page, 'Muskatnuss')).toHaveText(
			/^\s*1\s*Messerspitze\s*Muskatnuss\s*\(frisch gerieben\)\s*$/
		);
		const rows = await page
			.getByRole('listitem')
			.filter({ has: page.getByRole('checkbox') })
			.evaluateAll((items) =>
				items.map((li) => {
					// The checkbox, then the label whose two cells (number, text) sit
					// on the row's grid through `display: contents`.
					const [tick, label] = li.children;
					const [numberCell, textCell] = label.children;
					const box = tick.getBoundingClientRect();
					// Text extents, not cell boxes: a cell keeps a clean box while its
					// text spills out of it, into the name or past the card.
					const extent = (node: Element) => {
						const range = document.createRange();
						range.selectNodeContents(node);
						return range.getBoundingClientRect();
					};
					const number = extent(numberCell);
					const text = extent(textCell);
					const firstLine = textCell.firstElementChild!.getClientRects()[0];
					const card = li.closest('ul')!.getBoundingClientRect();
					return {
						// A row without a number ("Prise Salz") has no edge to line up.
						numberRight: numberCell.textContent!.trim() ? Math.round(number.right) : null,
						clear: number.right <= text.left,
						inside: text.right <= card.right + 0.5,
						// The checkbox sits on the first line, not mid-row.
						boxOnFirstLine:
							Math.abs(box.top + box.height / 2 - (firstLine.top + firstLine.height / 2)) <= 2
					};
				})
			);
		expect(rows).toHaveLength(5);
		expect(new Set(rows.map((row) => row.numberRight).filter((right) => right !== null)).size).toBe(
			1
		);
		for (const row of rows) {
			expect(row).toMatchObject({ clear: true, inside: true, boxOnFirstLine: true });
		}
		await expect
			.poll(() => page.evaluate(() => document.documentElement.scrollWidth))
			.toBeLessThanOrEqual(320);
	}
);

test(
	'the recipe header shows servings and times in one card',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// Times as most recipes have them; the long ones come at the end.
		const timed = await createRecipe(page, {
			...scalingRecipe(`Facts ${uniqueToken()}`),
			prepMinutes: 20,
			cookMinutes: 45
		});
		const card = page.getByTestId('recipe-facts');
		const servings = card.getByRole('group', { name: 'Servings' });
		const fewer = servings.getByRole('button', { name: 'Fewer servings' });
		const more = servings.getByRole('button', { name: 'More servings' });
		const back = servings.getByRole('button', { name: 'Back to 4 servings' });
		const cook = page
			.getByRole('link', { name: /^(Start cook|Cook) mode$/ })
			.filter({ visible: true })
			.first();
		const fits = () => card.evaluate((el) => el.scrollWidth <= el.clientWidth);
		/** What must not move when "+" is tapped. */
		const frame = async () => ({
			more: await more.boundingBox(),
			card: (await card.boundingBox())!.height,
			cook: (await cook.boundingBox())!.y
		});
		/** Each cell's value and label line bottoms: the servings cell's two grid lines, a time's two spans. */
		const lines = () =>
			card.evaluate((el) =>
				[...el.firstElementChild!.children].map((cell) => {
					const value = (cell.querySelector('[aria-live]') ??
						cell.querySelector('.flex-col > :first-child'))!;
					const label = value.nextElementSibling!;
					return [value, label].map((l) => l.getBoundingClientRect().bottom);
				})
			);
		/**
		 * The gap between the reset link's hit area and each button's, walked
		 * with `elementFromPoint` along the link's middle, and each button's hit
		 * height (hits, not classes).
		 */
		const hitGaps = () =>
			servings.evaluate((group) => {
				const [minus, plus] = group.querySelectorAll<HTMLElement>(':scope > button');
				const link = group.querySelector<HTMLElement>('[aria-live] ~ * button')!;
				const r = link.getBoundingClientRect();
				const y = r.top + r.height / 2;
				const owner = (x: number) => document.elementFromPoint(x, y)?.closest('button');
				const walk = (step: number, target: HTMLElement) => {
					let x = r.left + r.width / 2;
					while (owner(x) === link) x += step;
					const edge = x;
					while (owner(x) !== target && Math.abs(x - edge) < 200) x += step;
					// A walk that never reaches the button measures nothing.
					return owner(x) === target ? Math.abs(x - edge) + 1 : NaN;
				};
				/** A button's hit height through its center: the border takes from an `::after` inset. */
				const reach = (b: HTMLElement) => {
					const q = b.getBoundingClientRect();
					const [cx, cy] = [q.left + q.width / 2, q.top + q.height / 2];
					const at = (dy: number) =>
						document.elementFromPoint(cx, cy + dy)?.closest('button') === b;
					let [up, down] = [0, 0];
					while (at(-up - 1)) up++;
					while (at(down + 1)) down++;
					return up + down + 1;
				};
				return { gaps: [walk(-1, minus), walk(1, plus)], reach: [reach(minus), reach(plus)] };
			});

		for (const width of [320, 360, 412, 600, 1280]) {
			await page.setViewportSize({ width, height: 800 });
			await page.goto(`/recipes/${timed.slug}`);
			await expect(servings.getByText('4 servings', { exact: true })).toBeVisible();
			await expect(servings.getByText('as written', { exact: true })).toBeVisible();
			await expect(back).toHaveCount(0);
			await expect.poll(fits).toBe(true);

			// One tap of "+" moves nothing: not "+", not the card, not the button under it.
			await frames(page);
			const before = await frame();
			await more.click();
			await expect(servings.getByText('5 servings', { exact: true })).toBeVisible();
			await expect(back).toHaveText('Back to 4');
			await frames(page);
			expect(await frame(), `${width}px`).toEqual(before);
			expect(await fits()).toBe(true);
			const hits = await hitGaps();
			for (const gap of hits.gaps) expect(gap, `${width}px gap`).toBeGreaterThanOrEqual(8);
			for (const reach of hits.reach) expect(reach, `${width}px reach`).toBeGreaterThanOrEqual(44);

			// From 34rem the card is one row: value lines and label lines share their baselines.
			if (width >= 600) {
				const cells = await lines();
				expect(cells).toHaveLength(3);
				for (const [value, label] of cells) {
					expect(Math.abs(value - cells[0][0]), `${width}px value`).toBeLessThanOrEqual(1);
					expect(Math.abs(label - cells[0][1]), `${width}px label`).toBeLessThanOrEqual(1);
				}
			}

			// "Back to 4" resets and hands focus to "+".
			await back.click();
			await expect(servings.getByText('4 servings', { exact: true })).toBeVisible();
			await expect(more).toBeFocused();
			await frames(page);
			expect(await frame()).toEqual(before);
		}

		// The widest value fits between the buttons on the narrowest phone.
		await page.setViewportSize({ width: 320, height: 800 });
		await page.goto(`/recipes/${timed.slug}?servings=88`);
		const value = servings.getByText('88 servings', { exact: true }).filter({ visible: true });
		await expect(value).toBeVisible();
		await expect.poll(fits).toBe(true);
		await expect(async () => {
			const [m, v, p] = [
				(await fewer.boundingBox())!,
				(await value.boundingBox())!,
				(await more.boundingBox())!
			];
			expect(v.x).toBeGreaterThanOrEqual(m.x + m.width);
			expect(v.x + v.width).toBeLessThanOrEqual(p.x);
		}).toPass();

		// At 1 the unit is singular and "−" refuses without losing focus.
		await page.goto(`/recipes/${timed.slug}?servings=1`);
		await expect(servings.getByText('1 serving', { exact: true })).toBeVisible();
		await expect(fewer).toHaveAttribute('aria-disabled', 'true');
		await fewer.focus();
		await page.keyboard.press('Enter');
		await expect(servings.getByText('1 serving', { exact: true })).toBeVisible();
		await expect(fewer).toBeFocused();
		await back.click();
		await expect(servings.getByText('4 servings', { exact: true })).toBeVisible();
		await expect(more).toBeFocused();

		// At 99 "+" refuses the same way.
		await page.goto(`/recipes/${timed.slug}?servings=99`);
		await expect(servings.getByText('99 servings', { exact: true })).toBeVisible();
		await expect(more).toHaveAttribute('aria-disabled', 'true');
		await more.focus();
		await page.keyboard.press('Enter');
		await expect(servings.getByText('99 servings', { exact: true })).toBeVisible();
		await expect(more).toBeFocused();

		// A recipe for one: the link reads "Back to 1" and is named in the singular.
		const single = await createRecipe(page, {
			...scalingRecipe(`Single ${uniqueToken()}`),
			servings: 1
		});
		await page.goto(`/recipes/${single.slug}?servings=2`);
		const backToOne = servings.getByRole('button', { name: 'Back to 1 serving', exact: true });
		await expect(backToOne).toHaveText('Back to 1');
		await backToOne.click();
		await expect(servings.getByText('1 serving', { exact: true })).toBeVisible();

		// Long times ("1 hr 30 min") break between hours and minutes where the
		// row is tight, and nothing spills out of the card.
		const long = await createRecipe(page, {
			...scalingRecipe(`Long ${uniqueToken()}`),
			prepMinutes: 90,
			cookMinutes: 150
		});
		for (const width of [320, 360, 600]) {
			await page.setViewportSize({ width, height: 800 });
			await page.goto(`/recipes/${long.slug}?servings=88`);
			await expect(card.getByText('Cook time', { exact: true })).toBeVisible();
			await expect.poll(fits, { message: `${width}px` }).toBe(true);
		}

		// A desktop with no times: the servings fill the card's row alone.
		await page.setViewportSize({ width: 1280, height: 900 });
		const bare = await createRecipe(page, scalingRecipe(`Bare ${uniqueToken()}`));
		await page.goto(`/recipes/${bare.slug}`);
		await expect(servings).toBeVisible();
		await expect(card.getByText('Prep time', { exact: true })).toHaveCount(0);
		await expect(async () => {
			const [row, cell] = await card.evaluate((el) =>
				[el.firstElementChild!, el.firstElementChild!.firstElementChild!].map(
					(e) => e.getBoundingClientRect().width
				)
			);
			near(row, cell, 'servings cell');
		}).toPass();
	}
);

/** Side-by-side empty cards end on one line, whatever their copy's length. */
type Box = { x: number; y: number; width: number; height: number };
function expectLevelBottoms(b: Box, n: Box, where: string) {
	const [bEnd, nEnd] = [b.y + b.height, n.y + n.height];
	expect(Math.abs(bEnd - nEnd), `${where} empty bottoms: ${bEnd} vs ${nEnd}`).toBeLessThanOrEqual(
		1
	);
}

// From 840px the page is one grid: the photo shares its edges with the
// ingredients, the facts card with the method, and from lg the photo ends
// level with the card. Below lg the head spans both columns over a photo band.
test(
	'the recipe page sets its parts on shared column edges',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const photo = await createRecipe(page, {
			...scalingRecipe(`Grid ${uniqueToken()}`),
			prepMinutes: 20,
			cookMinutes: 45
		});
		await uploadImage(page, photo.id, tinyPng([200, 120, 40], 320, 240));
		await uploadImage(page, photo.id, tinyPng([40, 120, 200], 320, 240));
		const open = async (slug: string, width: number, height = 900, photos = true) => {
			await page.setViewportSize({ width, height });
			await page.goto(`/recipes/${slug}`);
			await expect(page.getByTestId('recipe-facts')).toBeVisible();
			if (photos && width >= 1024)
				await expect(page.locator('button[data-cover] img')).toBeVisible();
			return recipeEdges(page);
		};

		for (const width of [1024, 1280]) {
			const e = await open(photo.slug, width);
			const [cover, card, ing, method] = [e.cover!, e.card!, e.ingredients!, e.method!];
			near(cover.left, ing.left, `${width}px cover left`);
			near(cover.right, ing.right, `${width}px cover right`);
			near(card.left, method.left, `${width}px card left`);
			near(card.right, method.right, `${width}px card right`);
			near(cover.bottom, card.bottom, `${width}px cover bottom`);
			expect(e.band, `${width}px band`).toBe(false);
			expect(e.scrollWidth, `${width}px`).toBeLessThanOrEqual(width);
		}

		// A head taller than a 4:3 photo stretches the photo down to the card,
		// up to 2:3 and no further. The description folds to four lines from lg,
		// so the title's second line makes the head tall.
		const words = (n: number) =>
			Array.from({ length: n }, () => 'A slow braise, then a bright sauce.').join(' ');
		const tall = await createRecipe(page, {
			...scalingRecipe(`Tall braised short ribs with gremolata ${uniqueToken()}`),
			description: words(20),
			tags: ['braise', 'sunday', 'family', 'winter'],
			prepMinutes: 20,
			cookMinutes: 45
		});
		const taller = await createRecipe(page, {
			...scalingRecipe(`Taller ${uniqueToken()}`),
			description: words(50)
		});
		for (const recipe of [tall, taller]) {
			await uploadImage(page, recipe.id, tinyPng([200, 120, 40], 320, 240));
			await uploadImage(page, recipe.id, tinyPng([40, 120, 200], 320, 240));
		}
		for (const width of [1024, 1280]) {
			const e = await open(tall.slug, width);
			const [w, h] = [e.photo!.right - e.photo!.left, e.photo!.bottom - e.photo!.top];
			expect(h, `${width}px stretched`).toBeGreaterThan(0.75 * w + 8);
			near(e.cover!.bottom, e.card!.bottom, `${width}px stretched bottom`);
			expect(h, `${width}px under the cap`).toBeLessThanOrEqual(1.5 * w + 1);

			// Folded, a long description keeps the head short; unfolded, it
			// outgrows the photo's cap.
			await open(taller.slug, width);
			await page.getByRole('button', { name: 'Show more' }).click();
			await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible();
			const capped = await recipeEdges(page);
			const cw = capped.photo!.right - capped.photo!.left;
			near(capped.photo!.bottom - capped.photo!.top, 1.5 * cw, `${width}px capped`);
			expect(capped.cover!.bottom, `${width}px capped bottom`).toBeLessThan(capped.card!.bottom);
		}

		// A laptop screen shows where the ingredients begin.
		expect((await open(photo.slug, 1024, 768)).ingredients!.top).toBeLessThan(700);

		// Below lg the photo is the band on top and the card spans the content.
		const tablet = await open(photo.slug, 900);
		expect(tablet.band).toBe(true);
		expect(tablet.cover).toBeNull();
		near(tablet.card!.left, tablet.ingredients!.left, '900px card left');
		near(tablet.card!.right, tablet.method!.right, '900px card right');
		expect(tablet.scrollWidth).toBeLessThanOrEqual(900);

		// Without photos the drawn cover stands in: the head keeps two columns.
		const bare = await createRecipe(page, scalingRecipe(`Bare grid ${uniqueToken()}`));
		const wide = await open(bare.slug, 1280, 900, false);
		expect(wide.band).toBe(false);
		near(wide.cover!.left, wide.ingredients!.left, 'bare cover left');
		near(wide.cover!.right, wide.ingredients!.right, 'bare cover right');
		// The servings alone, without times or a plan, hug their content.
		near(wide.card!.left, wide.method!.left, 'bare card left');
		expect(wide.card!.right, 'bare card hugs').toBeLessThan(wide.method!.right - 100);
		// Below lg the drawn cover is the band on top, as a photo is.
		expect((await open(bare.slug, 900, 900, false)).band).toBe(true);

		// A head taller than the 4:3 cover stretches the grid row; "Add a photo"
		// still sits in the drawing's corner, not under it.
		const towering = await createRecipe(page, {
			...scalingRecipe(
				`A rather long title for a tall head ${uniqueToken()} that takes three lines`
			),
			description:
				'A description long enough to push the facts card below the drawn cover. '.repeat(4),
			prepMinutes: 20,
			cookMinutes: 40
		});
		const high = await open(towering.slug, 1280, 900, false);
		expect(high.card!.bottom, 'head taller than cover').toBeGreaterThan(high.cover!.bottom);
		const add = (await page
			.getByRole('link', { name: 'Add a photo' })
			.locator('visible=true')
			.boundingBox())!;
		expect(add.y + add.height, 'add-photo inside the drawn cover').toBeLessThanOrEqual(
			high.cover!.bottom
		);

		// A recipe with only its title: the drawn cover spans the empty
		// ingredients card's column, and both empty cards start and end on one line.
		const sparse = await createRecipe(page, {
			...scalingRecipe(`Sparse grid ${uniqueToken()}`),
			ingredientGroups: [{ name: null, ingredients: [] }],
			steps: []
		});
		const basket = page.locator('[data-empty-list="basket"]');
		const note = page.locator('[data-empty-list="note"]');
		for (const width of [900, 1280]) {
			await page.setViewportSize({ width, height: 900 });
			await page.goto(`/recipes/${sparse.slug}`);
			await expect(basket).toBeVisible();
			const [b, n] = [(await basket.boundingBox())!, (await note.boundingBox())!];
			expect(Math.abs(b.y - n.y), `${width}px empty tops: ${b.y} vs ${n.y}`).toBeLessThanOrEqual(1);
			expectLevelBottoms(b, n, `${width}px`);
			if (width >= 1024) {
				const e = await recipeEdges(page);
				near(e.cover!.left, b.x, `${width}px drawn cover left`);
				near(e.cover!.right, b.x + b.width, `${width}px drawn cover right`);
			}
		}

		// German's steps hint and reader line take two lines where the
		// ingredients ones take one: side by side, the cards still end level.
		const locked = await createRecipe(page, {
			...scalingRecipe(`Gesperrt ${uniqueToken()}`),
			ingredientGroups: [{ name: null, ingredients: [] }],
			steps: [],
			editPolicy: 'locked'
		});
		const german = `de${uniqueToken()}`.slice(0, 20);
		await createUser(page, { username: german, role: 'user', locale: 'de' });
		await page.context().clearCookies();
		await login(page, german);
		const deSparse = await createRecipe(page, {
			...scalingRecipe(`Karg ${uniqueToken()}`),
			ingredientGroups: [{ name: null, ingredients: [] }],
			steps: []
		});
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`/recipes/${deSparse.slug}`);
		await expect(basket).toContainText('Noch keine Zutaten');
		expectLevelBottoms((await basket.boundingBox())!, (await note.boundingBox())!, 'de 1280px');
		// The reader's lines too.
		await page.goto(`/recipes/${locked.slug}`);
		await expect(basket).toContainText('Die Zutaten sind noch nicht eingetragen.');
		expectLevelBottoms((await basket.boundingBox())!, (await note.boundingBox())!, 'de reader');
	}
);

test(
	'exactly one drawn cover is rendered per width',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const bare = await createRecipe(page, scalingRecipe(`One cover ${uniqueToken()}`));
		for (const width of [390, 900, 1280]) {
			await page.setViewportSize({ width, height: 900 });
			await page.goto(`/recipes/${bare.slug}`);
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
			const rendered = await page.evaluate(
				() =>
					[...document.querySelectorAll('[data-cover]')].filter((el) => {
						const box = el.getBoundingClientRect();
						return box.width > 0 && box.height > 0;
					}).length
			);
			expect(rendered, `${width}px`).toBe(1);
		}
	}
);

// The list steps a neutral drawing past its neighbors'; opened from the
// list, the cover draws the card's drawing, so the glide joins the two.
test(
	'a recipe opened from the list draws the card’s drawing',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// A search for one token keeps other workers' recipes out of the list. A
		// neutral drawing steps on past the last three cards' drawings, so recipes
		// are added (through the API, no page load) until the list the overview
		// will draw, in its own order, holds a stepped card; then the page loads once.
		const token = uniqueToken();
		const own = (recipe: RecipeCard) =>
			coverMotifs([{ ...recipe, coverImageId: null }]).get(recipe.id);
		let stepped: RecipeCard | undefined;
		let card: string | undefined;
		for (let i = 0; i < 15 && !stepped; i++) {
			await createRecipe(page, scalingRecipe(`Neutral ${token} ${i}`));
			const res = await page.request.get(`/api/v1/recipes?q=${token}`);
			const { items } = (await res.json()) as RecipePage;
			const listed = coverMotifs(items);
			stepped = items.find((recipe) => listed.get(recipe.id) !== own(recipe));
			card = stepped && listed.get(stepped.id);
		}
		expect(stepped, 'a card whose list motif was stepped').toBeTruthy();
		await page.goto(`/?q=${token}`);
		await expect(page.locator(`[data-card="${stepped!.id}"] svg[data-motif]`)).toHaveAttribute(
			'data-motif',
			card!
		);
		await page.locator(`[data-card="${stepped!.id}"] a`).first().click();
		await expect(page.getByRole('heading', { level: 1, name: stepped!.title })).toBeVisible();
		// The phone's band or the desktop column: whichever cover is rendered.
		await expect(
			page.locator('[data-cover] svg[data-motif]').filter({ visible: true })
		).toHaveAttribute('data-motif', card!);
	}
);

test(
	'cook mode without steps returns to the recipe',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await createRecipe(page, {
			...scalingRecipe(`No steps ${uniqueToken()}`),
			steps: []
		});
		// From a prior page, so Back can show whether the redirect left a loop behind.
		await page.goto('/');
		await page.goto(`/recipes/${recipe.slug}/cook?step=1`);
		await expect(page).toHaveURL(new RegExp(`/recipes/${recipe.slug}$`));
		await expect(page.getByRole('heading', { level: 1, name: recipe.title })).toBeVisible();
		await page.goBack();
		await expect(page).toHaveURL(/\/$/);
	}
);

test(
	'cook mode without ingredients has no ingredient sheet',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const toggle = page.getByRole('button', { name: /^Ingredients/ });
		// The same locator finds the toggle when there are ingredients.
		const full = await createRecipe(page, scalingRecipe(`With ingredients ${uniqueToken()}`));
		await page.goto(`/recipes/${full.slug}/cook?step=1`);
		await expect(page.getByText('Mix the flour and salt.')).toBeVisible();
		await expect(toggle).toHaveCount(1);
		const recipe = await createRecipe(page, {
			...scalingRecipe(`No ingredients ${uniqueToken()}`),
			ingredientGroups: [{ name: null, ingredients: [] }]
		});
		await page.goto(`/recipes/${recipe.slug}/cook?step=1`);
		await expect(page.getByText('Mix the flour and salt.')).toBeVisible();
		await expect(toggle).toHaveCount(0);
	}
);

test('a named empty group reads as no ingredients', { tag: '@desktop-only' }, async ({ page }) => {
	const recipe = await createRecipe(page, {
		...scalingRecipe(`Named empty ${uniqueToken()}`),
		ingredientGroups: [{ name: 'Teig', ingredients: [] }]
	});
	await page.goto(`/recipes/${recipe.slug}`);
	await expect(page.locator('[data-empty-list="basket"]')).toBeVisible();
	await expect(page.getByRole('heading', { level: 3, name: 'Teig' })).toHaveCount(0);
});

// From lg a long description folds to four lines, so the head beside the
// photo ends level with it; "Show more" unfolds it. Phones show it whole.
test(
	'a long description folds on desktop and unfolds on request',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const long = await createRecipe(page, {
			...scalingRecipe(`Fold ${uniqueToken()}`),
			description: Array.from({ length: 22 }, () => 'A slow braise, then a bright sauce.').join(' ')
		});
		await uploadImage(page, long.id, tinyPng([200, 120, 40], 320, 240));
		const short = await createRecipe(page, {
			...scalingRecipe(`Unfolded ${uniqueToken()}`),
			description: 'A quick one.'
		});
		const text = page.getByText('A slow braise', { exact: false });
		const more = page.getByRole('button', { name: 'Show more' });
		/** The description's height and line height, and how tall its whole text is. */
		const lines = () =>
			text.evaluate((el) => ({
				height: el.getBoundingClientRect().height,
				line: parseFloat(getComputedStyle(el).lineHeight),
				full: el.scrollHeight
			}));

		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`/recipes/${long.slug}`);
		await expect(page.locator('button[data-cover] img')).toBeVisible();
		await expect(more).toBeVisible();
		await expect(async () => {
			const folded = await lines();
			near(folded.height, 4 * folded.line, 'folded height');
			expect(folded.full).toBeGreaterThan(folded.height + folded.line);
			const edges = await recipeEdges(page);
			near(edges.cover!.bottom, edges.card!.bottom, 'folded cover bottom');
		}).toPass();
		await expect(more).toHaveAttribute('aria-expanded', 'false');
		await expect(more).toHaveAttribute('aria-controls', (await text.getAttribute('id'))!);

		await more.click();
		const less = page.getByRole('button', { name: 'Show less' });
		await expect(less).toHaveAttribute('aria-expanded', 'true');
		await expect(async () => {
			const open = await lines();
			expect(Math.abs(open.height - open.full)).toBeLessThanOrEqual(1);
			expect(open.height).toBeGreaterThan(4 * open.line + 2);
		}).toPass();

		await page.goto(`/recipes/${short.slug}`);
		await expect(page.getByText('A quick one.')).toBeVisible();
		await expect(page.getByRole('button', { name: /^Show (more|less)$/ })).toHaveCount(0);

		// A phone stacks the head, so nothing folds.
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/recipes/${long.slug}`);
		await expect(text).toBeVisible();
		await expect(async () => {
			const phone = await lines();
			expect(Math.abs(phone.height - phone.full)).toBeLessThanOrEqual(1);
			expect(phone.height).toBeGreaterThan(4 * phone.line + 2);
		}).toPass();
		await expect(more).toBeHidden();
	}
);

// On a phone the photo runs full-bleed and stays put while the page slides
// over it as a sheet; from md it sits in the gutter as a rounded band.
test(
	'the recipe photo runs full-bleed under a sheet on phones',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const photo = await createRecipe(page, scalingRecipe(`Sheet ${uniqueToken()}`));
		await uploadImage(page, photo.id, tinyPng([200, 120, 40], 320, 240));
		await uploadImage(page, photo.id, tinyPng([40, 120, 200], 320, 240));
		const bare = await createRecipe(page, scalingRecipe(`Sheet bare ${uniqueToken()}`));
		const band = page.locator('[data-recipe-band]');
		/** The band, its dots, the grid after it and the back button, scrolled to `y`. */
		const measure = (y: number) =>
			band.evaluate((el, y) => {
				window.scrollTo(0, y);
				const box = (e: Element | null | undefined) => {
					if (!e) return null;
					const { left, right, top, bottom } = e.getBoundingClientRect();
					return { left, right, top, bottom };
				};
				const back = [...document.querySelectorAll('button, a')].find(
					(b) => b.getAttribute('aria-label') === 'Back' && (b as HTMLElement).offsetParent
				);
				const sheet = el.nextElementSibling!;
				const style = getComputedStyle(el);
				const scroller = el.querySelector('[data-cover]');
				const slides = scroller ? [...scroller.children] : [];
				const img = el.querySelector('img');
				const right = el.getBoundingClientRect().right;
				const middle = (el.getBoundingClientRect().top + sheet.getBoundingClientRect().top) / 2;
				return {
					next: box(slides[1]),
					// What a tap at the photo's right edge lands on.
					edgeSlide: slides.findIndex((s) =>
						s.contains(document.elementFromPoint(right - 3, middle))
					),
					scrollWidth: scroller?.scrollWidth ?? 0,
					zoom: img ? getComputedStyle(img).animationName : null,
					band: box(el)!,
					dots: box(el.querySelector('.absolute[aria-hidden="true"]')),
					drawing: box(el.querySelector('svg[data-motif]')),
					sheet: box(sheet)!,
					ground: getComputedStyle(sheet).backgroundColor,
					back: box(back),
					radius: style.borderTopLeftRadius,
					position: style.position,
					// The page's own width: a desktop browser's classic scrollbar takes
					// some, which a phone overlays.
					width: document.querySelector('main')!.getBoundingClientRect().right
				};
			}, y);

		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/recipes/${photo.slug}`);
		await expect(page.locator('[data-recipe-band] img').first()).toBeVisible();
		/** Measures at `y` until `check` holds: the layout settles on its own frames. */
		const settledAt = async (y: number, check: (m: Measure) => void) => {
			let m: Measure | undefined;
			await expect(async () => check((m = await measure(y)))).toPass();
			return m!;
		};
		type Measure = Awaited<ReturnType<typeof measure>>;

		const top = await settledAt(0, (top) => {
			near(top.band.left, 0, 'band left');
			near(top.band.right, top.width, 'band right');
			near(top.band.top, 0, 'band top');
			near(top.back!.left - top.band.left, 20, 'back left');
			near(top.back!.top - top.band.top, 20, 'back top');
			near(top.dots!.left - top.band.left, 20, 'dots left');
			near(top.band.bottom - top.dots!.bottom, 44, 'dots bottom');
			near(top.sheet.top, top.band.bottom - 24, 'sheet overlap');
			near(top.sheet.left, 0, 'sheet left');
			near(top.sheet.right, top.width, 'sheet right');
			// An opaque ground: `rgb(…)`, never `rgba(…, 0)`.
			expect(top.ground).toMatch(/^rgb\(/);
		});

		await settledAt(200, (scrolled) => {
			near(scrolled.band.top, 0, 'band stays');
			near(scrolled.sheet.top, top.sheet.top - 200, 'sheet slides up');
			// The photo stays in its slide: the next one starts at the edge,
			// a tap there opens the photo in view, and the carousel grows no wider.
			near(scrolled.next!.left, scrolled.width, 'next slide');
			expect(scrolled.edgeSlide).toBe(0);
			expect(scrolled.scrollWidth).toBe(top.scrollWidth);
			// The photo dims as the page slides over it; under the reduced
			// motion every project but `motion` runs, it does not zoom.
			expect(scrolled.zoom).toBe('sheet-dim');
		});

		// The bar over the photo fills in once the sheet's edge reaches it.
		const bar = page.locator('[data-covers-top="4"]');
		const filled = () => bar.evaluate((el) => getComputedStyle(el).pointerEvents !== 'none');
		/** Scrolls to `y` and waits until the page has taken the scroll in. */
		const scrollTo = async (y: number) => {
			await page.evaluate((y) => window.scrollTo(0, y), y);
			await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
		};
		/** Short of the edge the bar stays clear: read once the scroll has had its frames. */
		const clearAt = async (y: number) => {
			await scrollTo(y);
			await frames(page);
			expect(await filled(), `clear at ${y}`).toBe(false);
		};
		const filledAt = async (y: number) => {
			await scrollTo(y);
			await expect.poll(filled, { message: `filled at ${y}` }).toBe(true);
		};
		await clearAt(240);
		await filledAt(270);

		// Without a photo the drawing sits in what the sheet leaves, clear of
		// the top bar's buttons.
		await page.goto(`/recipes/${bare.slug}`);
		await settledAt(0, (empty) => {
			expect(empty.drawing!.top, 'drawing under the bar').toBeGreaterThan(empty.back!.bottom);
			expect(empty.drawing!.bottom, 'drawing over the sheet').toBeLessThan(empty.sheet.top);
		});

		// From md the band sits in the gutter, rounded, and scrolls with the page.
		await page.setViewportSize({ width: 900, height: 900 });
		await page.goto(`/recipes/${photo.slug}`);
		await expect(page.locator('[data-recipe-band] img').first()).toBeVisible();
		await settledAt(0, (tablet) => {
			expect(tablet.band.left).toBeGreaterThan(0);
			expect(tablet.band.right).toBeLessThan(900);
			expect(tablet.radius).toBe('24px');
			expect(tablet.position).toBe('static');
			expect(tablet.zoom).toBe('none');
		});

		// At 200% text the sheet's overlap and the bar double while the photo
		// keeps its height: the bar still fills just as the sheet's edge reaches it.
		await page.addInitScript(() =>
			document.addEventListener('DOMContentLoaded', () => {
				const style = document.createElement('style');
				style.textContent = 'html { font-size: 200% !important }';
				document.head.append(style);
			})
		);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/recipes/${photo.slug}`);
		await expect(page.locator('[data-recipe-band] img').first()).toBeVisible();
		// The sheet's overlap doubles to 48px: the sheet starts 24px further up.
		const edge =
			(await settledAt(0, (m) => near(m.sheet.top, m.band.bottom - 48, 'overlap'))).sheet.top -
			2 * 64;
		await clearAt(edge - 10);
		await filledAt(edge + 10);
	}
);

// The photo zooms as the sheet slides over it only with motion on, so only
// there can it spill out of its slide into the next one.
test.describe('with motion', () => {
	test.use({ reducedMotion: 'no-preference' });

	test('the zoomed recipe photo stays in its slide', { tag: '@desktop-only' }, async ({ page }) => {
		const photo = await createRecipe(page, scalingRecipe(`Zoom ${uniqueToken()}`));
		await uploadImage(page, photo.id, tinyPng([200, 120, 40], 320, 240));
		await uploadImage(page, photo.id, tinyPng([40, 120, 200], 320, 240));
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/recipes/${photo.slug}`);
		const band = page.locator('[data-recipe-band]');
		await expect(band.locator('img').first()).toBeVisible();
		const measure = () =>
			band.evaluate((el) => {
				const slides = [...el.querySelector('[data-cover]')!.children];
				const img = el.querySelector('img')!;
				const right = el.getBoundingClientRect().right;
				const middle =
					(el.getBoundingClientRect().top + el.nextElementSibling!.getBoundingClientRect().top) / 2;
				return {
					scale: new DOMMatrix(getComputedStyle(img).transform).a,
					next: slides[1].getBoundingClientRect().left,
					// What a tap at the photo's right edge lands on.
					edgeSlide: slides.findIndex((s) =>
						s.contains(document.elementFromPoint(right - 3, middle))
					),
					scrollWidth: el.querySelector('[data-cover]')!.scrollWidth,
					width: document.querySelector('main')!.getBoundingClientRect().right
				};
			});
		const top = await measure();
		await page.evaluate(() => window.scrollTo(0, 200));
		await expect.poll(() => page.evaluate(() => scrollY)).toBe(200);
		// The scroll-driven zoom has taken the scroll in: 200 of its 320px.
		await expect.poll(async () => (await measure()).scale).toBeGreaterThan(1.04);
		const zoomed = await measure();
		near(zoomed.next, zoomed.width, 'next slide');
		expect(zoomed.edgeSlide).toBe(0);
		expect(zoomed.scrollWidth).toBe(top.scrollWidth);
	});
});

// German's unit is the longest the card holds: "88 Portionen" still fits
// between the buttons on a 320px phone.
test(
	'the widest German servings fit the card on a narrow phone',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const username = `portionen${uniqueToken()}`;
		await createUser(page, { username, role: 'user', locale: 'de' });
		await page.context().clearCookies();
		await login(page, username);
		const recipe = await createRecipe(page, scalingRecipe(`Portionen ${uniqueToken()}`));
		await page.setViewportSize({ width: 320, height: 800 });
		await page.goto(`/recipes/${recipe.slug}?servings=88`);
		const card = page.getByTestId('recipe-facts');
		const servings = card.getByRole('group', { name: 'Portionen' });
		const value = servings.getByText('88 Portionen', { exact: true }).filter({ visible: true });
		await expect(value).toBeVisible();
		await expect(servings.getByRole('button', { name: 'Zurück zu 4 Portionen' })).toHaveText(
			'Zurück zu 4'
		);
		await expect.poll(() => card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		await expect(async () => {
			const [m, v, p] = [
				(await servings.getByRole('button', { name: 'Weniger Portionen' }).boundingBox())!,
				(await value.boundingBox())!,
				(await servings.getByRole('button', { name: 'Mehr Portionen' }).boundingBox())!
			];
			expect(v.x).toBeGreaterThanOrEqual(m.x + m.width);
			expect(v.x + v.width).toBeLessThanOrEqual(p.x);
		}).toPass();
	}
);
