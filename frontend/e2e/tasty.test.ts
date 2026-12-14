import { expect, test, type Page } from '@playwright/test';
import {
	cards,
	createRecipe,
	createUser,
	frames,
	loadFixture,
	login,
	switchTo,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';

/** Marks a recipe tasty through the API, as whoever `page` is signed in as. */
async function markTasty(page: Page, recipeId: string) {
	const response = await page.request.put(`/api/v1/recipes/${recipeId}/tasty`);
	expect(response.status(), await response.text()).toBe(204);
}

test('a member marks somebody else’s recipe tasty and everyone sees it', async ({
	page,
	isMobile
}) => {
	const token = uniqueToken();
	const mara = `mara${token}`.slice(0, 20);

	await login(page);
	await createUser(page, { username: mara, role: 'user' });
	const recipe = await createRecipe(page, { ...loadFixture(1), title: `Tasty ${token}` });

	// The author has nothing to press, on the card or on the recipe page.
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveText([`Tasty ${token}`]);
	await expect(page.getByRole('button', { name: 'Tasty', exact: true })).toHaveCount(0);
	await page.goto(`/recipes/${recipe.slug}`);
	await expect(
		page.getByRole('button', { name: 'Favorite', exact: true, pressed: false })
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'Tasty', exact: true })).toHaveCount(0);

	await switchTo(page, mara);
	await page.goto(`/recipes/${recipe.slug}`);
	await page.getByRole('button', { name: 'Tasty', exact: true, pressed: false }).click();
	await expect(
		page.getByRole('button', { name: 'Tasty', exact: true, pressed: true })
	).toBeVisible();
	await expect(page.getByRole('button', { name: `Tasty for: ${mara}` })).toBeVisible();

	await page.reload();
	await expect(
		page.getByRole('button', { name: 'Tasty', exact: true, pressed: true })
	).toBeVisible();

	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveText([`Tasty ${token}`]);
	if (isMobile) {
		// A phone card shows the count and nothing to press.
		await expect(page.getByRole('button', { name: /tasty/i })).toHaveCount(0);
		await expect(
			page.getByRole('main').getByText('1 person finds this tasty').filter({ visible: true })
		).toHaveCount(1);
	} else {
		const heart = page.getByRole('button', { name: 'Tasty', exact: true, pressed: true });
		await heart.click();
		await expect(
			page.getByRole('button', { name: 'Tasty', exact: true, pressed: false })
		).toBeVisible();
		// The heart sits over the card's link and must not open the recipe.
		await expect(page).toHaveURL(`/?q=${token}`);
	}

	// The author sees the count too: on a phone mara's mark stands, on the
	// desktop it was taken back.
	await switchTo(page, 'admin');
	await page.goto(`/recipes/${recipe.slug}`);
	await expect(
		page.getByRole('button', { name: 'Favorite', exact: true, pressed: false })
	).toBeVisible();
	if (isMobile) {
		await expect(page.getByRole('button', { name: `Tasty for: ${mara}` })).toBeVisible();
	}
	await frames(page);
	await expect(page.getByRole('button', { name: 'Tasty', exact: true })).toHaveCount(0);
	if (!isMobile) {
		await expect(page.getByRole('button', { name: /^Tasty for/ })).toHaveCount(0);
	}
});

// The desktop card has a button there.
test(
	'a tap on the count of a phone card opens the recipe',
	{ tag: '@mobile-only' },
	async ({ page, browser }) => {
		const token = uniqueToken();
		const jo = `jo${token}`.slice(0, 20);

		await login(page);
		await createUser(page, { username: jo, role: 'user' });
		const recipe = await createRecipe(page, { ...loadFixture(2), title: `Count ${token}` });

		// Marked through the API as jo, from a context of its own, so this page
		// stays signed in as the author.
		const other = await browser.newContext();
		const joPage = await other.newPage();
		await login(joPage, jo);
		await markTasty(joPage, recipe.id);
		await other.close();

		await page.goto(`/?q=${token}`);
		await expect(cards(page)).toHaveText([`Count ${token}`]);
		// A real tap at the mark's center, not a click on the mark: the mark
		// lets taps through, so the card's link under it is what takes it.
		const mark = page
			.getByRole('main')
			.getByTitle('1 person finds this tasty')
			.filter({ visible: true });
		await expect(mark).toBeVisible();
		// eslint-disable-next-line no-restricted-syntax -- the mark lets taps through; force taps its center
		await mark.tap({ force: true });
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	}
);

test(
	'sorts the overview by the most tasty marks',
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		const token = uniqueToken();
		const users = [`ann${token}`.slice(0, 20), `bo${token}`.slice(0, 20)];

		await login(page);
		for (const username of users) {
			await createUser(page, { username, role: 'user' });
		}
		const once = await createRecipe(page, { ...loadFixture(1), title: `Once ${token}` });
		const twice = await createRecipe(page, { ...loadFixture(2), title: `Twice ${token}` });
		await createRecipe(page, { ...loadFixture(3), title: `Never ${token}` });

		for (const [index, username] of users.entries()) {
			const context = await browser.newContext();
			const other = await context.newPage();
			await login(other, username);
			await markTasty(other, twice.id);
			if (index === 0) {
				await markTasty(other, once.id);
			}
			await context.close();
		}

		await page.goto(`/?q=${token}`);
		await page.getByRole('button', { name: 'Sort by' }).click();
		await page.getByRole('option', { name: 'Tastiest' }).click();

		await expect(page).toHaveURL(/sort=tasty/);
		await expect(cards(page)).toHaveText([`Twice ${token}`, `Once ${token}`, `Never ${token}`]);
	}
);

/** Where the tasty mark and the star sit on a card: their tops, heights,
 * and each one's inset from its own side. */
async function corners(page: Page, title: string) {
	return page.getByRole('article', { name: title }).evaluate((card) => {
		const c = card.getBoundingClientRect();
		const mark = [...card.querySelectorAll<HTMLElement>('[title$="finds this tasty"]')]
			.find((el) => el.checkVisibility())!
			.getBoundingClientRect();
		const star = card.querySelector('button[aria-label="Favorite"]')!.getBoundingClientRect();
		return {
			tops: [mark.top - c.top, star.top - c.top],
			heights: [mark.height, star.height],
			insets: [mark.left - c.left, c.right - star.right]
		};
	});
}

// The author circle closes the bottom-right corner as the star opens the
// top-right one: the same diameter, as far in from the side and the foot as
// the star is from the side and the top - on a photo card, a text card and a
// card without facts, whose circle hangs on its last line, at every width.
// The set takes three sizes with the card (24px on a phone's two columns,
// 30px on the desktop's small and medium cards, 36px on its large ones and a
// phone's single column), each concentric with the card's corner. The tasty
// mark mirrors the star in the opposite top corner: same top, same height,
// same inset, on both sides of md, where the card's look changes. The sweep
// covers the phone widths itself.
test(
	'the author circle mirrors the star down the right edge',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		await login(page);
		const photo = await createRecipe(page, { ...loadFixture(3), title: `Photo ${token}` });
		await uploadImage(page, photo.id, tinyPng([200, 120, 40], 400, 300));
		await createRecipe(page, { ...loadFixture(3), title: `Text ${token}` });
		const bare = { ...loadFixture(2), prepMinutes: null, cookMinutes: null, tags: [] };
		await createRecipe(page, { ...bare, title: `Bare ${token}` });
		await createRecipe(page, { ...bare, title: `Bare plain ${token}`, description: '' });
		// Edited by somebody else: two circles, the editor's overlapping the author's.
		const pair = await createRecipe(page, { ...loadFixture(3), title: `Pair ${token}` });
		await uploadImage(page, pair.id, tinyPng([90, 140, 60], 300, 400));
		const kim = `kim${token}`.slice(0, 20);
		await createUser(page, { username: kim, role: 'user' });
		await switchTo(page, kim);
		await markTasty(page, photo.id);
		await page.goto(`/recipes/${pair.slug}/edit`);
		await page.getByRole('textbox', { name: 'Title', exact: true }).fill(`Pair ${token} new`);
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(page).toHaveURL(`/recipes/${pair.slug}`);

		await page.goto(`/?q=${token}`);
		await expect(cards(page)).toHaveCount(5);
		// Both sides of each fold: a 320px phone's narrow cards, md, and the
		// large size on both sides of md (the desktop's large, a phone's one column).
		const sweep: [number, string | null, string | null, number][] = [
			[320, null, null, 24],
			[360, null, null, 24],
			[767, null, null, 24],
			[768, null, null, 30],
			[1280, null, null, 30],
			[768, 'large', null, 36],
			[1280, 'large', null, 36],
			[360, null, '1', 36],
			[767, null, '1', 36]
		];
		for (const [width, size, columns, diameter] of sweep) {
			if (size || columns) {
				await page.evaluate(
					([s, c]) => {
						localStorage.setItem('rezepte-card-size', s ?? 'medium');
						localStorage.setItem('rezepte-phone-columns', c ?? '2');
					},
					[size, columns]
				);
				await page.reload();
			}
			await page.setViewportSize({ width, height: 900 });
			for (const title of [
				`Photo ${token}`,
				`Text ${token}`,
				`Bare ${token}`,
				`Bare plain ${token}`,
				`Pair ${token} new`
			]) {
				const at = `${title} at ${width}px${size ? `, ${size}` : ''}${columns ? ', one column' : ''}`;
				// The card settles over a frame or two after a resize: the tags
				// line comes or goes, and the marks follow it.
				if (title === `Photo ${token}`) {
					await test.step(`the tasty mark mirrors the star across the top corners, ${at}`, () =>
						expect(async () => {
							const { tops, heights, insets } = await corners(page, title);
							expect(heights[0], `tasty mark height, ${at}`).toBeCloseTo(diameter, 0);
							expect(heights[1], `tasty mark height, ${at}`).toBeCloseTo(diameter, 0);
							expect(tops[0], `tasty mark top, ${at}`).toBeCloseTo(tops[1], 0);
							expect(insets[0], `tasty mark inset, ${at}`).toBeCloseTo(insets[1], 0);
						}).toPass());
				}
				await expect(async () => {
					const m = await page.getByRole('article', { name: title }).evaluate((card) => {
						const c = card.getBoundingClientRect();
						const star = card
							.querySelector('button[aria-label="Favorite"]')!
							.getBoundingClientRect();
						const marks = card.querySelector('[data-marks] button')!;
						const circle = marks.firstElementChild!.getBoundingClientRect();
						const row = marks.getBoundingClientRect();
						return {
							radius: parseFloat(getComputedStyle(card).borderTopRightRadius),
							sizes: [circle.width, circle.height, star.height],
							sides: [c.right - row.right, c.right - star.right],
							ends: [c.bottom - row.bottom, star.top - c.top]
						};
					});
					expect(m.sizes[0], `diameter, ${at}`).toBeCloseTo(m.sizes[2], 0);
					expect(m.sizes[1], `diameter, ${at}`).toBeCloseTo(m.sizes[2], 0);
					expect(m.sides[0], `side, ${at}`).toBeCloseTo(m.sides[1], 0);
					expect(m.ends[0], `foot, ${at}`).toBeCloseTo(m.ends[1], 0);
					expect(m.sizes[2], `star, ${at}`).toBeCloseTo(diameter, 0);
					expect(m.radius, `corner, ${at}`).toBeCloseTo(m.sizes[2] / 2 + m.sides[1], 0);
				}).toPass();
			}
		}
	}
);

// Without a count the card's heart is a circle, as the star is: a pill's
// padding around a lone heart made it an oval. The recipe page's heart is a
// word in the byline (recipe-head.test.ts).
// The card’s button shows from md up only.
test(
	'a tasty button without a count is as round as the star',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const kai = `kai${token}`.slice(0, 20);

		await login(page);
		await createUser(page, { username: kai, role: 'user' });
		const recipe = await createRecipe(page, { ...loadFixture(3), title: `Round ${token}` });
		await uploadImage(page, recipe.id, tinyPng([200, 120, 40], 400, 300));
		await switchTo(page, kai);

		await page.goto(`/?q=${token}`);
		await expect(cards(page)).toHaveText([`Round ${token}`]);
		const tastyButton = page.getByRole('button', { name: 'Tasty', exact: true });
		const starButton = page.getByRole('button', { name: 'Favorite', exact: true });
		await expect(async () => {
			const tasty = (await tastyButton.boundingBox())!;
			const star = (await starButton.boundingBox())!;
			expect(tasty.width).toBeCloseTo(tasty.height, 0);
			expect(tasty.height).toBeCloseTo(star.height, 0);
		}).toPass();
	}
);

// On a phone the recipe page is where both marks are set, so the star is
// thumb-sized there: 44px, the phone floor for an action. The heart's 44px
// hit is the byline's (recipe-head.test.ts).
// The desktop keeps its 36px pair.
test(
	'the star on the recipe page is thumb-sized on a phone',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const kai = `kai${token}`.slice(0, 20);

		await login(page);
		await createUser(page, { username: kai, role: 'user' });
		const recipe = await createRecipe(page, { ...loadFixture(4), title: `Thumb ${token}` });
		await switchTo(page, kai);
		await page.goto(`/recipes/${recipe.slug}`);

		const star = page.getByRole('button', { name: 'Favorite', exact: true });
		await expect(async () => {
			const box = (await star.boundingBox())!;
			expect(box.height).toBeGreaterThanOrEqual(44);
			expect(box.width).toBeGreaterThanOrEqual(44);
		}).toPass();
	}
);

test('a text card shows the tasty count in its top-left corner', async ({
	page,
	browser,
	isMobile
}) => {
	const token = uniqueToken();
	const lu = `lu${token}`.slice(0, 20);

	await login(page);
	await createUser(page, { username: lu, role: 'user' });
	const recipe = await createRecipe(page, { ...loadFixture(2), title: `Plain ${token}` });
	await createRecipe(page, { ...loadFixture(2), title: `Unmarked ${token}` });

	const other = await browser.newContext();
	const luPage = await other.newPage();
	await login(luPage, lu);
	await markTasty(luPage, recipe.id);
	await other.close();

	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(2);
	// The author's own recipe: the count alone, on both widths, as tall as
	// the star and as far in from its corner.
	const size = isMobile ? 24 : 30;
	await expect(async () => {
		const { tops, heights, insets } = await corners(page, `Plain ${token}`);
		expect(heights).toEqual([size, size]);
		expect(tops[0]).toBeCloseTo(tops[1], 0);
		expect(insets[0]).toBeCloseTo(insets[1], 0);
	}).toPass();
	// Nobody finds the other one tasty yet, and it is the viewer's own: no mark.
	await expect(
		page
			.getByRole('article', { name: `Unmarked ${token}` })
			.getByTitle(/finds this tasty/)
			.filter({ visible: true })
	).toHaveCount(0);
});
