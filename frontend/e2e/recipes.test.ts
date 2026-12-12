import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Editor } from '@tiptap/core';
import { coverMotifs } from '../src/lib/recipe/motif';
import {
	cards,
	createRecipe,
	createUser,
	loadFixture,
	near,
	login,
	openNewRecipe,
	openRecipeMenu,
	search,
	searchField,
	openWordCard,
	phoneLayout,
	selectInStep,
	signOut,
	tinyPng,
	uniqueToken,
	uploadImage,
	type Refusal
} from './helpers';

test.beforeEach(async ({ page }) => {
	await login(page);
});

test('shows the empty state while nothing is stored', async ({ page }) => {
	// The whole suite shares one binary and one database, and the desktop and
	// mobile projects run at the same time, so "no recipes at all" is a state
	// only the API can be pinned to - every other test here works against the
	// real one.
	await page.route(
		(url) => url.pathname === '/api/v1/recipes',
		(route) => route.fulfill({ json: { items: [], page: 1, limit: 24, total: 0 } })
	);
	await page.route(
		(url) => url.pathname === '/api/v1/tags',
		(route) => route.fulfill({ json: { items: [] } })
	);

	await page.goto('/');

	await expect(page.getByRole('heading', { name: 'No recipes yet' })).toBeVisible();
	const steps = page.getByRole('list').filter({ hasText: 'Or bring one in' });
	await expect(steps.getByRole('listitem')).toHaveText([
		/Write a recipe/,
		/Or bring one in/,
		/Cook together/
	]);
	// Scoped to the content area: on desktop the top bar carries the same call
	// to action.
	await expect(page.getByRole('main').getByRole('link', { name: 'New recipe' })).toBeVisible();
	await page.getByRole('main').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByRole('dialog').getByLabel('Link or recipe text')).toBeVisible();
});

test('creates a recipe through the editor', async ({ page }) => {
	const token = uniqueToken();
	const title = `Lemon cake ${token}`;

	await openNewRecipe(page);

	// Role locators throughout: every list item in the editor repeats the
	// label of the field inside it ("Ingredient 1", "Step 1") so
	// svelte-dnd-action can announce a drag, which leaves `getByLabel`
	// matching two elements. "Unit" is a combobox rather than a textbox
	// because it offers a list of units beside free text.
	await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
	await page.getByRole('textbox', { name: 'Amount', exact: true }).fill('2');
	await page.getByRole('combobox', { name: 'Unit', exact: true }).fill('pcs');
	await page.getByRole('textbox', { name: 'Ingredient', exact: true }).fill('Lemon');
	await page
		.getByRole('textbox', { name: 'Step 1', exact: true })
		.fill('Squeeze the lemons and stir in the juice.');

	const tags = page.getByRole('combobox', { name: 'Tags', exact: true });
	await tags.fill(token);
	await tags.press('Enter');
	// Taking the tag clears the field again.
	await expect(tags).toHaveValue('');

	await page.getByRole('button', { name: 'Save', exact: true }).click();

	// Landed on the new recipe's detail page.
	await expect(page).toHaveURL(/\/recipes\/lemon-cake-/);
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
	await expect(page.getByRole('checkbox', { name: 'Lemon', exact: true })).toBeVisible();
	await expect(page.getByText('Squeeze the lemons and stir in the juice.')).toBeVisible();

	// ... and the overview lists it, tag and all.
	await page.goto('/');
	await search(page, token);
	await expect(cards(page)).toHaveText([title]);
	// On the card itself: the tag row above the grid carries the same name.
	await expect(
		page.getByRole('article', { name: title }).getByText(token, { exact: true })
	).toBeVisible();
});

test('searches recipes and reaches the no-results state', async ({ page }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(0), title: `Shepherd's Pie ${token}` });
	await createRecipe(page, { ...loadFixture(2), title: `Bangers and Mash ${token}` });

	await page.goto('/');

	// Both terms have to match (the API ANDs them), so the token keeps the
	// result to this test's own recipes while `Shep` does the actual work.
	await search(page, token);
	await expect(cards(page)).toHaveCount(2);

	await search(page, `Shep ${token}`);
	await expect(cards(page)).toHaveText([`Shepherd's Pie ${token}`]);

	// Not a run of one letter: the suite's random tokens are base36 and,
	// across a full run's recipes, now and then hold "zzz" themselves.
	await search(page, 'qxjvw');
	await expect(page.getByRole('heading', { name: 'Nothing found' })).toBeVisible();
	await expect(page.getByText('No recipes found for “qxjvw”.')).toBeVisible();
});

// German on purpose: the search spells every term both ways, with umlauts
// and transliterated ("käse" and "kaese", see `variants` in
// service/internal/recipe/search.go), because a German keyboard is not
// always at hand and FTS5 alone folds "ö" to "o", not to "oe".
test('finds a German recipe with or without its umlauts', async ({ page }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(0, 'de'), title: `Königsberger Klopse ${token}` });

	await page.goto('/');

	await search(page, `Königsberger ${token}`);
	await expect(cards(page)).toHaveText([`Königsberger Klopse ${token}`]);

	await search(page, `koenigsberger ${token}`);
	await expect(cards(page)).toHaveText([`Königsberger Klopse ${token}`]);
});

test('carries the search term into a new recipe', async ({ page }) => {
	const token = uniqueToken();

	await page.goto('/');
	await search(page, token);
	await expect(page.getByRole('heading', { name: 'Nothing found' })).toBeVisible();

	await page.getByRole('link', { name: 'Add as new recipe' }).click();

	// The hand-over is a route param the editor reads into its starting
	// values, so the term is in the field before anything is saved - and it
	// counts as the pristine state, which is why leaving again asks nothing.
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(token);
});

test('names the filters, not an empty quote, when only they narrow the list', async ({ page }) => {
	// A bound no recipe can meet is easier to pin than to cook up: every
	// recipe in the shared database has some total time, and this asks for
	// one under a quarter of an hour that also carries a tag nothing has.
	await page.route(
		(url) => url.pathname === '/api/v1/recipes',
		(route) => route.fulfill({ json: { items: [], page: 1, limit: 24, total: 0 } })
	);

	await page.goto('/?maxMinutes=15');

	await expect(page.getByRole('heading', { name: 'Nothing found' })).toBeVisible();
	await expect(page.getByText('No recipes match the filters you have set.')).toBeVisible();
	// The bug this replaces: with nothing typed, the quoted sentence closed
	// around an empty pair of quotation marks.
	await expect(page.getByText('""')).toHaveCount(0);

	// Nothing to carry over, so the same button is the plain way on - it does
	// not vanish, because an empty result is still a reason to write one.
	await expect(page.getByRole('link', { name: 'Add as new recipe' })).toHaveCount(0);
	await page.getByRole('main').getByRole('link', { name: 'New recipe' }).click();
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('');
});

test('narrows the grid with a tag chip', async ({ page, isMobile }) => {
	test.skip(isMobile, 'phones have no row of every tag; see the suggestion tests');
	const token = uniqueToken();
	const tag = `${token}a`;
	await createRecipe(page, {
		...loadFixture(2),
		title: `Tagged ${token}`,
		tags: [tag]
	});
	await createRecipe(page, {
		...loadFixture(3),
		title: `Untagged ${token}`,
		tags: [`${token}b`]
	});

	// The chip row only fits as many tags as its width allows before
	// overflowing into "+N more", ordered by how many recipes carry each
	// (`ORDER BY count DESC` server-side) - and the suite's tests share one
	// database, so by the time this one runs, tags from every other test
	// already outrank this fresh, single-use one. Pinning `/api/v1/tags` to
	// just the two this test cares about keeps its chip off that overflow
	// regardless of what else the shared database holds.
	await page.route(
		(url) => url.pathname === '/api/v1/tags',
		(route) =>
			route.fulfill({
				json: {
					items: [
						{ name: tag, count: 1 },
						{ name: `${token}b`, count: 1 }
					]
				}
			})
	);

	await page.goto('/');
	await search(page, token);
	await expect(cards(page)).toHaveCount(2);

	const chip = page.getByRole('button', { name: tag });
	await chip.click();

	await expect(chip).toHaveAttribute('aria-pressed', 'true');
	await expect(cards(page)).toHaveText([`Tagged ${token}`]);
});

test('narrows the grid with two tag chips at once', async ({ page, isMobile }) => {
	test.skip(isMobile, 'phones have no row of every tag; see the suggestion tests');
	const token = uniqueToken();
	const a = `${token}a`;
	const b = `${token}b`;

	await createRecipe(page, { ...loadFixture(1), title: `Both ${token}`, tags: [a, b] });
	await createRecipe(page, { ...loadFixture(2), title: `Only A ${token}`, tags: [a] });

	// Same reasoning as the test above: pin the chip row to this test's own
	// two tags so the second click doesn't depend on winning the shared
	// database's count-ordered chip row against every other test's tags.
	await page.route(
		(url) => url.pathname === '/api/v1/tags',
		(route) =>
			route.fulfill({
				json: {
					items: [
						{ name: a, count: 2 },
						{ name: b, count: 1 }
					]
				}
			})
	);

	// Newest first: "Only A" was created after "Both", so it sorts first
	// until the second chip narrows the grid down to "Both" alone.
	await page.goto(`/?tags=${a}`);
	await expect(cards(page)).toHaveText([`Only A ${token}`, `Both ${token}`]);

	await page.getByRole('button', { name: b }).click();
	await expect(page).toHaveURL(new RegExp(`tags=${a}%2C${b}|tags=${a},${b}`));
	await expect(cards(page)).toHaveText([`Both ${token}`]);
});

test('unfolds the chip row to reach a tag past the fold', async ({ page, isMobile }) => {
	test.skip(isMobile, 'phones have no row of every tag; see the suggestion tests');
	const token = uniqueToken();
	const tag = `${token}z`;
	await createRecipe(page, { ...loadFixture(1), title: `Past the fold ${token}`, tags: [tag] });

	// Twelve wide decoys ahead of it put `tag` past the fold on the widest
	// viewport the suite runs, so the chip is only reachable by unfolding -
	// which is the whole point of this test. Pinning `/api/v1/tags` also
	// keeps it independent of what the shared database holds by now.
	await page.route(
		(url) => url.pathname === '/api/v1/tags',
		(route) =>
			route.fulfill({
				json: {
					items: [
						...Array.from({ length: 12 }, (_, i) => ({
							name: `placeholder-tag-${i}`,
							count: 9
						})),
						{ name: tag, count: 1 }
					]
				}
			})
	);

	await page.goto('/');
	const chip = page.getByRole('button', { name: tag });
	// Not merely hidden: a folded row leaves the chips it has no room for
	// out of the DOM entirely (TagFilter.svelte). The off-screen measuring
	// twin does hold one, but it is `aria-hidden`, so no role locator sees it.
	await expect(chip).toHaveCount(0);

	const toggle = page.getByRole('button', { name: /^\+\d+ more$/ });
	await toggle.click();
	await expect(toggle).toHaveCount(0);

	await chip.click();
	await expect(page).toHaveURL(new RegExp(`tags=${tag}`));
	await expect(cards(page)).toHaveText([`Past the fold ${token}`]);

	// Folding back takes the row with it - except for the chip just picked.
	// A filter that is on stays on screen wherever it sits in the list, or
	// the row would go silent about the very thing narrowing the grid.
	await page.getByRole('button', { name: 'Less', exact: true }).click();
	await expect(page.getByRole('button', { name: /^\+\d+ more$/ })).toBeVisible();
	await expect(chip).toBeVisible();
	await expect(chip).toHaveAttribute('aria-pressed', 'true');
	// The decoys it was hiding behind are gone again, so this is the folded
	// row keeping one chip, not the unfolded row under another name.
	await expect(page.getByRole('button', { name: 'placeholder-tag-11' })).toHaveCount(0);
});

test('filters by maximum time from the panel', async ({ page }) => {
	const token = uniqueToken();
	await createRecipe(page, {
		...loadFixture(1),
		title: `Quick ${token}`,
		prepMinutes: 10,
		cookMinutes: 5
	});
	await createRecipe(page, {
		...loadFixture(2),
		title: `Slow ${token}`,
		prepMinutes: 60,
		cookMinutes: 120
	});

	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(2);

	await page.getByRole('button', { name: 'Filters' }).click();

	// The scale is a list of stops, and the slider commits on every key
	// press, so Home is one step to the tightest of them: 15 minutes, which
	// is exactly the quick recipe's total and well under the slow one's.
	// Driving it by keyboard rather than by a synthesized drag is also the
	// path a reader without a pointer takes, so the test covers that too.
	const slider = page.getByRole('slider', { name: 'Maximum time' });
	await slider.press('Home');

	await expect(slider).toHaveAttribute('aria-valuetext', 'up to 15 min');
	await expect(page).toHaveURL(/maxMinutes=15/);
	await expect(cards(page)).toHaveText([`Quick ${token}`]);

	// The far stop is no bound at all, so the filter leaves the URL entirely
	// rather than naming its loosest value there.
	await slider.press('End');
	await expect(slider).toHaveAttribute('aria-valuetext', 'Any');
	await expect(page).not.toHaveURL(/maxMinutes/);
	await expect(cards(page)).toHaveCount(2);
});

// Bits UI positions the thumb and the ticks with an inline `left` and an
// inline `translate` and nothing else - no `top` - so their vertical place
// is whatever static position they land on, and a Tailwind `-translate-y-1/2`
// cannot correct it: in Tailwind v4 that utility writes the same `translate`
// property the library already set inline, and loses to it. Both ended up
// below the track, the thumb by most of its own height. Only properties the
// library leaves alone (`top`, `margin`) can center them, and only a
// measurement can tell whether they are centered.
test('centers the time slider thumb and stops on its track', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: 'Filters' }).click();

	await expect(page.getByRole('slider', { name: 'Maximum time' })).toBeVisible();

	// Every rect in one frame, rather than a `boundingBox()` per element: the
	// panel animates as it opens (it scales on desktop and slides on phones),
	// so two reads a round trip apart are two different moments of that
	// animation, and their difference is mostly the travel between them. That
	// read the thumb as 28px off a track that was merely still moving.
	const offsets = await page.evaluate(() => {
		const middle = (element: Element) => {
			const rect = element.getBoundingClientRect();
			return rect.y + rect.height / 2;
		};
		const track = document.querySelector('[data-slider-root] > span');
		const thumb = document.querySelector('[data-slider-thumb]');
		const ticks = [...document.querySelectorAll('[data-slider-tick]')];
		if (!track || !thumb) {
			throw new Error('slider not rendered');
		}
		const trackMiddle = middle(track);
		return {
			thumb: middle(thumb) - trackMiddle,
			ticks: ticks.map((tick) => middle(tick) - trackMiddle)
		};
	});

	expect(Math.abs(offsets.thumb)).toBeLessThanOrEqual(1);
	expect(offsets.ticks.length).toBeGreaterThan(0);
	for (const offset of offsets.ticks) {
		expect(Math.abs(offset)).toBeLessThanOrEqual(1);
	}
});

// The folded row reserves room for its own toggle by measuring a stand-in
// copy off-screen, and the copy has to report the width the real one will
// take. The narrowest width the row is shown at (md, 768px; phones find tags
// through the search instead) is where too small a reservation shows: the
// toggle is the last thing on the line, so whatever the measurement got
// wrong is clipped off its right edge by the row's `overflow-hidden` -
// silently, since a clipped element still reports itself visible.
test('keeps the tag row toggle inside the row at its narrowest', async ({ page }) => {
	await page.setViewportSize({ width: 768, height: 900 });
	await page.route(
		(url) => url.pathname === '/api/v1/tags',
		(route) =>
			route.fulfill({
				json: {
					items: [
						{ name: 'meat', count: 5 },
						{ name: 'classic', count: 4 },
						{ name: 'vegetarian', count: 3 },
						{ name: 'breakfast', count: 2 },
						{ name: 'for-a-crowd', count: 1 },
						...Array.from({ length: 8 }, (_, i) => ({ name: `weeknight-${i}`, count: 1 }))
					]
				}
			})
	);

	await page.goto('/');
	const toggle = page.getByRole('button', { name: /^\+\d+ more$/ });
	await expect(toggle).toBeVisible();

	await expect
		.poll(async () =>
			page.evaluate(() => {
				const button = [...document.querySelectorAll('button')].find((candidate) =>
					/^\+\d+ more$/.test(candidate.textContent?.trim() ?? '')
				);
				const row = button?.parentElement;
				if (!button || !row) {
					throw new Error('toggle not rendered');
				}
				return Math.round(button.getBoundingClientRect().right - row.getBoundingClientRect().right);
			})
		)
		.toBeLessThanOrEqual(0);
});

test('stars a recipe from the card and keeps it after a reload', async ({ page }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Star ${token}` });

	await page.goto(`/?q=${token}`);
	const star = page.getByRole('button', { name: 'Favorite', exact: true, pressed: false });
	await star.click();
	await expect(
		page.getByRole('button', { name: 'Favorite', exact: true, pressed: true })
	).toBeVisible();

	await page.reload();
	await expect(
		page.getByRole('button', { name: 'Favorite', exact: true, pressed: true })
	).toBeVisible();
});

test('filters the overview down to favorites', async ({ page }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Starred ${token}` });
	await createRecipe(page, { ...loadFixture(2), title: `Unstarred ${token}` });

	// Sorted by title (S before U) rather than relying on the default
	// "most recently changed first" order, which is nondeterministic here:
	// both recipes are created within the same request burst, so which one
	// counts as "most recent" isn't guaranteed - and `.first()` below needs
	// to land on "Starred" specifically.
	await page.goto(`/?q=${token}&sort=title`);
	await page.getByRole('button', { name: 'Favorite', exact: true, pressed: false }).first().click();
	await expect(
		page.getByRole('button', { name: 'Favorite', exact: true, pressed: true })
	).toBeVisible();
	await page.getByRole('button', { name: 'Filters' }).click();
	// `role="switch"`, not checkbox: the control is a Switch, and Playwright's
	// `check()` only drives a real checkbox or radio - clicking it and reading
	// `aria-checked` back is what tells a switch was actually flipped.
	const favorites = page.getByRole('switch', { name: 'Favorites only' });
	await favorites.click();
	await expect(favorites).toHaveAttribute('aria-checked', 'true');

	await expect(cards(page)).toHaveText([`Starred ${token}`]);
});

// The newer recipe would lead in the default order; a search ranks the title
// hit first and names the default order for that (RecipeFilter.rank in
// service/internal/db/sqlc/recipe_list.go).
test('puts the best search match first', async ({ page, isMobile }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Cornbread ${token}` });
	await createRecipe(page, {
		...loadFixture(2),
		title: `Stuffed peppers ${token}`,
		description: 'Serve with bread.'
	});

	await page.goto('/');
	await search(page, `${token} bread`);
	await expect(cards(page)).toHaveText([`Cornbread ${token}`, `Stuffed peppers ${token}`]);

	if (isMobile) {
		await page.getByRole('button', { name: 'Filters' }).click();
	}
	await expect(page.getByRole('button', { name: 'Sort by' })).toContainText('Best match');
});

// A search in the best-match order is grouped by where each hit was found,
// and every card outside the title section says by what (recipe.Match).
test('groups search hits by where they were found', async ({ page, isMobile }) => {
	const word = `${uniqueToken()}crumb`;
	const base = loadFixture(1);
	await createRecipe(page, { ...base, title: `Pie ${word}`, description: '' });
	await createRecipe(page, {
		...base,
		title: 'Tagged pie',
		tags: [`${word}night`],
		description: ''
	});
	await createRecipe(page, {
		...base,
		title: 'Ingredient pie',
		description: '',
		steps: [],
		ingredientGroups: [
			{
				name: null,
				ingredients: [{ quantity: null, unit: null, name: `Fresh ${word}s`, note: null }]
			}
		]
	});
	await createRecipe(page, {
		...base,
		title: 'Plain pie',
		description: `Serve with ${word} on top.`
	});

	await page.goto('/');
	await search(page, word);
	const main = page.getByRole('main');
	const headings = main.getByRole('heading', { level: 2 });
	await expect(headings).toHaveText([
		/^In the title/,
		/^In the tags/,
		/^In the ingredients/,
		/^In the description/
	]);
	await expect(headings.first()).toHaveText('In the title · 1 found');
	// A card is an article labeled by its title.
	const finds = (title: string) =>
		main.getByRole('article', { name: title, exact: true }).getByRole('listitem');
	await expect(finds(`Pie ${word}`)).toHaveCount(0);
	await expect(finds('Tagged pie')).toHaveText(`Tag: ${word}night`);
	// The tag line leaves out the tag the find already names.
	await expect(main.getByRole('article', { name: 'Tagged pie', exact: true })).not.toContainText(
		`${word}night, `
	);
	await expect(
		main.getByRole('article', { name: 'Tagged pie', exact: true }).getByText(`${word}night`)
	).toHaveCount(1);
	await expect(finds('Ingredient pie')).toHaveText(`Ingredient: Fresh ${word}s`);
	await expect(finds('Plain pie')).toHaveText(`Description: … ${word} on top.`);

	// Another order shows one list; the finds stay.
	await page.goto(`/?q=${word}&sort=title`);
	await expect(main.getByRole('heading', { level: 2 })).toHaveCount(0);
	await expect(finds('Tagged pie')).toHaveText(`Tag: ${word}night`);

	// Back to the best match: the grouped list arrives without a page error.
	const errors: Error[] = [];
	page.on('pageerror', (error) => errors.push(error));
	if (isMobile) {
		await page.getByRole('button', { name: 'Filters' }).click();
	}
	await page.getByRole('button', { name: 'Sort by' }).click();
	await page.getByRole('option', { name: 'Best match' }).click();
	await expect(main.getByRole('heading', { level: 2 })).toHaveCount(4);
	expect(errors).toEqual([]);
});

test('sorts the grid alphabetically', async ({ page, isMobile }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Last ${token}` });
	await createRecipe(page, { ...loadFixture(2), title: `First ${token}` });

	await page.goto(`/?q=${token}`);

	// Select.svelte wraps Bits UI's Select, not a native <select>: this opens
	// the trigger and clicks the option instead of using selectOption(). On
	// phones the control lives inside the filter panel instead of row 1 (see
	// FilterPanel.svelte), so the panel has to be open first. `getByRole`
	// rather than `getByLabel`: the sort section's own aria-labelledby gives
	// it the same accessible name, so getByLabel('Sort by') matches both
	// it and the trigger button inside it.
	if (isMobile) {
		await page.getByRole('button', { name: 'Filters' }).click();
	}
	await page.getByRole('button', { name: 'Sort by' }).click();
	await page.getByRole('option', { name: 'A–Z' }).click();

	await expect(cards(page)).toHaveText([`First ${token}`, `Last ${token}`]);
});

test('sorting alone does not count as an active filter', async ({ page, isMobile }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Last ${token}` });
	await createRecipe(page, { ...loadFixture(2), title: `First ${token}` });

	await page.goto(`/?q=${token}`);
	if (isMobile) {
		await page.getByRole('button', { name: 'Filters' }).click();
	}
	await page.getByRole('button', { name: 'Sort by' }).click();
	await page.getByRole('option', { name: 'A–Z' }).click();

	// Sorting reorders the grid rather than narrowing it, so with no tags
	// and no time filter active it must not read as an active filter: no
	// active-filter chip names it, and no reset is offered inside the panel.
	await expect(page.getByRole('button', { name: /^Remove filter/ })).toHaveCount(0);
	if (!isMobile) {
		await page.getByRole('button', { name: 'Filters', exact: true }).click();
	}
	await expect(page.getByRole('button', { name: 'Reset all filters' })).toHaveCount(0);
});

test('edits a recipe from the detail page', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(4), title: `Before ${token}` });
	const renamed = `After ${token}`;

	await page.goto(`/recipes/${recipe.slug}`);
	await openRecipeMenu(page);
	await page.getByRole('menuitem', { name: 'Edit' }).click();

	await expect(page).toHaveURL(`/recipes/${recipe.slug}/edit`);
	await page.getByRole('textbox', { name: 'Title', exact: true }).fill(renamed);
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	// The slug is a permalink, so only the heading changes.
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
});

test('deletes a recipe through the menu and the confirmation', async ({ page, isMobile }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(5), title: `Out it goes ${token}` });

	await page.goto(`/recipes/${recipe.slug}`);
	await openRecipeMenu(page);
	await page.getByRole('menuitem', { name: 'Delete' }).click();

	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText(`Really delete “Out it goes ${token}”?`)).toBeVisible();
	const confirm = dialog.getByRole('button', { name: 'Delete' });
	if (isMobile) {
		// A confirm is a bottom sheet on the phone, as every other dialog,
		// and the sheet itself holds the focus.
		await expect(dialog.locator('[data-sheet-body]')).toBeVisible();
		// Polled: the sheet flies in from below.
		await expect
			.poll(async () => {
				const box = await dialog.boundingBox();
				return Math.round(box!.y + box!.height);
			})
			.toBe(page.viewportSize()!.height);
		await expect(dialog).toBeFocused();
	} else {
		await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
	}
	// Enter never confirms unasked: the confirm button is not where focus starts.
	await expect(confirm).not.toBeFocused();
	await confirm.click();

	await expect(page).toHaveURL('/');
	await search(page, token);
	await expect(page.getByRole('heading', { name: 'Nothing found' })).toBeVisible();
});

test('guards a dirty editor against navigating away', async ({ page }) => {
	await openNewRecipe(page);
	const title = page.getByRole('textbox', { name: 'Title', exact: true });
	await title.fill(`Half done ${uniqueToken()}`);

	await page.getByRole('button', { name: 'Cancel' }).click();

	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText('Discard changes?')).toBeVisible();

	// Dismissing the dialog keeps the draft.
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();
	await expect(page).toHaveURL(/\/recipes\/new$/);
	await expect(title).not.toHaveValue('');

	await page.getByRole('button', { name: 'Cancel' }).click();
	await dialog.getByRole('button', { name: 'Discard' }).click();
	await expect(page).toHaveURL('/');
});

// A tag goes on only when it is chosen. Text typed into the field and left
// there - by Save, Tab or a tap elsewhere - creates nothing behind the
// author's back, even though the list highlights creating it.
test('saves no tag that was typed but never chosen', async ({ page }) => {
	const token = uniqueToken();
	// `beforeEach` already logs in - a second login here logs two HTTP 500s.
	await page.goto('/recipes/new');

	await page.getByRole('textbox', { name: 'Title', exact: true }).fill(`No Enter ${token}`);
	await page.getByRole('textbox', { name: 'Ingredient', exact: true }).first().fill('Flour');
	await page.getByRole('textbox', { name: 'Step 1', exact: true }).fill('Stir.');

	const tags = page.getByRole('combobox', { name: 'Tags', exact: true });
	await tags.fill(token);
	// Nothing matches, so the highlight is on creating it: Enter would.
	await expect(page.getByRole('option', { name: `Create the tag ${token}` })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	// Tab leaves the field and adds nothing; the text stays, uncommitted.
	await page.keyboard.press('Tab');
	await expect(tags).not.toBeFocused();
	await expect(tags).toHaveValue(token);
	await expect(page.getByRole('button', { name: `Remove ${token}` })).toHaveCount(0);
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	await expect(page.getByRole('heading', { level: 1, name: `No Enter ${token}` })).toBeVisible();
	await expect(page.getByText(token, { exact: true })).toHaveCount(0);
});

test('saves no typed tag when editing either', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(4), title: `Edited ${token}` });

	await page.goto(`/recipes/${recipe.slug}/edit`);
	await page.getByRole('combobox', { name: 'Tags', exact: true }).fill(token);
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByText(token, { exact: true })).toHaveCount(0);
});

// After a pick the list stays open for the next tag. A click on the field
// that already has the focus closes it and the next opens it again, the
// WAI-ARIA editable combobox's toggle: how a phone closes it in place.
test('a click on the focused tag field closes and opens its list', async ({ page }) => {
	const token = uniqueToken();
	const tag = `${token}cinnamon`;
	await createRecipe(page, { ...loadFixture(6), title: `Toggle ${token}`, tags: [tag] });

	await openNewRecipe(page);
	const tags = page.getByRole('combobox', { name: 'Tags', exact: true });
	const list = page.getByRole('listbox', { name: 'Tag suggestions' });
	await tags.fill(token);
	await page.getByRole('option', { name: `${tag} 1`, exact: true }).click();
	await expect(page.getByRole('button', { name: `Remove ${tag}` })).toHaveCount(1);
	await expect(tags).toBeFocused();
	await expect(list).toBeVisible();

	await tags.click();
	await expect(list).toHaveCount(0);
	await expect(tags).toBeFocused();
	await tags.click();
	await expect(list).toBeVisible();
});

// The two-line ingredient row keeps its note behind a toggle (NoteToggle):
// a tap opens the field focused, a note marks the toggle, and an emptied
// note folds back once left.
test('the note toggle opens the note and folds an emptied one', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the toggle belongs to the two-line row a phone shows');
	await openNewRecipe(page);
	const toggle = page.locator('button[aria-controls^="ingredient-note-"]').first();
	const note = page.locator('input[id^="ingredient-note-"]').first();
	const name = page.locator('input[id^="ingredient-name-"]').first();
	await expect(note).toBeHidden();
	await expect(toggle).toHaveAccessibleName('Add note');

	await toggle.click();
	await expect(note).toBeFocused();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await note.fill('finely chopped');
	await name.click();
	await expect(note).toBeVisible();
	await expect(toggle).toHaveAccessibleName('Note');

	await note.fill('');
	await name.click();
	await expect(note).toBeHidden();
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('adds a suggested tag by tapping it on touch', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'tap() needs hasTouch, which only the mobile project enables');
	const token = uniqueToken();
	const tag = `${token}cinnamon`;
	// Seeding a recipe with this tag first is what makes it a real suggestion:
	// the editor's tag field only offers what `listTags()` already knows.
	await createRecipe(page, { ...loadFixture(6), title: `Suggested ${token}`, tags: [tag] });

	await openNewRecipe(page);
	await page.getByRole('combobox', { name: 'Tags', exact: true }).fill(token);
	// Playwright's click() also dispatches pointer events, so only tap()
	// actually exercises the touch path, where the list keeps the focus in
	// the field on `pointerdown` and the option is taken on the click.
	await page.getByRole('option', { name: `${tag} 1`, exact: true }).tap();

	await expect(page.getByText(tag, { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: `Remove ${tag}`, exact: true })).toHaveCount(1);
});

test('adds a suggested tag by clicking it', async ({ page }) => {
	const token = uniqueToken();
	const tag = `${token}cinnamon`;
	await createRecipe(page, { ...loadFixture(6), title: `Suggested ${token}`, tags: [tag] });

	await openNewRecipe(page);
	await page.getByRole('combobox', { name: 'Tags', exact: true }).fill(token);
	await page.getByRole('option', { name: `${tag} 1`, exact: true }).click();

	await expect(page.getByText(tag, { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: `Remove ${tag}`, exact: true })).toHaveCount(1);
});

test('leaves a suggested tag alone when a scroll starts on it', async ({ page }) => {
	const token = uniqueToken();
	const tag = `${token}cinnamon`;
	await createRecipe(page, { ...loadFixture(6), title: `Suggested ${token}`, tags: [tag] });

	await openNewRecipe(page);
	const tags = page.getByRole('combobox', { name: 'Tags', exact: true });
	await tags.fill(token);
	const option = page.getByRole('option', { name: `${tag} 1`, exact: true });

	// A finger that lands on an option and drags is a scroll through the
	// list: the browser cancels the pointer, and no click follows.
	const touch = { pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true };
	await option.dispatchEvent('pointerdown', touch);
	await option.dispatchEvent('pointercancel', touch);
	await expect(page.getByRole('button', { name: `Remove ${tag}`, exact: true })).toHaveCount(0);
	await expect(option).toBeVisible();
	await expect(tags).toHaveValue(token);
});

// The editor's save actions sit in the section rail, so that nothing on this
// page ever lies over the form: a bar floating above a scrolling form hides a
// band of exactly what is being read. Two things have to hold for that, and
// both are geometry rather than a matter of taste - the actions stay left of
// the form, and they stay on screen the whole way down.
test('the save actions never lie over the form', async ({ page }, testInfo) => {
	test.skip(
		testInfo.project.name.startsWith('mobile'),
		'the phone bar is pinned to the top of the screen instead'
	);

	const recipe = await createRecipe(page, { ...loadFixture(0), title: `Rail ${uniqueToken()}` });
	await page.goto(`/recipes/${recipe.slug}/edit`);

	const save = page.getByRole('button', { name: 'Save', exact: true });
	const form = page.locator('form');
	await expect(save).toBeVisible();

	const column = (await form.boundingBox())!;
	const action = (await save.boundingBox())!;

	// Left of the form, with no overlap at all - this is the whole point.
	expect(action.x + action.width).toBeLessThanOrEqual(column.x);

	// The rail is sticky, so the action has to still be on screen once the
	// form has scrolled past. Without that it would only be reachable from
	// the top of a page that is several screens tall.
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	await expect(save).toBeInViewport();
	const scrolled = (await save.boundingBox())!;
	expect(scrolled.x + scrolled.width).toBeLessThanOrEqual(column.x);
});

// A URL is the longest value this form takes. Sharing a four-column row with
// the servings and the two times left it a quarter of the card, so two
// recipes from the same site looked identical in the field.
test('the source field owns its line at every width', async ({ page }) => {
	const recipe = await createRecipe(page, { ...loadFixture(0), title: `Source ${uniqueToken()}` });
	await page.goto(`/recipes/${recipe.slug}/edit`);

	const description = page.locator('#editor-description');
	const card = page.locator('#editor-section-basics');
	const inner = await card.evaluate((el) => {
		const style = getComputedStyle(el);
		const box = el.getBoundingClientRect();
		return box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
	});

	// Both source fields: the name with its prefix is as long a line as the
	// URL, and a cookbook's title with its page number needs the room.
	for (const id of ['#editor-sourceName', '#editor-sourceUrl']) {
		const source = page.locator(id);
		await expect(source).toBeVisible();

		// Under the description, not beside the numbers.
		const below = (await source.boundingBox())!.y > (await description.boundingBox())!.y;
		expect(below).toBeTruthy();

		// Full width: the field spans the card's content box, so it never has
		// to share its line with anything.
		expect(Math.round((await source.boundingBox())!.width)).toBe(Math.round(inner));
	}
});

// The detail page's hero is a text column beside the cover. A `1fr` track
// cannot shrink past its own min-content, and the title's longest word at
// 52px sets that floor at ~335px, so a rigid 420px cover beside it demanded
// more width than the card has between 768px and ~858px and hung over the
// edge of the page. That band lies between the Playwright projects' own
// viewports, which is why it survived a green suite - so sweep it here.
// German on purpose: "Königsberger" is the long single word that sets the
// floor, and English titles rarely carry one that long. The sweep reads the
// page as another member, since only they see the tasty heart beside the
// star, and the pair is what a phone has to fit beside that word.
test('the recipe page never scrolls sideways', async ({ page }, testInfo) => {
	test.skip(testInfo.project.name.startsWith('mobile'), 'the sweep covers the phone widths itself');

	const reader = `ida${uniqueToken()}`.slice(0, 20);
	await createUser(page, { username: reader, role: 'user' });
	const recipe = await createRecipe(page, {
		...loadFixture(0, 'de'),
		title: 'Königsberger Klopse'
	});
	await signOut(page, testInfo);
	await login(page, reader);
	await page.goto(`/recipes/${recipe.slug}`);
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'Tasty', exact: true, pressed: false })
	).toBeVisible();

	// 768 is where the two columns appear, 858 where the cover stops giving
	// way; 320 is the narrowest phone the design system admits.
	for (const width of [320, 360, 412, 768, 790, 830, 858, 900, 1280]) {
		await page.setViewportSize({ width, height: 900 });
		await expect
			.poll(async () => page.evaluate(() => document.documentElement.scrollWidth), {
				message: `horizontal overflow at ${width}px`
			})
			.toBeLessThanOrEqual(width);
	}
});

// On a phone the star sits in the bar over the cover and the heart in the
// byline under the title, so the title keeps the whole width: beside it they
// left a phone about 180px, and "Königsberger Klopse" broke into three lines.
test('the recipe title keeps the whole width on a phone', async ({ page }, testInfo) => {
	test.skip(testInfo.project.name.startsWith('mobile'), 'sets the phone width itself');

	const reader = `ida${uniqueToken()}`.slice(0, 20);
	await createUser(page, { username: reader, role: 'user' });
	const recipe = await createRecipe(page, {
		...loadFixture(0, 'de'),
		title: 'Königsberger Klopse'
	});
	await signOut(page, testInfo);
	await login(page, reader);
	await page.setViewportSize({ width: 360, height: 800 });
	await page.goto(`/recipes/${recipe.slug}`);

	const title = page.getByRole('heading', { level: 1 });
	const heart = page.getByRole('button', { name: 'Tasty', exact: true, pressed: false });
	await expect(heart).toBeVisible();
	await expect(
		page.locator('[data-covers-top]').getByRole('button', { name: 'Favorite', exact: true })
	).toBeVisible();

	const titleBox = (await title.boundingBox())!;
	const lineHeight = await title.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
	expect(Math.round(titleBox.height / lineHeight), 'title lines').toBe(2);
	expect((await heart.boundingBox())!.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
});

// From `md` up a card carries the star and the tasty heart over its photo,
// and the grid, not the card, owns the room they need: four fixed columns
// squeezed a card to 160px at 768px, where the two 36px controls hid the
// dish. So at every card size and every width of the desktop layout a
// column stays at 220px or more, which the widest content fits five of.
test('overview columns leave a card room for its controls', async ({ page }, testInfo) => {
	test.skip(
		testInfo.project.name.startsWith('mobile'),
		'the sweep covers the desktop widths itself'
	);

	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(2), title: `Columns ${token}` });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveText([`Columns ${token}`]);

	for (const size of ['Small cards', 'Medium cards', 'Large cards']) {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.getByRole('radio', { name: size }).click();
		for (const width of [768, 820, 900, 1000, 1023, 1024, 1100, 1280, 1440, 1920]) {
			await page.setViewportSize({ width, height: 900 });
			const tracks = await page.evaluate(() => {
				const grid = document.querySelector('main article')!.parentElement!;
				return getComputedStyle(grid).gridTemplateColumns.split(' ').map(parseFloat);
			});
			expect(tracks.length, `${size}: columns at ${width}px`).toBeLessThanOrEqual(5);
			expect(tracks.length, `${size}: columns at ${width}px`).toBeGreaterThanOrEqual(2);
			expect(Math.min(...tracks), `${size}: column width at ${width}px`).toBeGreaterThanOrEqual(
				220
			);
		}
	}
});

/** How many columns the overview's cards fill, once they stopped moving. */
async function columnCount(page: Page) {
	let last = '';
	await expect
		.poll(async () => {
			const now = JSON.stringify(
				await page
					.getByRole('main')
					.locator('article')
					.evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().left))
			);
			const same = now === last;
			last = now;
			return same;
		})
		.toBe(true);
	return new Set(JSON.parse(last) as number[]).size;
}

test('the card size sets how many cards share a row, and stays', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone chooses between one and two per row');
	const token = uniqueToken();
	for (const i of [1, 2, 3, 4, 5, 6]) {
		await createRecipe(page, { ...loadFixture(i), title: `Size ${i} ${token}` });
	}
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(6);

	// The default is today's grid: four at the page's widest.
	await expect(page.getByRole('radio', { name: 'Medium cards' })).toBeChecked();
	await expect.poll(() => columnCount(page)).toBe(4);
	// Icons only: under a mouse each names itself.
	await page.getByRole('radio', { name: 'Small cards' }).hover();
	await expect(
		page.getByText('Small cards', { exact: true }).filter({ visible: true })
	).toBeVisible();
	for (const [size, columns] of [
		['Small cards', 5],
		['Large cards', 3]
	] as const) {
		await page.getByRole('radio', { name: size }).click();
		await expect(page.getByRole('radio', { name: size })).toBeChecked();
		await expect.poll(() => columnCount(page), { message: size }).toBe(columns);
	}

	await page.reload();
	await expect(page.getByRole('radio', { name: 'Large cards' })).toBeChecked();
	await expect.poll(() => columnCount(page)).toBe(3);
});

// On a phone, one card per row makes the list about twice as tall, so a
// reader at the bottom has to be scrolled past where the page used to end:
// a transition scoped to the results held them at its old height, and the
// card landed far down the screen.
test('switching the card size keeps the card at the top in place', async ({
	page,
	isMobile,
	browserName
}) => {
	const token = uniqueToken();
	for (let i = 0; i < 24; i++) {
		await createRecipe(page, { ...loadFixture((i % 5) + 1), title: `Anchor ${i} ${token}` });
	}
	if (!isMobile) await page.setViewportSize({ width: 1280, height: 700 });
	// WebKit's glide over this many cards takes seconds on a loaded machine
	// (the per-card measuring); the held height above is Chromium's to guard.
	if (browserName === 'webkit') await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(24);
	// Late web fonts re-wrap every title and move the cards under `before`.
	await page.evaluate(() => document.fonts.ready);
	const was = await columnCount(page);

	// The reader has scrolled into the list; the first card that starts on
	// screen is the one they are looking at.
	await page.evaluate(
		(bottom) => window.scrollTo(0, document.body.scrollHeight / (bottom ? 1 : 3)),
		isMobile
	);
	const first = () =>
		page
			.getByRole('main')
			.locator('article')
			.evaluateAll((all) => {
				const tops = all.map((card) => card.getBoundingClientRect().top);
				const top = Math.min(...tops.filter((y) => y >= 0));
				return { index: tops.indexOf(top), top };
			});
	const before = await first();
	const article = page.getByRole('main').locator('article').nth(before.index);
	// Clicked in place: Playwright's click would scroll the control into view first.
	await page
		.getByRole('radio', { name: isMobile ? 'One per row' : 'Small cards' })
		.evaluate((radio: HTMLElement) => radio.click());
	// The glide's update runs a frame or more after the click.
	await expect.poll(() => columnCount(page)).not.toBe(was);
	await expect
		.poll(async () => Math.abs((await article.boundingBox())!.y - before.top))
		.toBeLessThanOrEqual(1);
});

// A new column count sends every card to another place in the masonry. A
// card that comes into view slides in from where it was, rather than
// showing at its new place while the others still glide over it, and where
// two cross, the one going the shorter way stays on top.
test('a card size change glides every card in view from its old place', async ({
	page,
	isMobile
}) => {
	const token = uniqueToken();
	for (let i = 0; i < 12; i++) {
		await createRecipe(page, { ...loadFixture((i % 5) + 1), title: `Way ${i} ${token}` });
	}
	if (!isMobile) await page.setViewportSize({ width: 1280, height: 700 });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(12);
	const [from, to] = isMobile ? ['One per row', 'Two per row'] : ['Large cards', 'Small cards'];
	await page.getByRole('radio', { name: from }).click();
	await expect(page.getByRole('radio', { name: from })).toBeChecked();
	await columnCount(page);
	// That size's own glide has ended, or the next would switch at once.
	// WebKit keeps listing a finished glide's animations.
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					document
						.getAnimations()
						.filter(
							(a) =>
								a.playState === 'running' &&
								(a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith('::view-transition')
						).length
			)
		)
		.toBe(0);

	const glide = await page.getByRole('radio', { name: to }).evaluate(
		(radio: HTMLElement) =>
			new Promise<{ unseen: string[]; order: { z: number; way: number }[] }>((resolve) => {
				const place = (el: Element) => {
					const box = el.getBoundingClientRect();
					return { x: box.left, y: box.top + window.scrollY };
				};
				const cards = [...document.querySelectorAll('main [data-card]')];
				const start = new Map(cards.map((card) => [card, place(card)]));
				radio.click();
				const look = () => {
					const pictures = document
						.getAnimations()
						.map((a) => (a.effect as KeyframeEffect | null)?.pseudoElement ?? '');
					if (!pictures.some((p) => p.startsWith('::view-transition-group(card-'))) {
						requestAnimationFrame(look);
						return;
					}
					const old = new Set(
						pictures
							.filter((p) => p.startsWith('::view-transition-old(card-'))
							.map((p) => p.slice('::view-transition-old('.length, -1))
					);
					const inView = cards.filter((card) => {
						const box = card.getBoundingClientRect();
						return box.bottom > 0 && box.top < window.innerHeight;
					});
					const name = (card: Element) => `card-${(card as HTMLElement).dataset.card}`;
					resolve({
						unseen: inView.filter((card) => !old.has(name(card))).map(name),
						order: inView.map((card) => {
							const a = start.get(card)!;
							const b = place(card);
							const z = getComputedStyle(
								document.documentElement,
								`::view-transition-group(${name(card)})`
							).zIndex;
							return { z: Number(z), way: Math.hypot(b.x - a.x, b.y - a.y) };
						})
					});
				};
				look();
			})
	);
	expect(glide.unseen).toEqual([]);
	expect(glide.order.map(({ z }) => Number.isInteger(z))).not.toContain(false);
	const byZ = glide.order.toSorted((a, b) => b.z - a.z);
	for (let i = 1; i < byZ.length; i++) {
		expect(byZ[i].way).toBeGreaterThanOrEqual(byZ[i - 1].way - 0.5);
	}
});

test('one card per row on a phone shows the desktop card, and stays', async ({
	page,
	browser,
	isMobile
}) => {
	test.skip(!isMobile, 'the desktop chooses between three card sizes');
	const token = uniqueToken();
	// Somebody else's recipe, so a desktop card would have a tasty button.
	const ola = `ola${token}`.slice(0, 20);
	await createUser(page, { username: ola, role: 'user' });
	const other = await browser.newContext();
	const olaPage = await other.newPage();
	await login(olaPage, ola);
	const recipe = await createRecipe(olaPage, { ...loadFixture(3), title: `Wide ${token}` });
	await uploadImage(olaPage, recipe.id, tinyPng([200, 120, 40], 400, 300));
	await other.close();
	await createRecipe(page, { ...loadFixture(2), title: `Wide plain ${token}` });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(2);
	await expect.poll(() => columnCount(page)).toBe(2);

	await page.getByRole('radio', { name: 'One per row' }).click();
	await expect.poll(() => columnCount(page)).toBe(1);
	// The desktop card in its large step: the 36px star and 36px initials of
	// the 34px corner.
	for (const title of [`Wide ${token}`, `Wide plain ${token}`]) {
		const article = card(page, title);
		const star = await article.getByRole('button', { name: 'Favorite' }).boundingBox();
		expect(star!.width, title).toBe(36);
		const initials = await article.getByRole('button', { name: /^Added by/ }).boundingBox();
		expect(initials!.height, title).toBe(36);
	}
	// Still a phone: the star is a 36px disc whose `::after` makes it a 44px
	// target, and the tasty mark is not a button - a phone gives it on the
	// recipe page, and somebody else's recipe nobody marked yet shows none.
	const photoCard = card(page, `Wide ${token}`);
	await expect(photoCard.getByRole('button', { name: 'Tasty', exact: true })).toBeHidden();
	for (const button of [
		photoCard.getByRole('button', { name: 'Favorite' }),
		card(page, `Wide plain ${token}`).getByRole('button', { name: 'Favorite' })
	]) {
		const target = await button.evaluate((el: HTMLElement) => {
			const after = getComputedStyle(el, '::after');
			return after.display === 'none'
				? el.offsetWidth
				: el.offsetWidth - 2 * parseFloat(after.left);
		});
		expect(target).toBeGreaterThanOrEqual(44);
	}

	await page.reload();
	await expect(page.getByRole('radio', { name: 'One per row' })).toBeChecked();
	await expect.poll(() => columnCount(page)).toBe(1);
});

// A size change glides document-wide, and a running view transition took
// every click on the page for its length: the next size, clicked during
// the glide, did nothing. Clicked by the mouse at the spot, since
// Playwright's own click waits until the radio would receive it. The glide
// is stretched to 3 s, so every click lands in the one before however
// slowly a loaded machine answers; a lost click never checks its radio.
test('the card size takes clicks in quick succession', async ({ page, isMobile }) => {
	test.skip(isMobile, 'the same control on a phone has two options');
	const token = uniqueToken();
	for (const i of [1, 2, 3, 4, 5, 6]) {
		await createRecipe(page, { ...loadFixture(i), title: `Quick ${i} ${token}` });
	}
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(6);
	await columnCount(page);
	await page.addStyleTag({
		content: '::view-transition-group(.card) { animation-duration: 3s !important; }'
	});

	for (const size of ['Small cards', 'Large cards', 'Medium cards', 'Large cards']) {
		const radio = page.getByRole('radio', { name: size });
		const box = (await radio.boundingBox())!;
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		// Taken while the one before still glides.
		await expect(radio, size).toBeChecked();
	}
	// The last one cut the one before short and glides on its own.
	expect(await page.evaluate(() => 'cardTransition' in document.documentElement.dataset)).toBe(
		true
	);
	await expect.poll(() => columnCount(page)).toBe(3);
});

test('the card size answers to the arrow keys', async ({ page, isMobile }) => {
	test.skip(isMobile, 'the same control on a phone has two options');
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Keys ${token}` });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(1);

	// One tab stop, on the checked option; the arrows move and check.
	await page.getByRole('radio', { name: 'Medium cards' }).focus();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('radio', { name: 'Large cards' })).toBeChecked();
	await expect(page.getByRole('radio', { name: 'Large cards' })).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('radio', { name: 'Small cards' })).toBeChecked();
	await expect(page.getByRole('radio', { name: 'Medium cards' })).toHaveAttribute('tabindex', '-1');
	// The keyboard still gets the label, which the icons alone do not say.
	await expect(page.getByText('Small cards', { exact: true })).toBeVisible();
});

// A tap focuses the button only after the finger has lifted, so a tooltip
// that opens on focus came up with every switch and stayed until the next
// tap somewhere else.
test('a tap on the card size shows no tooltip', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'only a finger focuses after letting go');
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Tap ${token}` });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(1);

	await page.getByRole('radio', { name: 'One per row' }).tap();
	await expect(page.getByRole('radio', { name: 'One per row' })).toBeChecked();
	await page.waitForTimeout(600);
	await expect(page.getByText('One per row', { exact: true })).toHaveCount(0);
});

test('the colophon names the author, and the editor once somebody else edits', async ({
	page
}, testInfo) => {
	const token = uniqueToken();
	// Open on purpose: editing-rights.test.ts locks the instance for a
	// while, and a recipe on Default would then turn the editor away.
	const recipe = await createRecipe(page, {
		...loadFixture(6),
		title: `Colophon ${token}`,
		editPolicy: 'open'
	});
	// One editor per project: desktop and mobile run against the same
	// database at the same time, and a shared username would collide.
	const editor = `kim${token}`.slice(0, 20);
	await createUser(page, { username: editor, role: 'user' });

	await page.goto(`/recipes/${recipe.slug}`);
	// Each person is their mark and name in one control (the mark is
	// decoration), which opens their card - a popover, on a phone a sheet.
	const colophon = page.locator('footer').filter({ hasText: 'Added by' });
	const author = colophon.getByRole('button', { name: 'admin', exact: true });
	await expect(author).toBeVisible();
	await expect(author.locator('.rounded-full[aria-hidden="true"]')).toHaveCount(1);
	// The caption line is 20px tall; the control answers on 44px around it.
	const reach = await author.evaluate((button) => {
		button.scrollIntoView({ block: 'center' });
		const box = button.getBoundingClientRect();
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		return [-21, 21].map((dy) => button.contains(document.elementFromPoint(x, y + dy)));
	});
	expect(reach).toEqual([true, true]);
	// Nobody has edited it, so the second line would only repeat the first.
	await expect(page.getByText('Last edited by')).toBeHidden();
	await author.click();
	await expect(page.getByText('@admin', { exact: false })).toBeVisible();
	await expect(page.getByRole('link', { name: /Recipes by admin$/ })).toBeVisible();
	await page.keyboard.press('Escape');

	// The detail page replaces the top bar's actions and hides the phone's
	// bottom nav, so the sign-out menu is only reachable from the overview.
	await page.goto('/');
	await signOut(page, testInfo);
	await login(page, editor);
	// Wait out the sign-in before navigating, or the goto below races the
	// session cookie and the app bounces back to /login.
	await expect(page).toHaveURL('/');
	await page.goto(`/recipes/${recipe.slug}/edit`);
	await page.getByRole('textbox', { name: 'Title', exact: true }).fill(`Colophon ${token} new`);
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(colophon.getByText('Last edited by')).toBeVisible();
	await expect(colophon.getByRole('button', { name: editor, exact: true })).toBeVisible();
	// The author line survives the edit - it is not "last touched by".
	await expect(colophon.getByRole('button', { name: 'admin', exact: true })).toBeVisible();
});

test('the initials on a card name their people without opening the recipe', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(9), title: `Who was it ${token}` });

	await page.goto(`/?q=${token}`);
	const card = cards(page).first();
	await expect(card).toHaveText(`Who was it ${token}`);

	// Tapping the initials is what a phone can do - there is no hover there -
	// and it must resolve the letters rather than follow the card's link.
	// The letters open the author's card, which names them and links to
	// their recipes.
	await page.getByRole('button', { name: /^Added by admin/ }).click();
	await expect(page.getByText('@admin', { exact: false })).toBeVisible();
	await expect(page.getByRole('link', { name: /Recipes by admin$/ })).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`\\?q=${token}$`));

	// The card itself still navigates, so the popover has not swallowed it.
	await page.keyboard.press('Escape');
	await card.click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
});

test('narrows the grid to one author and shows whose recipes they are', async ({
	page
}, testInfo) => {
	const token = uniqueToken();
	const writer = `kim${token}`.slice(0, 20);
	await createUser(page, { username: writer, role: 'user' });
	await createRecipe(page, { ...loadFixture(7), title: `By admin ${token}` });

	// The second recipe has to be written by the other person, so it is
	// created in their own session rather than handed a different author.
	await page.goto('/');
	await signOut(page, testInfo);
	await login(page, writer);
	await createRecipe(page, { ...loadFixture(8), title: `By kim ${token}` });

	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(2);

	await page.getByRole('button', { name: 'Filters' }).click();
	// Inside the panel: once set, the same name also stands on the page as
	// an active-filter chip.
	const panel = page.getByRole('dialog');
	await panel.getByRole('button', { name: new RegExp(`^${writer}`) }).click();

	await expect(page).toHaveURL(new RegExp(`author=${writer}`));
	await expect(cards(page)).toHaveText([`By kim ${token}`]);
	// The card says whose it is, which is what makes the filter verifiable
	// rather than something you have to trust.
	await expect(page.getByRole('main').getByLabel(`Added by ${writer}`)).toBeVisible();

	// Tapping the same chip again clears the filter rather than re-applying it.
	await panel.getByRole('button', { name: new RegExp(`^${writer}`) }).click();
	await expect(page).not.toHaveURL(/author=/);
	await expect(cards(page)).toHaveCount(2);
});

// Narrowed to one person, the grid is headed by a band in their color: their
// face and name, "Your recipes" for the viewer. On a phone it stands in for
// the person's chip and carries its ×; desktop keeps the chip.
test("heads one author's recipes with a band of their own", async ({ page }, testInfo) => {
	const token = uniqueToken();
	const writer = `mia${token}`.slice(0, 20);
	const name = `Mia ${token}`;
	await createUser(page, { username: writer, role: 'user', displayName: name });
	await page.goto('/');
	await signOut(page, testInfo);
	await login(page, writer);
	await createRecipe(page, { ...loadFixture(8), title: `Band ${token}` });

	await page.goto(`/?author=${writer}`);
	await expect(page.getByRole('heading', { level: 2, name: 'Your recipes' })).toBeVisible();

	await page.goto('/');
	await signOut(page, testInfo);
	await login(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto(`/?author=${writer}`);
	const band = page.getByRole('heading', { level: 2, name: `Recipes by ${name}` });
	await expect(band).toBeVisible();
	await expect(cards(page)).toHaveText([`Band ${token}`]);
	// "1 found" in the running head already says it; the band does not repeat it.
	await expect(page.getByText('1 recipe', { exact: true })).toBeHidden();
	const remove = page.getByRole('button', { name: `Remove filter ${name}` });
	await expect(remove).toHaveCount(1);

	await page.setViewportSize({ width: 360, height: 780 });
	await expect(band).toBeVisible();
	await expect(page.locator('h2').getByText(name, { exact: true })).toBeVisible();
	await expect(page.getByText('1 recipe', { exact: true })).toBeVisible();
	// The band's × is the only one: the chip row has no person in it.
	await expect(remove).toHaveCount(1);

	// At 200% text the name wraps in the band rather than being cut, and
	// nothing leaves the page.
	await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
	const fit = await page.locator('h2', { hasText: name }).evaluate((heading) => {
		const box = heading.getBoundingClientRect();
		return {
			cut: heading.scrollWidth > heading.clientWidth,
			width: box.width,
			page: document.documentElement.scrollWidth - window.innerWidth
		};
	});
	expect(fit.cut).toBe(false);
	// The insets of the photo and the × left it 60px before.
	expect(fit.width).toBeGreaterThan(120);
	expect(fit.page).toBeLessThanOrEqual(0);
	await page.evaluate(() => (document.documentElement.style.fontSize = ''));

	await remove.click();
	await expect(page).not.toHaveURL(/author=/);
	await expect(band).toHaveCount(0);
	// The focus does not fall to <body> with the band, for a tap neither.
	await expect(page.getByRole('button', { name: 'Filters' })).toBeFocused();
});

// A link to someone who has not written a recipe yet (from the people list)
// still names them: the band, "0 recipes" and the empty grid; desktop's chip
// by their display name, not their login name.
test('heads an author without recipes with their band', async ({ page }) => {
	const token = uniqueToken();
	const writer = `new${token}`.slice(0, 20);
	const name = `Neu ${token}`;
	await createUser(page, { username: writer, role: 'user', displayName: name });

	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto(`/?author=${writer}`);
	await expect(page.locator('h2').getByText(name, { exact: true })).toBeVisible();
	await expect(page.getByText('0 recipes', { exact: true })).toBeVisible();
	await expect(cards(page)).toHaveCount(0);

	await page.setViewportSize({ width: 1280, height: 800 });
	await expect(page.getByRole('heading', { level: 2, name: `Recipes by ${name}` })).toBeVisible();
	await expect(page.getByRole('button', { name: `Remove filter ${name}` })).toBeVisible();
	await expect(page.getByRole('button', { name: `Remove filter ${writer}` })).toHaveCount(0);
});

// A word in a step shows the quantity of the ingredient it names. These two
// cover the editor end of that: what the matcher proposes, and what the author
// links by hand when the matcher cannot decide.
/**
 * Opens every step's folded list of links. The list is where a link's remove
 * button lives now that the sentence's underline is the only thing shown by
 * default.
 */
// Waits for a toggle first: the links are derived after the editor renders,
// and a loop that counts before then opens nothing and passes.
async function showLinks(page: Page) {
	await expect(page.locator('button[aria-controls^="step-links-"]').first()).toBeVisible();
	const folded = page.locator('button[aria-controls^="step-links-"][aria-expanded="false"]');
	while ((await folded.count()) > 0) await folded.first().click();
}

const REFERENCE_RECIPE = {
	description: 'Nachtisch',
	servings: 4,
	prepMinutes: null,
	cookMinutes: null,
	sourceUrl: null,
	sourceName: null,
	tags: [],
	ingredientGroups: [
		{
			name: 'Grütze',
			ingredients: [
				{ quantity: 400, unit: 'ml', name: 'Saft', note: null },
				{ quantity: 100, unit: 'g', name: 'Zucker', note: null }
			]
		},
		{
			name: 'Vanillesoße',
			ingredients: [{ quantity: 50, unit: 'g', name: 'Zucker', note: null }]
		}
	]
};

// Deliberately full of characters an HTML round trip would mangle: opening the
// editor has to give the text back exactly, which is why the suggestions are
// ProseMirror decorations rather than anything written into the document.
const REFERENCE_STEP = 'Saft aufkochen.  Bei < 100 °C & ruhen lassen.';

test('accepts the matcher’s ingredient links and leaves the text as written', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Grütze ${token}`,
		steps: [{ text: REFERENCE_STEP, references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	await expect(step).toBeVisible();
	// Not `toHaveText`, which collapses whitespace: this has to be the very
	// string that was stored, character for character.
	expect(await step.innerText()).toBe(REFERENCE_STEP);

	// One proposal: "Saft". "Zucker" is not proposed, because it names a row in
	// two groups and only the author can say which one is meant. The row above
	// the steps counts what is open; a save takes none of it, and the save
	// button stays a plain "Save" (on a phone a check, named "Save").
	const banner = page.getByText('1 link suggested');
	await expect(banner).toBeVisible();
	if (!(await phoneLayout(page))) {
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveText('Save');
	}

	// The proposal is a dotted underline over the word - a decoration, not
	// anything written into the text.
	const marked = page.locator('[data-ref-word="Saft"]');
	await expect(marked).toHaveClass('ref-suggestion');

	// Only the row's circle takes them all; its label is no button.
	await banner.click();
	await expect(marked).toHaveClass('ref-suggestion');
	await page.getByRole('button', { name: 'Link all' }).click();
	// Accepting runs no keystroke through the editor, so the underline only
	// turns solid if the state change is pushed into ProseMirror. This is the
	// assertion that holds that bridge in place.
	await expect(marked).toHaveClass('ref-confirmed');
	// Nothing left to take over, so the banner goes with it.
	await expect(banner).toHaveCount(0);
	await showLinks(page);
	await expect(
		page.getByRole('button', { name: 'Remove link “Saft · 400 ml · Grütze”' })
	).toBeVisible();

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	// The step reads as it was written, with the quantity beside the word. The
	// exact string was already checked in the editor above; here the word and
	// its annotation are separate elements, so this asserts the tail and the
	// quantity rather than one run of text.
	await expect(page.getByRole('main')).toContainText('Bei < 100 °C & ruhen lassen.');
	await expect(page.getByText('(400 ml)', { exact: true })).toBeVisible();
});

test('links the right one of two same-named ingredients with the @ picker', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Soße ${token}`,
		steps: [{ text: 'Alles verrühren.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	await step.click();
	await page.keyboard.press('End');

	// Typing an ingredient's name underlines it as a proposal.
	await page.keyboard.type(' Saft dazugeben.');
	await expect(page.locator('[data-ref-word="Saft"]')).toHaveClass('ref-suggestion');

	await page.keyboard.type(' @Zuck');

	// Both rows side by side, quantity and group and all - this is what makes
	// the ambiguity decidable at the moment of choosing.
	const picker = page.getByRole('listbox', { name: 'Link ingredient' });
	await expect(picker.getByRole('option')).toHaveCount(2);
	await expect(picker.getByRole('option').first()).toHaveAccessibleName('Zucker · 100 g · Grütze');
	await expect(picker.getByRole('option').last()).toHaveAccessibleName(
		'Zucker · 50 g · Vanillesoße'
	);

	// Take the second one, the 50 g from the custard.
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	// The plain word lands in the text; nothing else does.
	await expect(step).toHaveText('Alles verrühren. Saft dazugeben. Zucker', { useInnerText: true });
	await showLinks(page);
	await expect(
		page.getByRole('button', { name: 'Remove link “Zucker · 50 g · Vanillesoße”' })
	).toBeVisible();

	// The pick is one undo step: the word and its link go together, and come back together.
	await selectInStep(step, 'Saft', 'caret');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(step).not.toContainText('Zucker', { useInnerText: true });
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(step).toHaveText('Alles verrühren. Saft dazugeben. Zucker', { useInnerText: true });
	await expect(
		page.getByRole('button', { name: 'Remove link “Zucker · 50 g · Vanillesoße”' })
	).toBeVisible();

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByText('(50 g)', { exact: true })).toBeVisible();
});

test('keeps a picked name apart from the word the @ was typed before', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Soße ${token}`,
		steps: [{ text: 'Zum Schluss Sahne.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	// The caret goes right in front of "Sahne": where a click or a tap lands
	// differs per project.
	await selectInStep(step, 'Sahne', 'caret');
	await page.keyboard.type('@Zuck');

	const picker = page.getByRole('listbox', { name: 'Link ingredient' });
	await expect(picker.getByRole('option')).toHaveCount(2);
	await page.keyboard.press('Enter');
	// Glued on, `ZuckerSahne` would be a link the API refuses.
	await expect(step).toHaveText('Zum Schluss Zucker Sahne.', { useInnerText: true });

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByText('(100 g)', { exact: true })).toBeVisible();
});

test('offers every ingredient in the @ picker and scrolls to the row the arrows reach', async ({
	page
}) => {
	const token = uniqueToken();
	const names = Array.from({ length: 12 }, (_, at) => `Zutat ${at + 1}`);
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Viele ${token}`,
		ingredientGroups: [
			{
				name: null,
				ingredients: names.map((name) => ({ quantity: null, unit: null, name, note: null }))
			}
		],
		steps: [{ text: 'Alles verrühren.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	await step.click();
	await page.keyboard.press('End');
	await page.keyboard.type(' @');

	// The list scrolls, so it holds every row rather than the first few.
	const picker = page.getByRole('listbox', { name: 'Link ingredient' });
	await expect(picker.getByRole('option')).toHaveText(names);
	// ArrowUp wraps to the last row, which starts below the fold.
	await page.keyboard.press('ArrowUp');
	await expect(picker.getByRole('option', { name: 'Zutat 12' })).toBeInViewport();
});

test('points out a repeated name once its field is left, and stops a save over two groups of one name', async ({
	page
}) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Kuchen ${token}`,
		ingredientGroups: [
			{
				name: 'Teig',
				ingredients: [
					{ quantity: 100, unit: 'g', name: 'Zucker', note: null },
					{ quantity: 200, unit: 'g', name: 'Mehl', note: null }
				]
			},
			{ name: 'Streusel', ingredients: [{ quantity: 80, unit: 'g', name: 'Butter', note: null }] }
		],
		steps: [{ text: 'Alles verrühren.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const groupName = page.getByRole('textbox', { name: 'Rename group' }).last();
	// The visible line; a live region beside it says the same to a screen reader.
	const groupError = page.locator('[id^="ingredient-group-error-"]', {
		hasText: 'Same name as the group “Teig” above. Give it a name of its own.'
	});

	// Nothing while the name is being typed, even when it passes a clash.
	await groupName.fill('');
	await groupName.pressSequentially('Teig');
	await expect(groupError).toHaveCount(0);
	await page.getByRole('textbox', { name: 'Title' }).click();
	await expect(groupError).toBeVisible();
	await expect(groupName).toHaveAttribute('aria-invalid', 'true');

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(groupName).toBeFocused();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}/edit`);

	// Renaming the other group fixes the clash as well, and the error the
	// save left behind goes with it.
	const firstName = page.getByRole('textbox', { name: 'Rename group' }).first();
	await firstName.fill('Boden');
	await expect(groupError).toHaveCount(0);
	await firstName.fill('Teig');
	await page.getByRole('textbox', { name: 'Title' }).click();
	await expect(groupError).toBeVisible();

	// Typing the clash away clears it without leaving the field.
	await groupName.click();
	await groupName.press('End');
	await groupName.pressSequentially(' oben');
	await expect(groupError).toHaveCount(0);

	// The same name twice in one group is pointed out at both rows, and saves.
	const hint = page.getByText('Duplicate – can’t be linked');
	await page.locator('input[id^="ingredient-name-"]').nth(1).fill('Zucker');
	await expect(hint).toHaveCount(0);
	await page.getByRole('textbox', { name: 'Title' }).click();
	await expect(hint).toHaveCount(2);

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
});

test('closes the @ picker on a press outside it, and a fresh @ opens it again', async ({
	page
}) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Soße ${token}`,
		steps: [{ text: 'Alles verrühren.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	await step.click();
	await page.keyboard.press('End');
	await page.keyboard.type(' @Zuck');
	const picker = page.getByRole('listbox', { name: 'Link ingredient' });
	await expect(picker).toBeVisible();

	await page.getByRole('textbox', { name: 'Title' }).click();
	await expect(picker).toHaveCount(0);

	await step.click();
	await page.keyboard.press('End');
	await page.keyboard.type(' @Sa');
	await expect(picker.getByRole('option')).toHaveCount(1);
});

/** Selects `word` in a step field. */
function selectWord(step: Locator, word: string) {
	return selectInStep(step, word, 'word');
}

test('shows a link in a card at its word, and folds the list away', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Karte ${token}`,
		steps: [
			{
				text: 'Den Saft aufkochen.',
				references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
				times: []
			}
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	// The underline is what shows the link; under the step there is only the
	// count, folded.
	const summary = page.getByRole('button', { name: '1 linked' });
	await expect(summary).toHaveAttribute('aria-expanded', 'false');
	const remove = page.getByRole('button', {
		name: 'Remove link “Saft · 400 ml · Grütze”'
	});
	await expect(remove).toHaveCount(0);

	// The caret in the word brings up the card (a tap, the sheet, on a phone):
	// what the word points at, and without the group - "Saft" is in one group
	// only, so it would say nothing.
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	const card = await openWordCard(page, step, 'Saft', 'aft', 'Link for “Saft”');
	await expect(card).toContainText('Saft');
	await expect(card).toContainText('400 ml');
	await expect(card).not.toContainText('Grütze');

	// Taking the link off there makes the word a proposal again. At the caret
	// the card turns into the proposal's and the caret stays in the step; a
	// phone's sheet closes. A save takes no proposal, so it stays off.
	await card.getByRole('button', { name: 'Remove' }).click();
	await expect(page.locator('[data-ref-word="Saft"]')).toHaveClass('ref-suggestion');
	await expect(page.getByRole('button', { name: '1 suggestion', exact: true })).toBeVisible();
	if (await phoneLayout(page)) {
		await expect(card).toHaveCount(0);
	} else {
		await expect(card.getByRole('button', { name: 'Accept' })).toBeVisible();
		await expect(step).toBeFocused();
	}
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByText('(400 ml)', { exact: true })).toHaveCount(0);
});

test('takes a proposal from the card at its word', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Vorschlag ${token}`,
		steps: [{ text: 'Den Saft aufkochen.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const marked = page.locator('[data-ref-word="Saft"]');
	await expect(marked).toHaveClass('ref-suggestion');
	await expect(page.getByRole('button', { name: '1 suggestion', exact: true })).toBeVisible();

	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	const card = await openWordCard(page, step, 'Saft', 'aft', 'Link for “Saft”');
	// A phone's tap takes the keyboard away: the sheet needs the room.
	if (await phoneLayout(page)) await expect(step).not.toBeFocused();
	await card.getByRole('button', { name: 'Accept' }).click();

	// The card closes with the accept; back on the word, it shows the link.
	await expect(marked).toHaveClass('ref-confirmed');
	await expect(card).toHaveCount(0);
	await selectInStep(step, 'aufkochen', 'caret');
	const again = await openWordCard(page, step, 'Saft', 'aft', 'Link for “Saft”');
	await expect(again.getByRole('button', { name: 'Change' })).toBeVisible();

	const caretAt = () =>
		step.evaluate(
			(field) => (field as HTMLElement & { editor: Editor }).editor.state.selection.from
		);
	if (await phoneLayout(page)) {
		// The sheet's keyboard button goes back to writing, the caret at the
		// end of the word ("Den Saft" ends at 9, the paragraph opening at 0).
		await again.getByRole('button', { name: 'Edit the word' }).click();
		await expect(again).toHaveCount(0);
		await expect(step).toBeFocused();
		await expect.poll(caretAt).toBe(9);
		// A caret in the word opens nothing on a phone: only a tap does.
		await selectInStep(step, 'aft', 'caret');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(page.getByRole('group', { name: 'Link for “Saft”' })).toHaveCount(0);
		// The step stays bright under the dim and takes a tap, which closes the
		// sheet and writes where it landed.
		const third = await openWordCard(page, step, 'Saft', 'aft', 'Link for “Saft”');
		// The sheet scrolls the word into the room above it: a tap aimed
		// before the scroll ends lands on the dim instead.
		await expect
			.poll(async () => {
				const before = (await step.boundingBox())!.y;
				await page.waitForTimeout(100);
				return (await step.boundingBox())!.y - before;
			})
			.toBe(0);
		await step.tap({ position: { x: 8, y: 8 } });
		await expect(third).toHaveCount(0);
		await expect(step).toBeFocused();
		await expect.poll(caretAt).toBe(1);
	} else {
		// Escape closes the card at the caret, until the caret moves.
		await page.keyboard.press('Escape');
		await expect(again).toHaveCount(0);
		await selectInStep(step, 'aufkochen', 'caret');
		await selectInStep(step, 'aft', 'caret');
		await expect(again).toBeVisible();
	}
	await expect(page.getByRole('button', { name: '1 linked' })).toBeVisible();
});

test('offers every group of a name that occurs in two, guessing from the sentence', async ({
	page
}) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Klopse ${token}`,
		ingredientGroups: [
			{
				name: 'Klopse',
				ingredients: [
					{ quantity: 500, unit: 'g', name: 'Hackfleisch', note: null },
					{ quantity: 1, unit: 'TL', name: 'Salz', note: null }
				]
			},
			{
				name: 'Kapernsauce',
				ingredients: [
					{ quantity: 200, unit: 'ml', name: 'Sahne', note: null },
					{ quantity: 1, unit: 'Prise', name: 'Salz', note: null }
				]
			}
		],
		steps: [
			{ text: 'Mit Sahne verrühren und mit Salz abschmecken.', references: [], times: [] },
			{ text: 'Mit Salz würzen.', references: [], times: [] }
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const first = page.getByRole('textbox', { name: 'Step 1', exact: true });
	const second = page.getByRole('textbox', { name: 'Step 2', exact: true });
	await expect(first.locator('[data-ref-word="Salz"]')).toHaveClass('ref-suggestion');
	await expect(second.locator('[data-ref-word="Salz"]')).toHaveClass('ref-suggestion');

	// Step 1's other ingredient comes from the sauce, so that is the guess and
	// "Link all" would take it; step 2 gives nothing away and waits.
	await expect(page.getByText('2 links suggested')).toBeVisible();
	await expect(page.getByText('“Salz” in step 2 is waiting for your choice')).toBeVisible();

	const card = await openWordCard(page, first, 'Salz', 'al', 'Link for “Salz”');
	const options = card.getByRole('radio');
	await expect(options).toHaveText([/Kapernsauce.*goes with Sahne/, /Klopse/]);
	// The guess is picked already; a tap only picks, "Accept" links.
	await expect(card.getByRole('radio', { name: 'Salz · 1 Prise · Kapernsauce' })).toBeChecked();

	// The author knows better: the meatballs' salt.
	await card.getByRole('radio', { name: 'Salz · 1 TL · Klopse' }).click();
	await expect(first.locator('[data-ref-word="Salz"]')).toHaveClass(/\bref-suggestion\b/);
	// On a phone the word the sheet is about is framed in the step.
	if (await phoneLayout(page)) {
		await expect(first.locator('[data-ref-word="Salz"]')).toHaveClass(/\bref-active\b/);
		await expect(second.locator('[data-ref-word="Salz"]')).not.toHaveClass(/\bref-active\b/);
	}
	await card.getByRole('button', { name: 'Accept', exact: true }).click();
	await expect(first.locator('[data-ref-word="Salz"]')).toHaveClass('ref-confirmed');

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	// Linked as chosen; the waiting word in step 2 stayed a plain word.
	await expect(page.getByText('(1 TL)', { exact: true })).toHaveCount(1);
	await expect(page.getByText('(1 Prise)', { exact: true })).toHaveCount(0);
});

test('names ingredient and group in the choice, and explains a repeated word', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Brot ${token}`,
		ingredientGroups: [
			{
				name: 'Teig',
				ingredients: [
					{ quantity: 1, unit: 'TL', name: 'feines Salz', note: null },
					{ quantity: 1, unit: 'EL', name: 'grobes Salz', note: null },
					{ quantity: 250, unit: 'g', name: 'Quark', note: null }
				]
			}
		],
		steps: [
			{ text: 'Mit Salz würzen.', references: [], times: [] },
			{ text: 'Quark verrühren. Den Quark kühlen.', references: [], times: [] }
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	// The head noun matched two rows of one group: the card names each.
	const card = await openWordCard(
		page,
		page.getByRole('textbox', { name: 'Step 1', exact: true }),
		'Salz',
		'al',
		'Link for “Salz”'
	);
	await expect(card.getByText('2 options')).toBeVisible();
	// They share the group, so the ingredient is what each row is titled by,
	// and with no guess "Accept" waits for a pick.
	await expect(card.getByRole('radio')).toHaveText([/feines Salz.*Teig/, /grobes Salz.*Teig/]);
	await expect(card.getByRole('button', { name: 'Accept', exact: true })).toBeDisabled();

	// Only the first "Quark" is linked; the second is drawn faintly and says why.
	const second = page.getByRole('textbox', { name: 'Step 2', exact: true });
	await expect(second.locator('[data-ref-word="Quark"]')).toHaveClass('ref-suggestion');
	await expect(second.locator('.ref-repeat')).toHaveText('Quark');
	const repeat = 'Only the first “Quark” in a step is linked; the quantity shows there.';
	if (await phoneLayout(page)) {
		// On a phone a tap on it opens the same note as a sheet, once the
		// choice's sheet is closed by its handle.
		await card.getByRole('button', { name: 'Close' }).click();
		await second.locator('.ref-repeat').tap();
		await expect(page.getByRole('dialog', { name: 'Link for “Quark”' })).toContainText(repeat);
		return;
	}
	await second.evaluate((field) => {
		const { editor } = field as HTMLElement & {
			editor: {
				chain: () => { focus: () => { setTextSelection: (at: number) => { run: () => void } } };
			};
		};
		const at = (field.textContent ?? '').lastIndexOf('Quark') + 2;
		editor
			.chain()
			.focus()
			.setTextSelection(at + 1)
			.run();
	});
	await expect(page.getByRole('group', { name: 'Link for “Quark”' })).toContainText(repeat);
	// "Link word" there would quietly re-link the first one, so it says so instead.
	await page.getByRole('button', { name: 'Link word' }).click();
	await expect(page.getByRole('listbox', { name: 'Link ingredient' })).toHaveCount(0);
	await expect(page.getByRole('status').filter({ hasText: repeat })).toHaveCount(1);
});

test('lists a choice with an accept per group, and says what a list button did', async ({
	page
}) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Liste ${token}`,
		ingredientGroups: [
			{ name: 'Teig', ingredients: [{ quantity: 1, unit: 'TL', name: 'Salz', note: null }] },
			{ name: 'Guss', ingredients: [{ quantity: 1, unit: 'Prise', name: 'Salz', note: null }] }
		],
		steps: [{ text: 'Mit Salz abschmecken.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	// Nothing in the sentence points at a group: the line counts it as waiting.
	const summary = page.getByRole('button', { name: '1 waiting' });
	await expect(summary).toBeVisible();
	await summary.click();

	// The word once, then each group with its own "Accept"; nothing to dismiss.
	const list = page.getByRole('list', { name: 'Linked ingredients' });
	await expect(list.getByRole('button', { name: /^Dismiss/ })).toHaveCount(0);
	await expect(list.getByRole('button', { name: /^Accept/ })).toHaveCount(2);

	await list.getByRole('button', { name: 'Accept “Salz · 1 Prise · Guss”' }).click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Accepted: Salz · 1 Prise · Guss' })
	).toHaveCount(1);
	// The row went; focus did not fall to the page but stayed in the list,
	// on the button now in its place - here the new link's.
	await expect(
		list.getByRole('button', { name: 'Remove link “Salz · 1 Prise · Guss”' })
	).toBeFocused();
});

test('brings a link back when the edit that removed its word is undone', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Rückgängig ${token}`,
		steps: [
			{
				text: 'Den Saft aufkochen.',
				references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
				times: []
			}
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	const chip = page.getByRole('button', { name: 'Remove link “Saft · 400 ml · Grütze”' });
	await showLinks(page);
	await expect(chip).toBeVisible();

	// The word goes, and its link with it, in one undo step...
	await selectWord(step, 'Saft');
	await page.keyboard.press('Backspace');
	await expect(chip).toHaveCount(0);

	// ...so Cmd+Z brings back the word and the link it carried.
	await page.keyboard.press('ControlOrMeta+z');
	await expect(step).toHaveText('Den Saft aufkochen.', { useInnerText: true });
	await showLinks(page);
	await expect(chip).toBeVisible();
	await expect(page.locator('[data-ref-word="Saft"]')).toHaveClass('ref-confirmed');

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByText('(400 ml)', { exact: true })).toBeVisible();
});

test('ends a link with its word, and undoes link actions', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Regeln ${token}`,
		steps: [
			{
				text: 'Den Saft aufkochen.',
				references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
				times: []
			}
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	const saft = page.locator('[data-ref-word="Saft"]');
	await expect(saft).toHaveClass('ref-confirmed');

	// Deleted and typed again, the word is new: proposed, never linked by itself.
	await selectWord(step, 'Saft');
	await page.keyboard.press('Backspace');
	await page.keyboard.type('Saft');
	await expect(saft).toHaveClass('ref-suggestion');

	// Accepting is an undo step of its own. The caret is put in the word
	// rather than clicked there: clicks this quick on one spot would add up
	// to a triple click, which selects the whole step.
	const card = await openWordCard(page, step, 'Saft', 'aft', 'Link for “Saft”');
	await card.getByRole('button', { name: 'Accept', exact: true }).click();
	await expect(saft).toHaveClass('ref-confirmed');
	// Undo is the step's: back in it first, which a phone's sheet left.
	await selectInStep(step, 'aufkochen', 'caret');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(saft).toHaveClass('ref-suggestion');
	await expect(step).toHaveText('Den Saft aufkochen.', { useInnerText: true });

	// "Dismiss" only closes the card: the word stays proposed, as if the
	// recipe were opened again, and the card is back once the caret returns.
	const dismissed = await openWordCard(page, step, 'Saft', 'aft', 'Link for “Saft”');
	await dismissed.getByRole('button', { name: 'Dismiss', exact: true }).click();
	await expect(dismissed).toHaveCount(0);
	await expect(saft).toHaveClass('ref-suggestion');
	await selectInStep(step, 'aufkochen', 'caret');
	const back = await openWordCard(page, step, 'Saft', 'aft', 'Link for “Saft”');
	await expect(back.getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
});

test('saves a step whose linked word was deleted, without the link', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Ohne Wort ${token}`,
		steps: [
			{
				text: 'Den Saft aufkochen.',
				references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
				times: []
			}
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	await selectWord(step, 'Saft');
	await page.keyboard.type('Sud');

	// Replacing the word ends its link; the save sends none.
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByText('Den Sud aufkochen.')).toBeVisible();
	await expect(page.getByText('(400 ml)', { exact: true })).toHaveCount(0);
});

test('shows a link as broken once its ingredient is deleted', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Gelöscht ${token}`,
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

	// Renaming the row is not a break: the link is anchored to the row, so it
	// follows the new name into the payload.
	const name = page.getByRole('textbox', { name: 'Ingredient', exact: true }).first();
	await name.fill('Traubensaft');
	await expect(marked).toHaveClass('ref-confirmed');
	await showLinks(page);
	await expect(
		page.getByRole('button', { name: 'Remove link “Traubensaft · 400 ml · Grütze”' })
	).toBeVisible();

	// Deleting it is: there is no row left to read a name off, and the API
	// would answer the next save with a 422. The editor has to say so before
	// the save, and must not quietly drop the link instead.
	await page.getByRole('button', { name: 'Remove ingredient' }).first().click();

	await expect(marked).toHaveClass('ref-broken');
	await expect(page.getByText('Ingredient missing')).toBeVisible();

	// And the save is refused rather than guessing. The names the link
	// remembers describe a row that is gone; sending them could resolve it onto
	// whatever carries those names now, and dropping it would take the author's
	// work away without a word. So the step says what is wrong and the author
	// decides.
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByText('This link points at a deleted ingredient')).toBeVisible();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}/edit`);
});

test('keeps the links when the unnamed group is finally given a name', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Benannt ${token}`,
		// One group, no name - what a recipe written in one go looks like - and
		// a link into it. Naming the group renames what the stored reference
		// points at, and the link has to move with it rather than break.
		ingredientGroups: [
			{
				name: null,
				ingredients: [
					{ quantity: 400, unit: 'ml', name: 'Saft', note: null },
					{ quantity: 100, unit: 'g', name: 'Zucker', note: null }
				]
			}
		],
		steps: [
			{
				text: 'Saft aufkochen.',
				references: [{ word: 'Saft', groupName: null, ingredientName: 'Saft' }],
				times: []
			}
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const marked = page.locator('[data-ref-word="Saft"]');
	await expect(marked).toHaveClass('ref-confirmed');

	await page.getByRole('textbox', { name: 'Rename group' }).fill('Grütze');

	// Still confirmed, and the chip now names the group it was just given: the
	// link is anchored to the row, not to the names the row carried when the
	// link was made.
	await expect(marked).toHaveClass('ref-confirmed');
	await showLinks(page);
	await expect(
		page.getByRole('button', { name: 'Remove link “Saft · 400 ml · Grütze”' })
	).toBeVisible();

	// The save has to go through - it used to come back a 422 saying the
	// recipe has no unnamed group, with nothing stored.
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByRole('main')).toContainText('Saft(400 ml) aufkochen.');

	// And the link is in the database, not just on the screen it was made on.
	await page.reload();
	await expect(page.getByRole('main')).toContainText('Saft(400 ml) aufkochen.');
	await page.goto(`/recipes/${recipe.slug}/edit`);
	await expect(page.locator('[data-ref-word="Saft"]')).toHaveClass('ref-confirmed');
	await showLinks(page);
	await expect(
		page.getByRole('button', { name: 'Remove link “Saft · 400 ml · Grütze”' })
	).toBeVisible();
});

test('links a word whose text differs from the ingredient’s name', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Flüssigkeit ${token}`,
		// Nothing here matches an ingredient by text, which is the point: the
		// sentence says "Flüssigkeit" and the list says "Saft". No matcher
		// bridges that, and `@` cannot either - it inserts the ingredient's
		// own name. Only a word the author selects can.
		steps: [{ text: 'Langsam aufkochen: die Flüssigkeit.', references: [], times: [] }]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	// Three characters of the word, not the word: the editor grows a selection
	// out to whole words before it anchors anything to it, because the API
	// refuses a reference to half of one. Selected through the DOM, because
	// where a click lands in the field differs between the two projects.
	await selectWord(step, 'eit');

	await page.getByRole('button', { name: 'Link word' }).click();
	// The popup names the word it will link, so a selection that grew further
	// than the author meant is visible before anything happens.
	await expect(page.getByText('Ingredient for “Flüssigkeit”').first()).toBeVisible();

	// The query field has the focus, so the whole link is one typed word and
	// Enter - no pointer needed past opening it.
	await page.keyboard.type('Saft');
	const picker = page.getByRole('listbox', { name: 'Link ingredient' });
	await expect(picker.getByRole('option')).toHaveCount(1);
	await page.keyboard.press('Enter');

	await showLinks(page);
	await expect(
		page.getByRole('button', { name: 'Remove link “Saft · 400 ml · Grütze”' })
	).toBeVisible();
	// The word is underlined as a confirmed link although the text says
	// something else entirely, and the step's text is untouched.
	await expect(page.locator('[data-ref-word="Flüssigkeit"]')).toHaveClass('ref-confirmed');
	await expect(step).toHaveText('Langsam aufkochen: die Flüssigkeit.', { useInnerText: true });

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	// The quantity stands after the word the sentence uses. There is no space
	// in the markup between the two - the gap is a CSS margin - so this is the
	// rendered text exactly as the DOM holds it.
	await expect(page.getByRole('main')).toContainText('Langsam aufkochen: die Flüssigkeit(400 ml).');
});

test('keeps both step editors and their links after a drag', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Sortiert ${token}`,
		steps: [
			{
				text: 'Saft aufkochen.',
				references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
				times: []
			},
			{
				text: 'Zucker einrühren.',
				references: [{ word: 'Zucker', groupName: 'Vanillesoße', ingredientName: 'Zucker' }],
				times: []
			}
		]
	});

	await page.goto(`/recipes/${recipe.slug}/edit`);
	const first = page.getByRole('listitem', { name: 'Step 1' });
	const second = page.getByRole('listitem', { name: 'Step 2' });
	await expect(first.getByRole('textbox')).toHaveText('Saft aufkochen.');
	await expect(second.getByRole('textbox')).toHaveText('Zucker einrühren.');

	// A drag is the one interaction that crosses a keyed `{#each}`, a
	// ProseMirror view's lifetime and svelte-dnd-action at once: the list is
	// keyed by step id so the editors move with their steps rather than being
	// rebuilt around new text.
	const handle = second.getByRole('button', { name: 'Move step', exact: true });
	// The mouse works in viewport coordinates, and the steps sit below the
	// fold on both viewports: without this the drag would be aimed at a point
	// nothing is under.
	await handle.scrollIntoViewIfNeeded();
	const from = await handle.boundingBox();
	const target = await first.boundingBox();
	expect(from && target).toBeTruthy();
	if (!from || !target) return;
	const grip = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
	await page.mouse.move(grip.x, grip.y);
	await page.mouse.down();
	// svelte-dnd-action starts the drag after a few pixels and then decides
	// where the item belongs on an observation interval, so the pointer has to
	// come to rest over the target before the button is let go.
	await page.mouse.move(grip.x, grip.y - 12, { steps: 4 });
	await page.waitForTimeout(200);
	await page.mouse.move(grip.x, target.y + target.height / 4, { steps: 12 });
	await page.waitForTimeout(400);
	await page.mouse.up();

	// Both texts and both link lists, in the new order.
	await expect(first.getByRole('textbox')).toHaveText('Zucker einrühren.');
	await expect(second.getByRole('textbox')).toHaveText('Saft aufkochen.');
	await showLinks(page);
	await expect(
		first.getByRole('button', { name: 'Remove link “Zucker · 50 g · Vanillesoße”' })
	).toBeVisible();
	await expect(
		second.getByRole('button', { name: 'Remove link “Saft · 400 ml · Grütze”' })
	).toBeVisible();

	// Still a live editor rather than the corpse of one: typing has to reach
	// the step it moved with.
	await first.getByRole('textbox').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Fertig.');
	await expect(first.getByRole('textbox')).toHaveText('Zucker einrühren. Fertig.');

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
	await expect(page.getByRole('main')).toContainText('Zucker(50 g) einrühren. Fertig.');
	await expect(page.getByRole('main')).toContainText('Saft(400 ml) aufkochen.');
});

// Every zone in the editor is its own kind of list. Without a zone type
// svelte-dnd-action files them all under one, so a keyboard drag offered to
// carry an ingredient into the steps, and dropping it there broke the page.
// Groups share a type, so an ingredient still moves between them.
test('a dragged ingredient stays among the ingredients', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));

	await openNewRecipe(page);
	await page.getByRole('textbox', { name: 'Ingredient', exact: true }).fill('Lemon');

	const ingredients = page.getByRole('list', { name: 'Ingredients' });
	const steps = page.getByRole('list', { name: 'Steps', exact: true });
	const alert = page.locator('#dnd-action-aria-alert');

	// Enter on the handle starts the drag.
	await ingredients.getByRole('button', { name: 'Move ingredient' }).first().focus();
	await page.keyboard.press('Enter');

	await expect(alert).toHaveText(
		'Moving “Lemon”. Use the arrow keys to move it within the list Ingredients.'
	);
	// A zone the item may enter is made focusable for the drag.
	await expect(steps).toHaveAttribute('tabindex', '-1');
	await page.keyboard.press('Escape');

	await page.getByRole('button', { name: 'Add group' }).click();
	await ingredients.getByRole('button', { name: 'Move ingredient' }).first().focus();
	await page.keyboard.press('Enter');
	await expect(alert).toContainText('or Tab to switch to another list');
	await expect(steps).toHaveAttribute('tabindex', '-1');
	await page.keyboard.press('Escape');

	expect(errors).toEqual([]);
});

// The phone's running head and contents sheet. A short recipe cannot scroll
// "Steps" to the top, so the scroll a pick starts ends at the foot of the
// page - where the spy used to hand the highlight straight on to the last
// section. The picked entry has to hold until the reader scrolls again.
test('the contents sheet jumps to a section and the running head keeps it', async ({
	page
}, testInfo) => {
	test.skip(
		!testInfo.project.name.startsWith('mobile'),
		'the running head is the phone layout only'
	);

	const fixture = loadFixture(5);
	const title = `Contents ${uniqueToken()}`;
	const recipe = await createRecipe(page, {
		...fixture,
		title,
		ingredientGroups: [
			{
				...fixture.ingredientGroups[0],
				ingredients: fixture.ingredientGroups[0].ingredients.slice(0, 1)
			}
		],
		steps: fixture.steps.slice(0, 1).map((step) => ({ ...step, references: [], times: [] })),
		editPolicy: 'open'
	});
	await page.goto(`/recipes/${recipe.slug}/edit`);

	const head = page.getByRole('button', { name: 'Basics, open contents' });
	await expect(head).toBeVisible();
	await head.click();

	const sheet = page.getByRole('dialog', { name: 'Contents' });
	await expect(sheet.getByRole('button', { name: /^Basics/ })).toHaveAttribute(
		'aria-current',
		'true'
	);
	// The summaries read the live form.
	await expect(sheet.getByRole('button', { name: /^Basics/ })).toContainText(title);
	await expect(sheet.getByRole('button', { name: /^Ingredients/ })).toContainText('1');
	await expect(sheet.getByRole('button', { name: /^Steps/ })).toContainText('1');
	await expect(sheet.getByRole('button', { name: /^Editing/ })).toContainText('Everyone');

	await sheet.getByRole('button', { name: /^Steps/ }).click();
	await expect(sheet).toBeHidden();
	const steps = page.getByRole('button', { name: 'Steps, open contents' });
	await expect(steps).toBeVisible();
	// Long enough for the smooth scroll to settle at the foot of the page.
	await page.waitForTimeout(1000);
	await expect(steps).toBeVisible();
	// The heading the jump went to is not under the running head.
	const heading = page.getByRole('heading', { name: 'Steps', exact: true });
	expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(
		(await steps.boundingBox())!.y + (await steps.boundingBox())!.height
	);
	// A report that arrives after the scroll has ended, without the window
	// moving - what a late observer callback amounts to - must not move it.
	await page.evaluate(() => window.dispatchEvent(new Event('scroll')));
	await expect(steps).toBeVisible();
	// The reader scrolling again hands the head back to the scroll position:
	// it lets go of the jump's section. Which one it then names depends on
	// how tall the sections above are, so the test does not pin it.
	await page.mouse.wheel(0, -400);
	await expect(steps).toBeHidden();
	await expect(page.getByRole('button', { name: /, open contents$/ })).toBeVisible();
});

test('opens the full unit list on every tap, even over a chosen unit', async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 780 });
	await openNewRecipe(page);

	const unit = page.getByRole('combobox', { name: 'Unit', exact: true });
	const list = page.getByRole('listbox', { name: 'Unit suggestions' });
	const everyUnit = [
		'g',
		'kg',
		'ml',
		'l',
		'tsp',
		'tbsp',
		'cup',
		'fl oz',
		'oz',
		'lb',
		'pinch',
		'piece'
	];

	// Typing narrows the list; a tap on an option takes it.
	await unit.fill('tb');
	await expect(list.getByRole('option')).toHaveText(['tbsp']);
	await list.getByRole('option', { name: 'tbsp' }).click();
	await expect(unit).toHaveValue('tbsp');
	await expect(list).toBeHidden();

	// A second tap on the field that kept its focus opens it again - with
	// every unit, not only the ones that match the value, and the current one
	// marked. A native datalist showed nothing here.
	await unit.click();
	await expect(list.getByRole('option')).toHaveText(everyUnit);
	await expect(list.getByRole('option', { name: 'tbsp' })).toHaveAttribute('aria-selected', 'true');
	const box = await list.boundingBox();
	expect(box!.x + box!.width).toBeLessThanOrEqual(360);
	await list.getByRole('option', { name: 'g', exact: true }).click();
	await expect(unit).toHaveValue('g');

	// The chevron opens it too, and the keys walk it from the field.
	await page.getByRole('button', { name: 'Show units' }).click();
	await expect(list.getByRole('option')).toHaveText(everyUnit);
	await unit.press('ArrowDown');
	await unit.press('Enter');
	await expect(unit).toHaveValue('kg');

	// Free text stays free: a unit of its own is kept as typed.
	await unit.fill('bunch');
	await expect(list).toBeHidden();
	await unit.press('Tab');
	await expect(unit).toHaveValue('bunch');
});

// Enter - a phone keyboard's "next" key - walks an ingredient: name, amount,
// unit. Only from the unit (or the note) does it start the next ingredient,
// and Enter that picks a unit from the list only picks it.
test('Enter walks an ingredient row before it adds the next', async ({ page }) => {
	await openNewRecipe(page);
	const ingredients = page.getByRole('list', { name: 'Ingredients' });
	const names = ingredients.getByRole('textbox', { name: 'Ingredient', exact: true });
	await expect(names).toHaveCount(1);

	await names.first().fill('Flour');
	await names.first().press('Enter');
	const amount = ingredients.getByRole('textbox', { name: 'Amount', exact: true }).first();
	await expect(amount).toBeFocused();
	await expect(names).toHaveCount(1);
	await amount.fill('200');
	await amount.press('Enter');
	const unit = ingredients.getByRole('combobox', { name: 'Unit', exact: true }).first();
	await expect(unit).toBeFocused();

	await unit.press('ArrowDown');
	await unit.press('Enter');
	await expect(unit).not.toHaveValue('');
	await expect(names).toHaveCount(1);
	await unit.press('Enter');
	await expect(names).toHaveCount(2);
	await expect(names.nth(1)).toBeFocused();
});

test('leaves the unit list shut when a scroll starts on the chevron', async ({ page }) => {
	await openNewRecipe(page);

	const unit = page.getByRole('combobox', { name: 'Unit', exact: true });
	const list = page.getByRole('listbox', { name: 'Unit suggestions' });
	const chevron = page.getByRole('button', { name: 'Show units' });

	// A finger that lands on the chevron and drags is a scroll: the browser
	// takes it over and cancels the pointer, and no click follows.
	const touch = { pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true };
	await chevron.dispatchEvent('pointerdown', touch);
	await chevron.dispatchEvent('pointercancel', touch);
	await expect(list).toBeHidden();
	await expect(unit).not.toBeFocused();

	// A tap still opens it.
	await chevron.click();
	await expect(list).toBeVisible();
	await expect(unit).toBeFocused();
	await chevron.click();
	await expect(list).toBeHidden();
});

test('sets the unit list apart from the fields in dark mode', async ({ page }) => {
	// The shadow that sets the list apart in light does not read on dark
	// surfaces, so the popover tokens have to carry it: a list in the fields'
	// own color and border melts into the rows below it.
	await page.emulateMedia({ colorScheme: 'dark' });
	await openNewRecipe(page);

	const unit = page.getByRole('combobox', { name: 'Unit', exact: true });
	await unit.click();
	const list = page.getByRole('listbox', { name: 'Unit suggestions' });
	await expect(list).toBeVisible();

	// The row's field box and the list's frame carry the colors; the input
	// and the listbox inside them are transparent.
	const style = (el: Element, frame: string) => {
		const box = frame === 'fieldset' ? el.closest('fieldset')! : el.parentElement!;
		const cs = getComputedStyle(box);
		return { background: cs.backgroundColor, border: cs.borderTopColor };
	};
	const field = await unit.evaluate(style, 'fieldset');
	const popover = await list.evaluate(style, 'parent');
	expect(popover.background).not.toBe(field.background);
	expect(popover.border).not.toBe(field.border);
});

// The search field suggests tags while it has focus. Picking one turns it
// into a filter, clears what was typed to find it and keeps the focus in the
// field, so the next tag is one more word away - on both layouts, phones
// having no row of every tag at all.
test('finds a tag through the search and picks it', async ({ page, isMobile }) => {
	const token = uniqueToken();
	const tag = `${token}soup`;
	await createRecipe(page, { ...loadFixture(1), title: `Tagged ${token}`, tags: [tag] });
	await createRecipe(page, { ...loadFixture(2), title: `Other ${token}`, tags: [`${token}stew`] });

	await page.goto('/');
	const field = searchField(page);
	await field.fill(`${token}s`);
	const list = page.getByRole('listbox', { name: 'Suggestions' });
	await expect(list.getByRole('option')).toHaveText([
		new RegExp(`Search for “${token}s” Title, ingredients, tags, description$`),
		/soup.*1$/,
		/stew.*1$/
	]);

	await list.getByRole('option', { name: new RegExp(`^${tag}`) }).click();
	await expect(page).toHaveURL(new RegExp(`tags=${tag}`));
	await expect(cards(page)).toHaveText([`Tagged ${token}`]);
	await expect(field).toHaveValue('');
	await expect(field).toBeFocused();
	await expect(list).toHaveCount(0);
	await expect(
		isMobile
			? page.getByRole('button', { name: `Remove filter ${tag}` })
			: page.getByRole('button', { name: new RegExp(`^${tag}`), pressed: true })
	).toBeVisible();
});

// Tags narrow with AND, so the suggestions only offer what still has a
// recipe beside the chosen ones, counted among those recipes.
test('suggests only tags that still match the chosen ones', async ({ page, isMobile }) => {
	const token = uniqueToken();
	const [a, b, c] = [`${token}a`, `${token}b`, `${token}c`];
	await createRecipe(page, { ...loadFixture(1), title: `Both ${token}`, tags: [a, b] });
	await createRecipe(page, { ...loadFixture(2), title: `Only A ${token}`, tags: [a] });
	await createRecipe(page, { ...loadFixture(3), title: `Only C ${token}`, tags: [c] });

	await page.goto(`/?tags=${a}`);
	await expect(cards(page)).toHaveCount(2);
	await searchField(page).fill(token);
	const list = page.getByRole('listbox', { name: 'Suggestions' });
	await expect(
		list.getByRole('option', { name: new RegExp(`^${a}`), selected: true })
	).toBeVisible();
	await expect(list.getByRole('option', { selected: true })).toHaveCount(1);
	await expect(list.getByRole('option', { name: new RegExp(`^${b}`) })).toHaveText(/1$/);
	await expect(list.getByRole('option', { name: new RegExp(`^${c}`) })).toHaveCount(0);
	// The chosen tag leads, right under the text row - and on desktop the row
	// of tags too, however it ranks by count.
	await expect(list.getByRole('option').nth(1)).toHaveAccessibleName(new RegExp(`^${a}`));
	if (!isMobile) {
		await page.keyboard.press('Escape');
		await expect(
			page.getByRole('main').getByRole('button', { pressed: true }).first()
		).toHaveAccessibleName(new RegExp(`^${a}`));
		await expect(
			page
				.getByRole('main')
				.getByRole('button', { pressed: false })
				.filter({ hasText: token })
				.first()
		).toHaveAccessibleName(new RegExp(`^${b}`));
	}
});

// The server only counts tags of recipes the filters still match, so a
// chosen tag that matches nothing - a link to a tag since removed - would
// drop out of the list it is drawn from. It has to stay on screen, or
// nothing would say what is emptying the grid, and stay one tap from gone.
test('keeps a chosen tag on screen when it matches nothing', async ({ page, isMobile }) => {
	const gone = `${uniqueToken()}gone`;
	await page.goto(`/?tags=${gone}`);
	const chip = isMobile
		? page.getByRole('button', { name: `Remove filter ${gone}` })
		: page.getByRole('button', { name: gone, pressed: true });
	await expect(chip).toBeVisible();
	await chip.click();
	await expect(page).not.toHaveURL(/tags=/);
});

// What the filter panel sets stands on the page as light chips: tapping one
// opens the panel, its × drops just that filter.
test("shows the panel's filters as chips", async ({ page }) => {
	// Wide enough that nothing folds, so this checks the chips themselves;
	// the folding has a test of its own below.
	await page.setViewportSize({ width: 1024, height: 800 });
	await page.goto('/?maxMinutes=30&favorites=true');

	await page.getByRole('button', { name: 'Remove filter Favorites' }).click();
	await expect(page).not.toHaveURL(/favorites=/);
	await expect(page).toHaveURL(/maxMinutes=30/);
	await expect(page.getByRole('button', { name: 'Remove filter Favorites' })).toHaveCount(0);

	await page.getByRole('button', { name: /^up to 30/ }).click();
	await expect(page.getByRole('dialog')).toBeVisible();
});

// On a phone the panel's chips and the chosen tags fold into one bar once
// they would need a second line - not merely because there are several.
test("folds the panel's filters only when the row runs out of room", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 780 });

	await page.goto('/?maxMinutes=180');
	await expect(page.getByRole('button', { name: 'Remove filter up to 3 hr' })).toBeVisible();
	await expect(page.getByRole('button', { name: /^\d active/ })).toHaveCount(0);

	const tag = uniqueToken();
	// No author: on a phone their band, not a chip, says who (see the band's test).
	await page.goto(`/?maxMinutes=90&favorites=true&tags=${tag},${uniqueToken()}`);
	// The tags fold in with the filters, and the bar counts them too.
	const folded = page.getByRole('button', { name: /^4 active/ });
	await expect(folded).toBeVisible();
	await expect(page.getByRole('button', { name: 'Remove filter Favorites' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: `Remove filter ${tag}` })).toHaveCount(0);

	await folded.click();
	await expect(page.getByRole('button', { name: 'Remove filter Favorites' })).toBeVisible();
	await expect(page.getByRole('button', { name: `Remove filter ${tag}` })).toBeVisible();
	await page.getByRole('button', { name: 'Less', exact: true }).click();
	await expect(folded).toBeVisible();
});

// The folded bar's "All" clears the filters and the tags at once - and
// leaves the order, which is not a filter, and the search text, which the
// bar does not show.
test('clears every filter from the folded bar', async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto(`/?q=zz&maxMinutes=90&favorites=true&tags=${uniqueToken()}&sort=title`);
	// Three filters - the order is not counted as one.
	await expect(page.getByRole('button', { name: /^3 active/ })).toBeVisible();
	await page.getByRole('button', { name: 'Clear filters and tags' }).click();
	await expect(page).not.toHaveURL(/maxMinutes=|favorites=|tags=/);
	await expect(page).toHaveURL(/sort=title/);
	await expect(page).toHaveURL(/q=zz/);
	await expect(page.getByRole('button', { name: /active/ })).toHaveCount(0);
});

// Tags alone fold too, once they no longer fit on one line.
test('folds the chosen tags alone when they run out of room', async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 780 });
	const tags = [0, 1, 2].map((i) => `${uniqueToken()}-long-tag-${i}`);
	await page.goto(`/?tags=${tags.join(',')}`);
	await expect(page.getByRole('button', { name: /^3 active/ })).toBeVisible();
	await expect(page.getByRole('button', { name: `Remove filter ${tags[0]}` })).toHaveCount(0);
});

// On desktop the panel's filters open the tag row in a tray of their own;
// unfolded, the tags wrap under it rather than standing in a column beside it.
test('wraps the unfolded tag row under the filters', async ({ page, isMobile }) => {
	test.skip(isMobile, 'phones have no row of every tag');
	await page.setViewportSize({ width: 1024, height: 800 });
	await page.route(
		(url) => url.pathname === '/api/v1/tags',
		(route) =>
			route.fulfill({
				json: {
					items: Array.from({ length: 16 }, (_, i) => ({ name: `wrap-tag-${i}`, count: 9 }))
				}
			})
	);
	await page.goto('/?maxMinutes=180');
	await page.getByRole('button', { name: /^\+\d+ more$/ }).click();

	const filter = await page.getByRole('button', { name: /^up to 3 hr/ }).boundingBox();
	const last = await page.getByRole('button', { name: /^wrap-tag-15/ }).boundingBox();
	// A later line starts where the filters do, at the row's left edge.
	const lefts = await page
		.getByRole('button', { name: /^wrap-tag-/ })
		.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
	expect(last!.y).toBeGreaterThan(filter!.y + filter!.height);
	expect(Math.min(...lefts)).toBeLessThanOrEqual(Math.round(filter!.x));
});

// A chip removes itself when used. The keyboard's focus moves on to the
// control now in its place instead of falling back to the page.
test('keeps the keyboard in the chip row when a filter is removed', async ({ page, isMobile }) => {
	test.skip(isMobile, 'keyboard focus');
	await page.goto('/?maxMinutes=30&favorites=true');
	const remove = page.getByRole('button', { name: 'Remove filter Favorites' });
	await remove.focus();
	await page.keyboard.press('Enter');
	await expect(page).not.toHaveURL(/favorites=/);
	await expect(page.getByRole('button', { name: /^Remove filter up to 30/ })).toBeFocused();

	// Unfolding hands the focus to the first chip it reveals, folding back to
	// the folded chip.
	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto(`/?maxMinutes=90&favorites=true&tags=${uniqueToken()},${uniqueToken()}`);
	const folded = page.getByRole('button', { name: /^4 active/ });
	await folded.focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('button', { name: /^up to 1 hr 30/ })).toBeFocused();
	await page.getByRole('button', { name: 'Less', exact: true }).focus();
	await page.keyboard.press('Enter');
	await expect(folded).toBeFocused();

	// "All" leaves only the order's chip, and the focus on its label - not on
	// its ×, which a second Enter would take the order away with.
	await page.goto(`/?maxMinutes=90&favorites=true&tags=${uniqueToken()}&sort=title`);
	await page.getByRole('button', { name: 'Clear filters and tags' }).focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('button', { name: 'A–Z', exact: true })).toBeFocused();
});

// The search field is a combobox: the arrow keys walk the suggestions while
// the focus stays in the field, Enter takes the highlighted tag, and Escape
// closes the list without touching what was typed.
test('walks the tag suggestions with the keyboard', async ({ page }) => {
	const token = uniqueToken();
	const tag = `${token}kb`;
	await createRecipe(page, { ...loadFixture(1), title: `Keyed ${token}`, tags: [tag] });

	await page.goto('/');
	const field = searchField(page);
	await field.fill(token);
	const list = page.getByRole('listbox', { name: 'Suggestions' });
	await expect(list.getByRole('option')).toHaveCount(2);

	await field.press('Escape');
	await expect(list).toHaveCount(0);
	await expect(field).toHaveValue(token);

	await field.press('ArrowDown');
	await field.press('ArrowDown');
	const option = list.getByRole('option', { name: new RegExp(`^${tag}`) });
	await expect(field).toHaveAttribute('aria-activedescendant', (await option.getAttribute('id'))!);
	await field.press('Enter');
	await expect(page).toHaveURL(new RegExp(`tags=${tag}`));
	await expect(field).toHaveValue('');
	await expect(field).toBeFocused();
});

// The suggestions' tags are counted without the search text, so typing must
// not refetch them on every keystroke; only a change of the other filters
// does. (The desktop row's own list follows the text - a separate request.)
test('does not refetch the suggested tags while typing', async ({ page }) => {
	const plain: string[] = [];
	page.on('request', (request) => {
		const url = new URL(request.url());
		if (url.pathname === '/api/v1/tags' && !url.searchParams.has('q')) {
			plain.push(url.search);
		}
	});
	await page.goto('/');
	await expect.poll(() => plain.length).toBe(1);
	await search(page, 'some');
	await search(page, 'something else');
	expect(plain).toHaveLength(1);
	await page.goto('/?maxMinutes=30');
	await expect.poll(() => plain.length).toBe(2);
});

// A pick from the desktop row keeps the search text, so the row counts its
// tags under that text too - the suggestions, whose pick clears it, do not.
test('counts the desktop row under the search text', async ({ page, isMobile }) => {
	test.skip(isMobile, 'phones have no row of every tag');
	const token = uniqueToken();
	const [a, b] = [`${token}a`, `${token}b`];
	await createRecipe(page, { ...loadFixture(1), title: `${token}one`, tags: [a, b] });
	await createRecipe(page, { ...loadFixture(2), title: `${token}two`, tags: [a] });

	await page.goto('/');
	await search(page, `${token}one`);
	await expect(cards(page)).toHaveText([`${token}one`]);
	await expect(page.getByRole('main').getByRole('button', { name: a, exact: false })).toHaveText(
		new RegExp(`^\\s*${a}\\s*1\\s*$`)
	);

	// The suggestions count without the text, since a pick there clears it.
	// Checked there rather than on the full row: in the suite's shared
	// database the unfiltered row folds, and this tag may sit past the fold.
	await searchField(page).fill(token);
	await expect(
		page
			.getByRole('listbox', { name: 'Suggestions' })
			.getByRole('option', { name: new RegExp(`^${a}`) })
	).toHaveText(new RegExp(`${a}\\s*2\\s*$`));
});

// The order a reader picks is remembered on the device and applied wherever
// the address names none; picking the default again forgets it.
test('remembers the chosen order', async ({ page, isMobile }) => {
	await page.goto('/');
	if (isMobile) {
		await page.getByRole('button', { name: 'Filters' }).click();
	}
	await page.getByRole('button', { name: 'Sort by' }).click();
	await page.getByRole('option', { name: 'A–Z' }).click();
	await expect(page).toHaveURL(/sort=title/);

	await page.goto('/');
	await expect(page).toHaveURL(/sort=title/);

	if (isMobile) {
		await page.getByRole('button', { name: 'Back to “Newest first”' }).click();
	} else {
		await page.getByRole('button', { name: 'Sort by' }).click();
		await page.getByRole('option', { name: 'Newest first' }).click();
	}
	await expect(page).not.toHaveURL(/sort=/);
	await page.goto('/');
	await expect(page).not.toHaveURL(/sort=/);
});

// A link that names an order applies it, but does not make it the reader's.
test('does not remember an order a link brought', async ({ page }) => {
	await page.goto('/?sort=tasty');
	await expect(page).toHaveURL(/sort=tasty/);
	await page.goto('/');
	await expect(page).not.toHaveURL(/sort=/);
});

// A link naming the order the default comes out as keeps it over a
// remembered one: it reads as the default, not as a bare `/`.
test('keeps the default order a link names over a remembered one', async ({ page }) => {
	await page.goto('/');
	await page.evaluate(() => localStorage.setItem('rezepte-sort', 'title'));
	await page.goto('/?sort=created');
	await page.waitForLoadState('networkidle');
	await expect(page).not.toHaveURL(/sort=title/);
});

// The default order is by creation: editing an older recipe does not bump it
// above a newer one; "Recently changed" stays a choice of its own.
test('lists the newest created recipe first, not the last edited', async ({ page }) => {
	const token = uniqueToken();
	// Timestamps have second resolution: each step waits for the next one,
	// or a tie would fall to the id and prove nothing.
	const older = await createRecipe(page, {
		...loadFixture(1),
		title: `Older ${token}`,
		tags: [token]
	});
	await page.waitForTimeout(1100);
	await createRecipe(page, { ...loadFixture(2), title: `Newer ${token}`, tags: [token] });
	await page.waitForTimeout(1100);
	const put = await page.request.put(`/api/v1/recipes/${older.id}`, {
		data: { ...loadFixture(1), title: `Older ${token}`, tags: [token], description: 'Edited' }
	});
	expect(put.ok(), `PUT recipe failed: ${put.status()} ${await put.text()}`).toBeTruthy();

	await page.goto(`/?tags=${token}`);
	await expect(cards(page)).toHaveText([`Newer ${token}`, `Older ${token}`]);
	await page.goto(`/?tags=${token}&sort=updated`);
	await expect(cards(page)).toHaveText([`Older ${token}`, `Newer ${token}`]);
});

// Letting go of a link's order on a phone drops it for this view only; the
// reader's own remembered order is still there on the next visit.
test("keeps the remembered order when a link's chip is cleared", async ({ page, isMobile }) => {
	test.skip(!isMobile, "the chip is the phone's");
	await page.goto('/');
	await page.evaluate(() => localStorage.setItem('rezepte-sort', 'title'));
	await page.goto('/?sort=tasty');
	await page.getByRole('button', { name: 'Back to “Newest first”' }).click();
	await expect(page).not.toHaveURL(/sort=/);
	await page.goto('/');
	await expect(page).toHaveURL(/sort=title/);
});

// On a phone the sort control lives in the panel, so an order other than the
// default stands as a chip ahead of the filters; desktop shows it beside the
// search already.
test('shows a changed order as a chip on phones', async ({ page, isMobile }) => {
	await page.goto('/?sort=tasty');
	const chip = page.getByRole('button', { name: 'Tastiest', exact: true });
	if (!isMobile) {
		await expect(chip).toHaveCount(0);
		return;
	}
	await expect(chip).toBeVisible();
	await chip.click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Back to “Newest first”' }).click();
	await expect(page).not.toHaveURL(/sort=/);
	await expect(chip).toHaveCount(0);
});

// The filter panel draws its own scrollbar and keeps it in view whenever
// there is more to scroll: iOS and macOS show the system's only while it moves.
test('keeps a scrollbar in view while the filter panel scrolls', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'a phone-height sheet');
	// No author section: the shared database collects people, and the panel's
	// height must not depend on how many other tests made.
	await page.route(
		(url) => url.pathname === '/api/v1/authors',
		(route) => route.fulfill({ json: { items: [] } })
	);
	await page.setViewportSize({ width: 360, height: 900 });
	await page.goto('/');
	await page.getByRole('button', { name: 'Filters', exact: true }).click();
	const bar = page.getByRole('dialog').locator('[data-scrollbar]');
	// Everything fits: nothing to scroll, no bar.
	await expect(page.getByRole('dialog')).toBeVisible();
	await expect(bar).toHaveCount(0);

	// The sheet grows to most of the screen, so at 360x480 it still holds
	// everything; 400 tall leaves the list some 80 px short.
	await page.setViewportSize({ width: 360, height: 400 });
	await expect(bar).toBeVisible();
	// The thumb starts at the top of its track and follows the list down.
	const offset = () =>
		bar.evaluate((el) => {
			const thumb = el.firstElementChild as HTMLElement;
			return thumb.getBoundingClientRect().top - el.getBoundingClientRect().top;
		});
	expect(await offset()).toBe(0);
	await page
		.getByRole('dialog')
		.locator('.overflow-y-auto')
		.evaluate((el) => (el.scrollTop = el.scrollHeight));
	await expect.poll(offset).toBeGreaterThan(0);
});

// The overview is a masonry: cards as tall as their content, each placed in
// the shortest column. Boxes come from the layout (`offset*`), not from
// `boundingBox`, so a card tilted under the pointer does not count as moved,
// and are relative to the grid: the JS fallback positions its cards inside it,
// native `grid-lanes` leaves the offset parent further up.
type Box = { title: string; x: number; y: number; width: number; height: number };

function cardBoxes(page: Page): Promise<Box[]> {
	return page.getByRole('main').evaluate((main) =>
		[...main.querySelectorAll<HTMLElement>('article')].map((card) => {
			const grid = card.parentElement!;
			const own = card.offsetParent === grid;
			return {
				title: card.querySelector('h3')!.textContent!.trim(),
				x: card.offsetLeft - (own ? 0 : grid.offsetLeft),
				y: card.offsetTop - (own ? 0 : grid.offsetTop),
				width: card.offsetWidth,
				height: card.offsetHeight
			};
		})
	);
}

// One expect for all pairs: an expect per pair cost the 300-card test 40s.
function expectNoOverlap(boxes: Box[]) {
	const overlaps: string[] = [];
	for (const [i, a] of boxes.entries()) {
		for (const b of boxes.slice(i + 1)) {
			const apart =
				a.x + a.width <= b.x ||
				b.x + b.width <= a.x ||
				a.y + a.height <= b.y ||
				b.y + b.height <= a.y;
			if (!apart) overlaps.push(`${a.title} overlaps ${b.title}`);
		}
	}
	expect(overlaps).toEqual([]);
}

/** Waits until two reads of the layout agree: the masonry places a resize on the next frame. */
async function settledBoxes(page: Page, timeout?: number): Promise<Box[]> {
	let last = '';
	await expect
		.poll(
			async () => {
				const now = JSON.stringify(await cardBoxes(page));
				const same = now === last;
				last = now;
				return same;
			},
			{ timeout }
		)
		.toBe(true);
	return JSON.parse(last) as Box[];
}

function card(page: Page, title: string): Locator {
	return page.getByRole('article', { name: title, exact: true });
}

test('a recipe without a photo is a text card', async ({ page, isMobile }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(2), title: `Pesto ${token}`, tags: [`${token}t`] });
	const photo = await createRecipe(page, { ...loadFixture(3), title: `Photo ${token}` });
	await uploadImage(page, photo.id, tinyPng([200, 120, 40], 400, 300));
	const long = await createRecipe(page, {
		...loadFixture(4),
		title: `Schwarzwälderkirschtorte ${token}`
	});

	await page.goto(`/?q=${token}`);
	// A 24-letter compound wraps or hyphenates inside the card; the title's
	// clamp would crop it silently, so the title must not scroll sideways.
	const title = card(page, long.title).locator('h3');
	await expect(title).toBeVisible();
	expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	const text = card(page, `Pesto ${token}`);
	await expect(text).toBeVisible();
	await expect(text.locator('img[src*="/images/"]')).toHaveCount(0);
	const drawing = await text.locator('svg[data-motif]').boundingBox();
	// On a two-column phone the drawing keeps to a fixed height, so it never
	// makes the cover the tallest card.
	if (isMobile) expect(drawing!.height).toBeLessThanOrEqual(64);
	await expect(text.getByText(`${token}t`)).toBeVisible();
	// The summary stands under a text card's title, two lines at most; a
	// photo card leaves it out. A cut subtitle keeps an invisible copy of
	// the whole text beside it, which holds the card's height.
	const subtitle = text.locator('p.italic:not([aria-hidden])');
	await expect(subtitle).toBeVisible();
	expect(await subtitle.evaluate((p) => getComputedStyle(p).webkitLineClamp)).toBe('2');

	const pictured = card(page, `Photo ${token}`);
	await expect(pictured.locator('img[src*="/images/"]')).toBeVisible();
	await expect(pictured.locator('p.italic')).toHaveCount(0);
});

// A title that needs more than three lines is cut by hand (RecipeCard's
// `watchCut`): the cut fills all three lines, ends in "…" never right after
// a hyphen, and the whole title stays the link's name. The subtitle is cut
// the same way at two lines.
test('a title too long for its card is cut and fills its lines', async ({ page }) => {
	const token = uniqueToken();
	const words =
		'Sauerkrautauflauf mit Kartoffelpüree, Speckwürfeln, Röstzwiebeln, Bergkäse und Schnittlauch';
	const word = 'Grundstücksverkehrsgenehmigungszuständigkeitsübertragung';
	for (const title of [words, word]) {
		await createRecipe(page, {
			...loadFixture(2),
			title,
			tags: [token],
			description:
				'Ein langer erster Satz über das Gericht, der beschreibt, wie es schmeckt und wann man es kocht, und noch weiter geht.'
		});
	}
	await page.setViewportSize({ width: 320, height: 900 });
	await page.goto(`/?tags=${token}`);
	await expect(cards(page)).toHaveCount(2);

	for (const title of [words, word]) {
		const article = page.getByRole('article', { name: title, exact: true });
		await expect(article.getByRole('link', { name: title, exact: true })).toBeVisible();
		const cut = article.locator('p[data-cut]').first();
		await expect(cut).toHaveText(/…$/);
		expect(await cut.textContent(), title).not.toMatch(/[-‐‑]\s*…$/);
		const measured = await article.evaluate((card) => {
			const lines = (el: Element) => {
				const style = getComputedStyle(el);
				return (el.clientHeight - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight);
			};
			const h3 = card.querySelector('h3')!;
			const subtitle = card.querySelector('p.italic:not([aria-hidden])')!;
			return {
				title: lines(h3),
				subtitle: lines(subtitle),
				layers: [...card.querySelectorAll('p[data-cut]')].map((el) => Math.round(lines(el)))
			};
		});
		expect(measured.title, title).toBeLessThanOrEqual(3.05);
		expect(measured.subtitle, title).toBeLessThanOrEqual(2.05);
		// The title's cut and the subtitle's, each filling every line.
		expect(measured.layers, title).toEqual([3, 2]);
	}
});

test('photo cards keep their photo’s shape', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(2), title: `Tall ${token}` });
	await uploadImage(page, recipe.id, tinyPng([40, 120, 200], 1200, 1600));

	await page.goto(`/?q=${token}`);
	const img = card(page, `Tall ${token}`).locator('img[src*="/images/"]');
	await expect(img).toBeVisible();
	// 3:4 is taller than the 4:5 a card allows, so the tile stops at 4:5, on
	// a phone as on a desktop.
	const { width, height } = await img.evaluate((el) => ({
		width: el.getBoundingClientRect().width,
		height: el.getBoundingClientRect().height
	}));
	expect(Math.abs(height - width * 1.25)).toBeLessThan(2);
});

test('cards never overlap and keep their place when more load', async ({ page }) => {
	test.setTimeout(90_000);
	const token = uniqueToken();
	for (let i = 0; i < 30; i++) {
		const recipe = await createRecipe(page, {
			...loadFixture(i % 10),
			title: `Masonry ${i} ${token}`,
			tags: i % 4 === 0 ? [] : [`${token}${i}`]
		});
		if (i % 3 === 0) {
			const sizes = [
				[400, 300],
				[300, 400],
				[640, 360]
			] as const;
			const [w, h] = sizes[(i / 3) % 3];
			await uploadImage(page, recipe.id, tinyPng([200, 120, 40], w, h));
		}
	}

	await page.goto(`/?q=${token}`);
	await expect(page.getByRole('main').locator('article')).toHaveCount(24);
	const before = await settledBoxes(page);
	expectNoOverlap(before);

	// Read at the very bottom, where a page that got shorter would have to
	// pull everything down: the last page takes the button away, but not its
	// row, so the reader stays exactly where they were.
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	const scrolled = await page.evaluate(() => scrollY);
	await page.getByRole('button', { name: 'Load more' }).click();
	await expect(page.getByRole('main').locator('article')).toHaveCount(30);
	await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
	expect(await page.evaluate(() => scrollY)).toBe(scrolled);
	const after = await settledBoxes(page);
	expect(after.slice(0, 24)).toEqual(before);
	expectNoOverlap(after);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

	// The URL now names page 2; a reload brings back both pages, not page 2 alone.
	await expect(page).toHaveURL(/[?&]page=2/);
	await page.reload();
	await expect(page.getByRole('main').locator('article')).toHaveCount(30);
});

// The Firefox fallback once used 1px grid rows, which Gecko caps at 10 000
// lines; the list is mocked tall enough to cross that, and nothing may stack.
test('cards never overlap in a list taller than 10 000px', async ({ page }) => {
	const token = uniqueToken();
	for (const i of [1, 2, 3]) {
		await createRecipe(page, { ...loadFixture(i), title: `Tall list ${i} ${token}` });
	}
	await page.route(
		(url) => url.pathname === '/api/v1/recipes',
		async (route) => {
			const body = await (await route.fetch()).json();
			const items = Array.from({ length: 300 }, (_, i) => {
				const source = body.items[i % body.items.length];
				return {
					...source,
					id: `${source.id.slice(0, -4)}${String(i).padStart(4, '0')}`,
					slug: `${source.slug}-${i}`,
					title: `${source.title} ${i}`
				};
			});
			await route.fulfill({ json: { ...body, items, total: 300, limit: 300 } });
		}
	);

	// 300 cards keep a phone WebKit busy for seconds on CI's four shared
	// cores: with the 5s default the locator got two answers before it gave
	// up. The test is about where the cards land, not how fast.
	test.setTimeout(60_000);
	await page.goto(`/?q=${token}`);
	await expect(page.getByRole('main').locator('article')).toHaveCount(300, { timeout: 20_000 });
	const boxes = await settledBoxes(page, 20_000);
	expect(Math.max(...boxes.map((box) => box.y + box.height))).toBeGreaterThan(10_000);
	expectNoOverlap(boxes);
});

test('a broken cover becomes a text card', async ({ page }) => {
	const token = uniqueToken();
	const broken = await createRecipe(page, { ...loadFixture(4), title: `Broken ${token}` });
	await uploadImage(page, broken.id, tinyPng([200, 120, 40], 400, 300));
	for (const i of [1, 2, 3]) {
		await createRecipe(page, { ...loadFixture(i), title: `Beside ${i} ${token}` });
	}
	await page.route(`**/images/${broken.id}/**`, (route) => route.fulfill({ status: 404 }));

	await page.goto(`/?q=${token}`);
	const text = card(page, `Broken ${token}`);
	await expect(text.locator('svg[data-motif]')).toBeVisible();
	await expect(text.locator('img[src*="/images/"]')).toHaveCount(0);
	expectNoOverlap(await settledBoxes(page));
});

test('cards re-flow when the window crosses md', async ({ page, isMobile }) => {
	test.skip(isMobile, 'sets both widths itself');
	const token = uniqueToken();
	for (const i of [1, 2, 3, 4, 5]) {
		await createRecipe(page, { ...loadFixture(i), title: `Reflow ${i} ${token}` });
	}

	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`/?q=${token}`);
	await expect(page.getByRole('main').locator('article')).toHaveCount(5);
	expectNoOverlap(await settledBoxes(page));

	await page.setViewportSize({ width: 360, height: 780 });
	const boxes = await settledBoxes(page);
	expectNoOverlap(boxes);
	expect(new Set(boxes.map((box) => box.x)).size).toBe(2);
});

test('cards re-flow when a filter shortens the list', async ({ page, isMobile }) => {
	test.skip(isMobile, 'phones have no row of every tag; see the suggestion tests');
	const token = uniqueToken();
	const tag = `${token}a`;
	for (const i of [1, 2, 3, 4, 5, 6]) {
		await createRecipe(page, {
			...loadFixture(i),
			title: `Shorten ${i} ${token}`,
			// Every other one keeps the tag, so the survivors start low in
			// their columns and must move up.
			tags: i % 2 === 0 ? [tag] : [`${token}b`]
		});
	}
	// As in "narrows the grid with a tag chip": pinned, so the fresh tag's
	// chip is not pushed past the fold by the shared database's tags.
	await page.route(
		(url) => url.pathname === '/api/v1/tags',
		(route) =>
			route.fulfill({
				json: {
					items: [
						{ name: tag, count: 3 },
						{ name: `${token}b`, count: 3 }
					]
				}
			})
	);

	await page.goto('/');
	await search(page, token);
	await expect(cards(page)).toHaveCount(6);
	await settledBoxes(page);
	await page.getByRole('button', { name: tag }).click();
	await expect(cards(page)).toHaveCount(3);

	const boxes = await settledBoxes(page);
	expectNoOverlap(boxes);
	// The first row sits at the grid's top edge.
	expect(Math.min(...boxes.map((box) => box.y))).toBe(0);
});

// The facts (RecipeCard): the time whole with its clock, the marks at the
// right end of its line or of the tags' line, and only whole tags, the rest
// counted as "+n".
test('the marks end the facts and the tags show whole', async ({ page, isMobile }) => {
	const token = uniqueToken();
	// Short enough that a phone's text card shows at least one whole tag.
	const tags = ['soup', 'stew', 'pot', 'veg', 'easy', 'fish'].map(
		(tag) => `${tag}${token.slice(-4)}`
	);
	const photo = await createRecipe(page, { ...loadFixture(3), title: `Gap ${token}`, tags });
	await uploadImage(page, photo.id, tinyPng([200, 120, 40], 400, 300));
	await createRecipe(page, { ...loadFixture(2), title: `Gap plain ${token}`, tags });
	await page.goto(`/?q=${token}`);

	for (const title of [`Gap ${token}`, `Gap plain ${token}`]) {
		const article = card(page, title);
		const time = article.locator('[data-time]');
		await expect(time, title).toBeVisible();
		expect(await time.evaluate((el) => el.scrollWidth <= el.clientWidth), title).toBe(true);
		const timeBox = await time.boundingBox();
		const initials = await article.getByRole('button', { name: /^Added by/ }).boundingBox();
		expect(initials!.x, title).toBeGreaterThanOrEqual(timeBox!.x + timeBox!.width);
		const box = await article.boundingBox();
		expect(initials!.x + initials!.width, title).toBeLessThanOrEqual(box!.x + box!.width);
		// A phone's photo card leaves the tags out.
		if (isMobile && title === `Gap ${token}`) continue;
		const line = article.locator('p:has([data-tag])');
		const { shown, inside, more } = await line.evaluate((p) => {
			const visible = [...p.querySelectorAll<HTMLElement>('[data-tag]')].filter(
				(tag) => getComputedStyle(tag).visibility === 'visible'
			);
			const right = p.getBoundingClientRect().right;
			const plus = p.querySelector<HTMLElement>('[data-more]')!;
			return {
				shown: visible.length,
				inside: visible.every((tag) => tag.getBoundingClientRect().right <= right + 0.5),
				more: getComputedStyle(plus).visibility === 'visible' ? plus.textContent : null
			};
		});
		expect(inside, title).toBe(true);
		expect(shown, title).toBeGreaterThan(0);
		expect(more, title).toBe(shown < tags.length ? `+${tags.length - shown}` : null);
	}
});

// Without time and tags the marks have no facts line: they end the last
// line - the subtitle's, or the title's without one - or stand below it,
// inside the card and never over the text; the subtitle keeps its width.
// Centered on a subtitle's last line, the marks are taller than it and may
// reach a few pixels into the line above's descender room, never further.
test('a card without facts sets its marks after its last line', async ({ page }) => {
	const token = uniqueToken();
	const bare = {
		...loadFixture(2),
		prepMinutes: null,
		cookMinutes: null,
		tags: []
	};
	const long = `Grandmother's slow Sunday roast with dumplings and red cabbage ${token}`;
	await createRecipe(page, { ...bare, title: long, description: '' });
	const sub = `Subtitled roast with dumplings and red cabbage ${token}`;
	await createRecipe(page, { ...bare, title: sub });
	await page.goto(`/?q=${token}`);

	for (const [title, text] of [
		[long, 'h3'],
		[sub, 'p.italic']
	]) {
		const article = card(page, title);
		await expect(article.locator('h3')).toBeVisible();
		await expect(article.locator('[data-time]')).toHaveCount(0);
		const result = await article.evaluate((el, selector) => {
			const box = el.getBoundingClientRect();
			const marks = el.querySelector('button[aria-label^="Added by"]')!.getBoundingClientRect();
			// What the reader sees: a title cut to three lines shows its cut on a
			// layer of its own, while the full title below it stays transparent
			// and runs past the clamp.
			const words =
				(selector === 'h3' ? el.querySelector<HTMLElement>('p[data-cut]') : null) ??
				el.querySelector<HTMLElement>(selector)!;
			const range = document.createRange();
			range.selectNodeContents(words);
			const overlaps = [...range.getClientRects()].some(
				(line) =>
					line.width > 0 &&
					line.right > marks.left &&
					line.left < marks.right &&
					Math.min(line.bottom, marks.bottom) - Math.max(line.top, marks.top) > 6
			);
			return {
				inside: marks.right <= box.right && marks.bottom <= box.bottom,
				below: marks.top >= el.querySelector('h3')!.getBoundingClientRect().top,
				overlaps,
				fullWidth: words.getBoundingClientRect().width >= words.parentElement!.clientWidth - 1
			};
		}, text);
		expect(result, title).toEqual({ inside: true, below: true, overlaps: false, fullWidth: true });
	}
});

// A title that fills its line leaves the marks no room on it: it breaks
// earlier instead, so they end its new last line, both of its layers break
// alike, and the card grows no taller than with the marks on a line below.
test('a card without facts wraps its title early to keep its marks', async ({ page }, info) => {
	test.skip(info.project.name === 'mobile', 'sets its own width, as the desktop project does');
	const token = uniqueToken();
	const title = 'Kartoffelsalat nach Oma';
	await createRecipe(page, {
		...loadFixture(2),
		prepMinutes: null,
		cookMinutes: null,
		tags: [],
		title: `Wrap ${token}`,
		description: ''
	});
	// One line without the marks, not with them, on the desktop card; the
	// token the search needs would change the line.
	await page.route(
		(url) => url.pathname === '/api/v1/recipes',
		async (route) => {
			const body = await (await route.fetch()).json();
			for (const item of body.items) if (item.title === `Wrap ${token}`) item.title = title;
			await route.fulfill({ json: body });
		}
	);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto(`/?q=${token}`);
	const article = card(page, title);
	await expect(article.locator('h3')).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
	await expect
		.poll(() =>
			article.evaluate((el) => {
				const h3 = el.querySelector('h3')!;
				const block = h3.parentElement!;
				const marks = block.lastElementChild!.getBoundingClientRect();
				const rects = (node: Element) => {
					const range = document.createRange();
					range.selectNodeContents(node);
					return [...range.getClientRects()].filter((line) => line.width > 0);
				};
				const lines = rects(h3);
				const last = Math.max(...lines.map((line) => line.bottom));
				const lastLine = lines.filter((line) => line.bottom === last);
				// The fallback: the title as wide as its cell, the marks below it.
				const bare = h3.cloneNode(true) as HTMLElement;
				bare.style.cssText = `position:absolute;visibility:hidden;width:${getComputedStyle(h3).width};padding-inline-end:0`;
				block.append(bare);
				const fallback = bare.offsetHeight + 4 + marks.height;
				bare.remove();
				const right = (node: Element) => rects(node).map((line) => Math.round(line.right));
				return {
					onLastLine: lastLine.some(
						(line) => Math.min(line.bottom, marks.bottom) - Math.max(line.top, marks.top) > 0
					),
					clear: lines.every(
						(line) =>
							line.right <= marks.left ||
							Math.min(line.bottom, marks.bottom) - Math.max(line.top, marks.top) <= 6
					),
					sameBreaks:
						JSON.stringify(right(h3)) === JSON.stringify(right(block.querySelector('p')!)),
					noTaller: block.getBoundingClientRect().height <= fallback + 1
				};
			})
		)
		.toEqual({ onLastLine: true, clear: true, sameBreaks: true, noTaller: true });
});

// On a 320px phone a word breaks to keep the marks on the last line, and a
// title cut at its third line leaves them room after its "…": they never
// stand on a line alone, never over the text, and the cut keeps the clamp.
test('a card without facts keeps its marks on a broken or cut last line', async ({
	page
}, info) => {
	test.skip(info.project.name === 'mobile', 'sets its own width, as the desktop project does');
	const token = uniqueToken();
	// One word, and 60 letters with no place to hyphenate.
	const titles = ['Linsensuppe', 'Qwrtzplkxv'.repeat(6)];
	for (const [i] of titles.entries()) {
		await createRecipe(page, {
			...loadFixture(2),
			prepMinutes: null,
			cookMinutes: null,
			tags: [],
			title: `Word${i} ${token}`,
			description: ''
		});
	}
	await page.route(
		(url) => url.pathname === '/api/v1/recipes',
		async (route) => {
			const body = await (await route.fetch()).json();
			for (const item of body.items) {
				const i = titles.findIndex((_, n) => item.title === `Word${n} ${token}`);
				if (i >= 0) item.title = titles[i];
			}
			await route.fulfill({ json: body });
		}
	);
	await page.setViewportSize({ width: 320, height: 800 });
	await page.goto(`/?q=${token}`);
	await page.evaluate(() => document.fonts.ready);
	for (const title of titles) {
		const article = card(page, title);
		await expect(article.locator('h3')).toBeVisible();
		await expect
			.poll(
				() =>
					article.evaluate((el) => {
						const h3 = el.querySelector('h3')!;
						const marks = h3.parentElement!.lastElementChild!.getBoundingClientRect();
						const box = el.getBoundingClientRect();
						// What the reader sees: the cut, when there is one.
						const shown = el.querySelector<HTMLElement>('p[data-cut]') ?? h3;
						const range = document.createRange();
						range.selectNodeContents(shown);
						const lines = [...range.getClientRects()].filter((line) => line.width > 0);
						const last = lines.filter(
							(line) => line.bottom === Math.max(...lines.map((l) => l.bottom))
						);
						const overlap = (line: DOMRect) =>
							Math.min(line.bottom, marks.bottom) - Math.max(line.top, marks.top);
						return {
							onLastLine: last.some((line) => overlap(line) > 0),
							clear: lines.every((line) => line.right <= marks.left || overlap(line) <= 6),
							inside: lines.every((line) => line.left >= box.left && line.right <= box.right),
							lines: new Set(lines.map((line) => Math.round(line.top))).size <= 3,
							ellipsis: shown === h3 || shown.textContent!.trim().endsWith('…')
						};
					}),
				{ message: title }
			)
			.toEqual({ onLastLine: true, clear: true, inside: true, lines: true, ellipsis: true });
	}
	// The long title is cut, not clamped by the browser.
	await expect(card(page, titles[1]).locator('p[data-cut]')).toBeVisible();
});

// The cards measure themselves in ResizeObserver callbacks; none of them
// may change an observed size in the same pass, which the browser reports
// as a "ResizeObserver loop" error and delivers a frame late. Bare cards
// (titles that pad, wrap and cut), subtitled ones and ones with facts.
test('the cards settle without a ResizeObserver loop', async ({ page }, info) => {
	test.skip(info.project.name === 'mobile', 'sets its own widths, as the desktop project does');
	const token = uniqueToken();
	const bare = { ...loadFixture(2), prepMinutes: null, cookMinutes: null, tags: [] };
	const titles = [
		'Kartoffelsalat nach Oma',
		'Linsensuppe',
		'Qwrtzplkxv'.repeat(6),
		"Grandmother's slow Sunday roast with dumplings and red cabbage and gravy"
	];
	for (const [i, title] of titles.entries()) {
		await createRecipe(page, { ...bare, title: `Loop${i} ${token}`, description: '' });
		await createRecipe(page, { ...bare, title: `Sub${i} ${token}`, description: title });
		await createRecipe(page, {
			...loadFixture(2),
			title: `Facts${i} ${token}`,
			tags: [`${token}t`, `${title.slice(0, 8)}${token.slice(-3)}`]
		});
	}
	await page.route(
		(url) => url.pathname === '/api/v1/recipes',
		async (route) => {
			const body = await (await route.fetch()).json();
			for (const item of body.items) {
				const match = /^Loop(\d) /.exec(item.title);
				if (match) item.title = titles[Number(match[1])];
			}
			await route.fulfill({ json: body });
		}
	);
	await page.addInitScript(() => {
		const errors: string[] = [];
		(window as unknown as { roErrors: string[] }).roErrors = errors;
		window.addEventListener('error', (event) => {
			if (event.message.includes('ResizeObserver loop')) errors.push(event.message);
		});
	});
	const errors = () => page.evaluate(() => (window as unknown as { roErrors: string[] }).roErrors);
	await page.setViewportSize({ width: 390, height: 900 });
	await page.goto(`/?q=${token}`);
	await expect(page.getByRole('article')).toHaveCount(titles.length * 3);
	for (const width of [390, 380, 360, 340, 320, 1440, 1280, 390]) {
		await page.setViewportSize({ width, height: 900 });
		// Two frames for the observers to settle.
		await page.evaluate(
			() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
		);
		await page.waitForTimeout(200);
		expect(await errors(), `${width}px`).toEqual([]);
	}
});

// On a 320px phone the drawing is centered on the card and still stays 12px
// clear of the star's disc: every shape's outline is sampled against it.
test('a text card’s drawing clears the star on a 320px phone', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the two-column phone card');
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(2), title: `Drawing ${token}`, tags: [] });
	// All eleven drawings, decided rather than left to chance: six named by
	// their titles, and five neutral ones whose ids are picked so that
	// `coverMotifs` hands each of them a different one.
	await page.route(
		(url) => url.pathname === '/api/v1/recipes',
		async (route) => {
			const body = await (await route.fetch()).json();
			const source = body.items[0];
			const items: (typeof source)[] = [];
			const card = (title: string, n: number) => ({
				...source,
				id: `${source.id.slice(0, -4)}${String(n).padStart(4, '0')}`,
				slug: `${source.slug}-${n}`,
				title: `${title} ${token}`
			});
			for (const [i, title] of ['Tea', 'Soup', 'Cake', 'Bread', 'Salad', 'Pasta'].entries()) {
				items.push(card(title, i));
			}
			let n = 10;
			for (const want of ['plate', 'cloche', 'pot', 'pan', 'whisk']) {
				for (;;) {
					const candidate = card(`Dish ${want}`, n++);
					if (coverMotifs([...items, candidate]).get(candidate.id) === want) {
						items.push(candidate);
						break;
					}
				}
			}
			await route.fulfill({ json: { ...body, items, total: items.length } });
		}
	);
	await page.setViewportSize({ width: 320, height: 900 });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(11);
	const drawn = await page
		.locator('svg[data-motif]')
		.evaluateAll((svgs) => svgs.map((svg) => (svg as SVGElement).dataset.motif));
	expect(new Set(drawn).size).toBe(11);
	const gaps = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('article[data-card]')].map((card) => {
			const svg = card.querySelector<SVGSVGElement>('svg[data-motif]')!;
			const star = card.querySelector('button[aria-label="Favorite"]')!.getBoundingClientRect();
			const [cx, cy, r] = [star.x + star.width / 2, star.y + star.height / 2, star.width / 2];
			let min = Infinity;
			for (const shape of svg.querySelectorAll<SVGGeometryElement>('path, circle, ellipse')) {
				if (shape.classList.contains('shade')) continue;
				const m = shape.getScreenCTM()!;
				const length = shape.getTotalLength();
				for (let i = 0; i <= 100; i++) {
					const p = shape.getPointAtLength((length * i) / 100);
					const x = m.a * p.x + m.c * p.y + m.e;
					const y = m.b * p.x + m.d * p.y + m.f;
					min = Math.min(min, Math.hypot(x - cx, y - cy) - r - 1);
				}
			}
			return { motif: svg.dataset.motif, gap: min };
		})
	);
	for (const { motif, gap } of gaps) expect(gap, motif).toBeGreaterThanOrEqual(12);
});

// A round mark in a rounded corner shares the corner's center (RecipeCard):
// the star sits as far from the card's right edge as from its top, the
// corner's radius.
test('the star is a disc on the card corner’s center', async ({ page, isMobile }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(3), title: `Corner ${token}` });
	await uploadImage(page, recipe.id, tinyPng([200, 120, 40], 400, 300));
	await createRecipe(page, { ...loadFixture(2), title: `Corner plain ${token}` });
	await page.goto(`/?q=${token}`);

	for (const title of [`Corner ${token}`, `Corner plain ${token}`]) {
		const article = card(page, title);
		const button = article.getByRole('button', { name: 'Favorite' });
		const star = await button.boundingBox();
		const box = await article.boundingBox();
		const radius = await article.evaluate((el) =>
			parseFloat(getComputedStyle(el).borderTopRightRadius)
		);
		// 24px in a phone's 24px corner, 30px in the 30px one from md up.
		const size = isMobile ? 24 : 30;
		expect(star!.width, title).toBe(size);
		expect(radius, title).toBe(size);
		expect(
			Math.abs(box!.x + box!.width - (star!.x + size / 2) - radius),
			title
		).toBeLessThanOrEqual(0.5);
		expect(Math.abs(star!.y + size / 2 - box!.y - radius), title).toBeLessThanOrEqual(0.5);
		if (isMobile) {
			// The disc is small; its `::after` makes the target thumb-sized.
			const target = await button.evaluate(
				(el: HTMLElement) => el.offsetWidth - 2 * parseFloat(getComputedStyle(el, '::after').left)
			);
			expect(target, title).toBeGreaterThanOrEqual(44);
		}
	}
});

test('back from a recipe returns to the same place in the list', async ({ page, isMobile }) => {
	const token = uniqueToken();
	// More than a page of 24, so the list needs "Load more" and the recipe
	// opened sits far down it.
	for (let i = 0; i < 30; i++) {
		await createRecipe(page, {
			...loadFixture(i % 3),
			title: `Return ${String(i).padStart(2, '0')} ${token}`,
			tags: [token]
		});
	}

	await page.goto(`/?tags=${token}`);
	await page.getByRole('button', { name: 'Load more' }).click();
	await expect(cards(page)).toHaveCount(30);
	await expect(page).toHaveURL(/page=2/);

	const target = cards(page).filter({ hasText: `Return 02 ${token}` });
	await target.scrollIntoViewIfNeeded();
	const before = await page.evaluate(() => window.scrollY);
	expect(before).toBeGreaterThan(0);
	await target.click();
	await expect(page).toHaveURL(/\/recipes\//);

	// Phones have the header's back button; the desktop has the browser's.
	if (isMobile) {
		await page.getByRole('button', { name: 'Back', exact: true }).click();
	} else {
		await page.goBack();
	}

	await expect(page).toHaveURL(new RegExp(`tags=${token}.*page=2|page=2.*tags=${token}`));
	await expect(cards(page)).toHaveCount(30);
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(before, -1);
	await expect(target).toBeInViewport();
});

test('back while the recipe still opens shows the list', async ({ page }) => {
	// The browser takes its picture of the old page before a view transition
	// updates it; under load that took long enough for a back to arrive in
	// between, and the recipe was drawn over the list the back had shown.
	// Holding every update for 300ms keeps that gap open on any machine.
	await page.addInitScript(() => {
		const start = document.startViewTransition?.bind(document);
		if (!start) return;
		document.startViewTransition = ((update: () => unknown) =>
			start(async () => {
				await new Promise((resolve) => setTimeout(resolve, 300));
				await update();
			})) as typeof document.startViewTransition;
	});
	const token = uniqueToken();
	for (let i = 0; i < 3; i++) {
		await createRecipe(page, { ...loadFixture(i), title: `Hasty ${i} ${token}`, tags: [token] });
	}
	await page.goto(`/?tags=${token}`);
	await expect(cards(page)).toHaveCount(3);

	await cards(page)
		.filter({ hasText: `Hasty 1 ${token}` })
		.click();
	await expect(page).toHaveURL(/\/recipes\//);
	await page.goBack();

	await expect(page).toHaveURL(new RegExp(`tags=${token}`));
	// The list is still on screen at once; the recipe came only once the held
	// update ran, so the check waits for the transition to be over.
	await expect(page.locator('html[data-page-transition]')).toHaveCount(0);
	await expect(cards(page)).toHaveCount(3);
	await expect(page.getByRole('heading', { level: 1, name: `Hasty 1 ${token}` })).toHaveCount(0);
});

test('the back button glides the cover home on a touch screen too', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the back button sits in the phone header; desktop has none');
	// A back on a touch screen gets no transition, as its swipe draws its own
	// slide; the app's back button draws none, so it keeps the transition.
	await page.addInitScript(() => {
		const start = document.startViewTransition?.bind(document);
		if (!start) return;
		const w = window as unknown as { transitions: number };
		w.transitions = 0;
		document.startViewTransition = ((update: () => unknown) => {
			w.transitions++;
			return start(update);
		}) as typeof document.startViewTransition;
	});
	const transitions = () =>
		page.evaluate(() => (window as unknown as { transitions: number }).transitions);
	const settled = () => expect(page.locator('html[data-page-transition]')).toHaveCount(0);
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(0), title: `Glide ${token}`, tags: [token] });
	await page.goto(`/?tags=${token}`);
	await expect(cards(page)).toHaveCount(1);

	await cards(page).click();
	await expect(page).toHaveURL(/\/recipes\//);
	await settled();
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`tags=${token}`));
	await settled();
	expect(await transitions()).toBe(2);

	await cards(page).click();
	await expect(page).toHaveURL(/\/recipes\//);
	await settled();
	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`tags=${token}`));
	expect(await transitions()).toBe(3);
});

// The phone's photo is sticky, so it never scrolls out of view: once the page
// has slid over it, the way back has no photo to glide home. While it glides,
// either way, the photo leaves out the strip the sheet covers right then.
test('a drawn cover glides as its cloth and its drawing', async ({ page, isMobile }) => {
	test.skip(isMobile, 'one width shows the naming');
	await page.addInitScript(() => {
		const start = document.startViewTransition?.bind(document);
		if (!start) return;
		type Glide = { groups: string[]; cloth: { old: string; new: string } };
		const w = window as unknown as { glides: Glide[] };
		w.glides = [];
		const shown = (side: string) =>
			getComputedStyle(document.documentElement, `::view-transition-${side}(recipe-cloth)`).display;
		document.startViewTransition = ((update: () => unknown) => {
			const glide: Glide = { groups: [], cloth: { old: '', new: '' } };
			w.glides.push(glide);
			const transition = start(update);
			transition.ready
				.then(() => {
					glide.groups = document
						.getAnimations()
						.map((a) => (a.effect as KeyframeEffect | null)?.pseudoElement ?? '')
						.filter((p) => p.startsWith('::view-transition-group(recipe-'));
					glide.cloth = { old: shown('old'), new: shown('new') };
				})
				.catch(() => {});
			return transition;
		}) as typeof document.startViewTransition;
	});
	const last = () =>
		page.evaluate(() =>
			(
				window as unknown as {
					glides: { groups: string[]; cloth: { old: string; new: string } }[];
				}
			).glides.at(-1)!
		);
	const settled = async () => {
		await expect(page.locator('html[data-page-transition]')).toHaveCount(0);
		// No name outlives the glide.
		expect(
			await page.evaluate(
				() =>
					[...document.querySelectorAll<HTMLElement | SVGElement>('*')].filter(
						(el) => el.style.viewTransitionName
					).length
			)
		).toBe(0);
	};
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(0), title: `Drawn ${token}`, tags: [token] });

	await page.goto(`/?tags=${token}`);
	await cards(page).click();
	await expect(page).toHaveURL(/\/recipes\//);
	await settled();
	const there = await last();
	expect(new Set(there.groups)).toEqual(
		new Set(['::view-transition-group(recipe-cloth)', '::view-transition-group(recipe-art)'])
	);
	// The card's band has no ground of its own: only the recipe's cloth is pictured.
	expect(there.cloth).toEqual({ old: 'none', new: 'block' });

	await page.goBack();
	await expect(cards(page)).toHaveCount(1);
	await settled();
	expect((await last()).cloth).toEqual({ old: 'block', new: 'none' });
});

test('the back button glides only a photo still in view', async ({ page, isMobile }) => {
	test.skip(!isMobile, "the back button and the sheet are the phone's");
	await page.addInitScript(() => {
		const start = document.startViewTransition?.bind(document);
		if (!start) return;
		type Glide = { named: number; overlap: number; old: number; new: number };
		const w = window as unknown as { glides: Glide[] };
		w.glides = [];
		const named = () =>
			[...document.querySelectorAll<HTMLElement>('*')].filter(
				(el) => el.style.viewTransitionName === 'recipe-cover'
			).length;
		/** The strip a side of the glide leaves out, as its pseudo-element resolves it. */
		const lip = (side: string) =>
			parseFloat(
				getComputedStyle(
					document.documentElement,
					`::view-transition-${side}(recipe-cover)`
				).getPropertyValue('--lip')
			) || 0;
		document.startViewTransition = ((update: () => unknown) => {
			// The old page names its photo before the transition starts; on the
			// recipe the sheet's edge then lies this far over the photo.
			const band = document.querySelector('[data-recipe-band]')?.getBoundingClientRect();
			const sheet = document.querySelector('[data-recipe-sheet]')?.getBoundingClientRect();
			const glide: Glide = {
				named: named(),
				overlap: band && sheet ? Math.max(0, band.bottom - sheet.top) : 0,
				old: 0,
				new: 0
			};
			w.glides.push(glide);
			const transition = start(update);
			transition.ready
				.then(() => Object.assign(glide, { old: lip('old'), new: lip('new') }))
				.catch(() => {});
			return transition;
		}) as typeof document.startViewTransition;
	});
	const last = () =>
		page.evaluate(() =>
			(
				window as unknown as {
					glides: { named: number; overlap: number; old: number; new: number }[];
				}
			).glides.at(-1)!
		);
	const settled = () => expect(page.locator('html[data-page-transition]')).toHaveCount(0);
	const token = uniqueToken();
	const recipe = await createRecipe(page, {
		...loadFixture(0),
		title: `Sheet ${token}`,
		tags: [token]
	});
	await uploadImage(page, recipe.id, tinyPng([200, 120, 40], 400, 300));
	const back = page.getByRole('button', { name: 'Back', exact: true });

	for (const y of [0, 100, 600]) {
		await page.goto(`/?tags=${token}`);
		await cards(page).click();
		await expect(page).toHaveURL(/\/recipes\//);
		await settled();
		// The photo glided in leaving out the 24px the sheet's edge covers.
		const into = await last();
		expect(into.named).toBe(1);
		near(into.new, 24, 'arriving strip');
		expect(into.old).toBe(0);
		await expect(page.locator('[data-recipe-band] img')).toBeVisible();
		await page.evaluate((y) => window.scrollTo(0, y), y);
		await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
		await back.click();
		await expect(page).toHaveURL(new RegExp(`tags=${token}`));
		await settled();
		const home = await last();
		if (y < 600) {
			expect(home.named, `scrolled ${y}`).toBe(1);
			near(home.overlap, 24 + y, `scrolled ${y} overlap`);
			near(home.old, home.overlap, `scrolled ${y} leaving strip`);
			expect(home.new).toBe(0);
		} else {
			// Under the sheet there is no photo to glide.
			expect(home.named, `scrolled ${y}`).toBe(0);
		}
	}
});

test('a refused save shows catalog copy, never the server’s own words', async ({ page }) => {
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Abgelehnt ${uniqueToken()}`,
		steps: [{ text: 'Saft aufkochen.', references: [], times: [] }]
	});
	// What the API answers when a link no longer matches its step: English
	// for an API client, not for the person at the editor.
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
								location: 'body.steps[0].references[0].word',
								code: 'stale_link',
								message: '"Saft" does not occur in the step\'s text'
							}
						] satisfies Refusal[]
					}
				})
			: route.fallback()
	);

	await page.goto(`/recipes/${recipe.slug}/edit`);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(
		page.getByText('A link, time or photo in this step no longer matches its text')
	).toBeVisible();
	await expect(page.getByText('does not occur')).toHaveCount(0);
	await expect(page.getByText('validation failed')).toHaveCount(0);
});

test('spaces around a title at its limit do not count, as the save trims them', async ({
	page
}) => {
	await openNewRecipe(page);
	const title = page.locator('#editor-title');
	const pill = title.locator('xpath=ancestor::*[@data-limit-box][1]').locator('[data-limit-pill]');
	await title.fill(`${'x'.repeat(200)} `);
	await expect(pill).toHaveText('0');
	await expect(page.locator('#editor-title-error')).toHaveCount(0);
	await title.fill(`${'x'.repeat(201)} `);
	await expect(pill).toHaveText('−1');
});

test('removing a link clears the refusal it drew', async ({ page }) => {
	const recipe = await createRecipe(page, {
		...REFERENCE_RECIPE,
		title: `Entlinkt ${uniqueToken()}`,
		steps: [
			{
				text: 'Den Saft aufkochen.',
				references: [{ word: 'Saft', groupName: 'Grütze', ingredientName: 'Saft' }],
				times: []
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
						errors: [
							{ location: 'body.steps[0].references[0].word', code: 'stale_link' }
						] satisfies Refusal[]
					}
				})
			: route.fallback()
	);

	await page.goto(`/recipes/${recipe.slug}/edit`);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	const refusal = page.getByText('A link, time or photo in this step no longer matches its text');
	await expect(refusal).toBeVisible();
	await page.getByRole('button', { name: '1 linked' }).click();
	await page.getByRole('button', { name: 'Remove link “Saft · 400 ml · Grütze”' }).click();
	await expect(refusal).toHaveCount(0);
});

test('the recipe page names its author under the title and opens their card', async ({
	page
}, testInfo) => {
	const recipe = await createRecipe(page, {
		...loadFixture(0),
		title: `Byline ${uniqueToken()}`,
		description: 'A note under the title.'
	});
	await page.goto(`/recipes/${recipe.slug}`);
	// The byline opens the title block's text: under the title, above the description.
	const byline = page.getByRole('main').getByRole('button', { name: 'by admin', exact: true });
	await expect(byline).toBeVisible();
	const title = await page.getByRole('heading', { level: 1 }).boundingBox();
	const note = await page.getByText('A note under the title.').boundingBox();
	const name = (await byline.boundingBox())!;
	expect(name.y).toBeGreaterThan(title!.y + title!.height - 1);
	expect(name.y + name.height).toBeLessThanOrEqual(note!.y);
	await byline.click();
	await expect(page.getByRole('link', { name: /Recipes by admin/ })).toBeVisible();
	// Over the page it is cut out of the ground (a 4px rim) and lifted, so a
	// card beneath never runs into it, in either theme.
	if (testInfo.project.name !== 'mobile') {
		const shadow = await page
			.locator('[data-popover-content]')
			.evaluate((el) => getComputedStyle(el).boxShadow);
		expect(shadow).toContain('0px 0px 0px 4px');
	}
});

test('a one-word name of full length stays on a 360px phone in the byline', async ({ page }) => {
	const username = `lw${uniqueToken()}`.slice(0, 20);
	const displayName = 'Donaudampfschifffahrtsgesellschaftskapitänswitwenrentenkasse';
	await createUser(page, { username, role: 'user', displayName });
	await login(page, username);
	const recipe = await createRecipe(page, { ...loadFixture(0), title: `Long ${uniqueToken()}` });
	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto(`/recipes/${recipe.slug}`);
	const name = page.getByRole('main').getByRole('button', { name: `by ${displayName}` });
	await expect(name).toBeVisible();
	// It truncates inside the screen rather than push the page sideways.
	const box = (await name.boundingBox())!;
	expect(box.x + box.width).toBeLessThanOrEqual(360);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test.describe('ingredient search', () => {
	// The suggestions come from every recipe in the suite's shared database,
	// so they are pinned here; the server's own matching has its Go tests.
	test('picks ingredients as chips in the search field', async ({ page, isMobile }) => {
		await page.route(
			(url) => url.pathname === '/api/v1/ingredients',
			(route) =>
				route.fulfill({
					json: {
						items: [
							{ name: 'Zwiebel', key: 'zwiebel', count: 7, also: ['Frühlingszwiebeln'] },
							{ name: 'Zwieback', key: 'zwieback', count: 2, also: [] }
						]
					}
				})
		);
		await page.goto('/');
		const field = searchField(page);
		await field.fill('zwie');
		const list = page.getByRole('listbox', { name: 'Suggestions' });
		const add = list.getByRole('group', { name: 'Add ingredient' });
		await expect(add.getByRole('option').first()).toHaveText(
			/^\s*Zwiebel\s*also: Frühlingszwiebeln\s*7$/
		);
		// Nothing is highlighted until an arrow key is pressed.
		await expect(field).not.toHaveAttribute('aria-activedescendant');
		await expect(list.getByRole('option', { selected: true })).toHaveCount(0);

		// The dropdown hangs from the field; on a desktop at exactly its width
		// (a phone's spans the filter too, see "span the search row").
		const frame = await list.locator('..').boundingBox();
		const box = await field.locator('..').boundingBox();
		if (!isMobile) expect(Math.abs(frame!.width - box!.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(frame!.x - box!.x)).toBeLessThanOrEqual(1);

		// The text row comes first, Zwiebel second.
		await field.press('ArrowDown');
		await field.press('ArrowDown');
		await field.press('Enter');
		await expect(page).toHaveURL(/ingredients=zwiebel/i);
		await expect(field).toHaveValue('');
		const chip = page.getByRole('button', { name: 'Remove Zwiebel' });
		await expect(chip).toBeVisible();
		await expect(chip).toHaveAccessibleDescription('Also covers: Frühlingszwiebeln');

		// A chip already added is not suggested again.
		await field.fill('zwie');
		await expect(add.getByRole('option')).toHaveText([/^\s*Zwieback/]);

		await field.fill('');
		await field.press('Backspace');
		await expect(chip).toHaveCount(0);
		await expect(page).not.toHaveURL(/ingredients=/);

		// A chip's ✕ hands the focus to the field, without opening the list.
		await field.fill('zwie');
		await field.press('ArrowDown');
		await field.press('ArrowDown');
		await field.press('Enter');
		await chip.click();
		await expect(chip).toHaveCount(0);
		await expect(field).toBeFocused();
		await expect(list).toHaveCount(0);
	});

	// Ingredient suggestions land late, between the text row and the tags.
	// A highlight the arrow keys put on a tag stays on that tag, and an
	// earlier word's suggestions never stand under a later one.
	test('keeps the highlight and drops stale suggestions as ingredients land', async ({ page }) => {
		const token = uniqueToken();
		const tag = `${token}tag`;
		await createRecipe(page, { ...loadFixture(1), title: `Late ${token}`, tags: [tag] });
		let release = () => {};
		const released = new Promise<void>((resolve) => (release = resolve));
		await page.route(
			(url) => url.pathname === '/api/v1/ingredients',
			async (route) => {
				const q = new URL(route.request().url()).searchParams.get('q');
				// The first word waits for the test; a later one takes long.
				await (q === token ? released : new Promise((r) => setTimeout(r, 3_000)));
				await route
					.fulfill({
						json: { items: [{ name: `${token}onion`, key: `${token}onion`, count: 1, also: [] }] }
					})
					.catch(() => {});
			}
		);
		await page.goto('/');
		const field = searchField(page);
		const list = page.getByRole('listbox', { name: 'Suggestions' });
		const add = list.getByRole('group', { name: 'Add ingredient' });

		await field.fill(token);
		await expect(list.getByRole('option')).toHaveCount(2);
		await field.press('ArrowDown');
		await field.press('ArrowDown');
		release();
		await expect(add.getByRole('option')).toHaveCount(1);
		await field.press('Enter');
		await expect(page).toHaveURL(new RegExp(`tags=${tag}`));
		await expect(page).not.toHaveURL(/ingredients=/);

		await field.fill(token);
		await expect(add.getByRole('option')).toHaveCount(1);
		await field.fill(`${token}x`);
		await expect(add).toHaveCount(0, { timeout: 1_000 });
	});
	// The German recipes the service tests use, behind a tag of the test's
	// own so other tests' recipes stay out of the grid, read by an account
	// that reads German. Returns the tag.
	async function kitchen(page: Page, count = 12): Promise<string> {
		const token = uniqueToken();
		for (let i = 0; i < count; i++) {
			const recipe = loadFixture(i % 12, 'de');
			await createRecipe(page, { ...recipe, tags: [...recipe.tags, token] });
		}
		const username = `koch${token}`;
		await createUser(page, { username, role: 'user', locale: 'de' });
		await page.context().clearCookies();
		await login(page, username);
		return token;
	}
	const card = (page: Page, title: string) =>
		page.getByRole('main').getByRole('article', { name: title, exact: true });
	const general = (page: Page) => page.getByRole('group', { name: 'Schon zu Hause' });
	const field = (page: Page) => page.getByRole('combobox', { name: 'Rezepte durchsuchen' });
	async function addChip(page: Page, typed: string, name: string) {
		await field(page).fill(typed);
		const add = page
			.getByRole('listbox', { name: 'Vorschläge' })
			.getByRole('group', { name: 'Zutat hinzufügen' });
		await add
			.getByRole('option', { name: new RegExp(`^${name}`) })
			.first()
			.click();
	}
	const hint = (page: Page) =>
		page.getByText('für ein Rezept: auf der Karte').filter({ visible: true });
	const haveParam = (page: Page) => new URL(page.url()).searchParams.getAll('have').join(',');
	// Nothing moving any more: no glide under way, no animation running (the
	// hover lift easing back, a glide's pictures; an endless one does not
	// count), and two frames for a layout the last change set off.
	async function still(page: Page) {
		await page.waitForFunction(
			() =>
				!document.querySelector('[data-card-transition]') &&
				document
					.getAnimations()
					.every(
						(a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity
					)
		);
		await page.evaluate(
			() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
		);
	}
	// "Done" and the re-sort it starts: shown once the cards let go of the
	// heights the focus froze, over once its glide is.
	async function done(page: Page) {
		await page.getByRole('button', { name: 'Fertig' }).click();
		await page.waitForFunction(() =>
			[...document.querySelectorAll<HTMLElement>('main [data-card]')].every(
				(el) => !el.style.minHeight
			)
		);
		await still(page);
	}
	// How far the page runs on under its last card.
	const tail = (page: Page) =>
		page.evaluate(() => {
			const cards = [...document.querySelectorAll('main [data-card]')];
			const last = Math.max(...cards.map((el) => el.getBoundingClientRect().bottom));
			return Math.round(document.documentElement.scrollHeight - scrollY - last);
		});
	// Scrolls to the page's end and names the card lowest on it.
	const lastCard = (page: Page) =>
		page.evaluate(() => {
			window.scrollTo(0, document.documentElement.scrollHeight);
			const cards = [...document.querySelectorAll('main [data-card]')];
			const bottom = (el: Element) => el.getBoundingClientRect().bottom;
			const last = cards.reduce((a, b) => (bottom(b) > bottom(a) ? b : a));
			return last.querySelector('h3')!.textContent!.trim();
		});
	// Records the card as a glide paints it, its view-transition group's
	// place in every frame, and where the group's animation starts and for
	// how long it runs; the returned function reads the record.
	type Glide = { path: number[][]; start: number[] | null; duration: number };
	async function record(page: Page, box: Locator) {
		await page.evaluate(
			(id) => {
				const glide: Glide = { path: [], start: null, duration: 0 };
				Object.assign(window, { glide });
				const pseudo = `::view-transition-group(card-${id})`;
				const place = (transform: unknown) => {
					const matrix = String(transform)
						.match(/^matrix\((.+)\)$/)?.[1]
						.split(',')
						.map(Number);
					return matrix ? [matrix[4], matrix[5]] : null;
				};
				const frame = () => {
					const at = place(getComputedStyle(document.documentElement, pseudo).transform);
					if (at) glide.path.push(at);
					const animation = document
						.getAnimations()
						.find((a) => (a.effect as KeyframeEffect | null)?.pseudoElement === pseudo);
					if (animation && !glide.start) {
						const effect = animation.effect as KeyframeEffect;
						glide.start = place(effect.getKeyframes()[0]?.transform);
						glide.duration = Number(effect.getComputedTiming().duration);
					}
					requestAnimationFrame(frame);
				};
				requestAnimationFrame(frame);
			},
			(await box.getAttribute('data-card'))!
		);
		return () => page.evaluate(() => (window as unknown as { glide: Glide }).glide);
	}
	type Point = { x: number; y: number };
	// A card that moved glided there: some frame shows it on the way, or,
	// where the browser paints too few frames to catch one (WebKit on Linux
	// can stall the 450ms glide's first frame for 400ms), its animation
	// starts where the card was and runs for a while.
	function glided({ path, start, duration }: Glide, from: Point, to: Point) {
		const off = ([x, y]: number[], at: Point) => Math.hypot(x - at.x, y - at.y) > 2;
		return (
			!off([to.x, to.y], from) ||
			path.some((at) => off(at, from) && off(at, to)) ||
			(!!start && !off(start, from) && duration > 0)
		);
	}

	test('ticks off what one recipe still needs while its card stays put', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}`);
		await addChip(page, 'kartoff', 'Kartoffel');
		await addChip(page, 'zwieb', 'Zwiebel');
		const main = page.getByRole('main');
		// Both chips used reads "with all", not "2 of 2".
		await expect(main.getByRole('heading', { level: 2 })).toHaveText([
			'Mit allen 2 Zutaten · 4 Treffer',
			'Mit 1 von 2 Zutaten · 7 Treffer'
		]);

		const salad = card(page, 'Kartoffelsalat');
		await salad.getByRole('button', { name: '6 fehlen' }).click();
		const focused = page.getByRole('group', { name: 'Fehlt bei Kartoffelsalat' });
		await expect(focused.getByRole('button')).toHaveCount(6);
		// Off the card, whose hover lift would move its box.
		await page.mouse.move(0, 0);
		await page.waitForTimeout(300);
		const y = (await salad.boundingBox())!.y;

		for (const pill of await focused.getByRole('button').all()) {
			await pill.click();
		}
		await expect(salad.getByRole('button', { name: 'Alles da' })).toBeVisible();
		// Give a late layout the chance to move it.
		await page.waitForTimeout(1_200);
		expect(Math.abs((await salad.boundingBox())!.y - y)).toBeLessThanOrEqual(1);

		await page.getByRole('button', { name: 'Fertig' }).click();
		await expect(general(page)).toBeVisible();
		await expect(salad.getByRole('button', { name: 'Alles da' })).toBeVisible();
		expect(haveParam(page).split(',')).toHaveLength(6);

		// The ticks replaced the history entry instead of adding one each.
		await page.goBack();
		await expect(page).not.toHaveURL(/have=/);
	});

	// Ticking shortens the focused card and the ones around it; the masonry
	// would move it to another column, a section above it would shrink. The
	// layout is frozen while a card is focused, so nothing moves under the
	// reader's eye. A missing line
	// still rewraps inside its frozen card, and Chromium's scroll anchoring,
	// anchored in such a card, would scroll the page by a line (Käsespätzle).
	test('a focused card holds still, x and y, through every tick', async ({ page }, testInfo) => {
		// The Pixel project would only repeat the Chromium run; WebKit holds
		// the card on the native `grid-lanes` path.
		test.skip(testInfo.project.name === 'mobile', 'sets its own phone and desktop widths');
		// Some fifty ticks, each waiting for the page to settle: Chromium on
		// CI's four shared cores took about 40s.
		test.setTimeout(60_000);
		const token = await kitchen(page);
		const url = `/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`;
		const cases: [number, number, string[]][] = [
			[360, 780, ['Rinderrouladen', 'Sauerbraten']],
			[1440, 900, ['Flammkuchen', 'Rinderrouladen', 'Käsespätzle']]
		];
		for (const [width, height, titles] of cases) {
			await page.setViewportSize({ width, height });
			for (const title of titles) {
				await page.goto(url);
				const box = card(page, title);
				await box.scrollIntoViewIfNeeded();
				await page.evaluate(() => window.scrollBy(0, 150));
				await box.getByRole('button', { name: /fehl/ }).click();
				const pills = page.getByRole('group', { name: `Fehlt bei ${title}` }).getByRole('button');
				await expect(pills.first()).toBeVisible();
				// Off the card, whose hover lift would move its box.
				await page.mouse.move(0, 0);
				await still(page);
				const at = (await box.boundingBox())!;
				const moves: string[] = [];
				for (const [i, pill] of (await pills.all()).entries()) {
					await pill.click();
					await page.mouse.move(0, 0);
					await still(page);
					const now = (await box.boundingBox())!;
					if (Math.abs(now.x - at.x) > 1 || Math.abs(now.y - at.y) > 1) {
						moves.push(`${width} ${title} tick ${i}: ${at.x},${at.y} -> ${now.x},${now.y}`);
					}
				}
				expect(moves).toEqual([]);
			}
		}

		// A stamp at the top of the page, where the page cannot scroll up to
		// make up for it: the focused sheet is shorter than the general row,
		// so the list closes up under it to the section rhythm (`md:mt-9`)
		// and the card never sinks.
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(url);
		const first = page.getByRole('main').getByRole('article').first();
		await expect(first).toBeVisible();
		await page.mouse.move(0, 0);
		await still(page);
		const before = (await first.boundingBox())!.y;
		await first.getByRole('button', { name: /fehl/ }).click();
		await expect(page.getByRole('button', { name: 'Fertig' })).toBeVisible();
		await page.mouse.move(0, 0);
		await still(page);
		expect((await first.boundingBox())!.y).toBeLessThanOrEqual(before + 1);
		const gap = await page.evaluate(() => {
			const row = document.querySelector('[data-tick-row]')!;
			return (
				row.nextElementSibling!.getBoundingClientRect().top - row.getBoundingClientRect().bottom
			);
		});
		expect(Math.abs(gap - 36)).toBeLessThanOrEqual(1);
	});

	// The room a focus keeps under the list comes from the screen: taken
	// from the results' height, which holds that room already, every stamp
	// stacked it again. "Done" lets go of it in the re-sort's glide, also
	// where the screen shows it, so no band of nothing stays at the end.
	test('focused cards never stretch the page past the list', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(11);
		const margin = await tail(page);
		for (const title of ['Kartoffelsalat', 'Sauerbraten', 'Rinderrouladen', 'Frikadellen']) {
			await card(page, title).getByRole('button', { name: /fehl/ }).click();
			await page
				.getByRole('group', { name: `Fehlt bei ${title}` })
				.getByRole('button')
				.first()
				.click();
		}
		// Down to the page's end, into the room the stamps keep, and "Done".
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await done(page);
		expect(await tail(page)).toBeLessThanOrEqual(margin + 1);
	});

	// A re-sort that fails brings no list to let go in, so the held layout
	// and the room go in a glide of their own: at once, the card let go of
	// at the page's end jumped down with it.
	test('a card let go of with Done glides down even when its re-sort fails', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(11);
		const margin = await tail(page);
		const name = await lastCard(page);
		const box = card(page, name);
		await box.getByRole('button', { name: /fehl/ }).click();
		await page
			.getByRole('group', { name: `Fehlt bei ${name}` })
			.getByRole('button')
			.first()
			.click();
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await page.mouse.move(0, 0);
		await still(page);
		await page.route(
			(url) => url.pathname === '/api/v1/recipes' && url.searchParams.has('have'),
			(route) => route.fulfill({ status: 500, body: '{}' })
		);
		const from = (await box.boundingBox())!;
		const path = await record(page, box);
		// Watched from "Done" on: the toast's four seconds can run out during a
		// glide that a slow WebKit draws for longer, and capturing the page
		// for that glide can hold its main thread for seconds.
		const failed = expect(page.getByText('Rezepte konnten nicht geladen werden.')).toBeVisible({
			timeout: 15_000
		});
		await done(page);
		await failed;
		const to = (await box.boundingBox())!;
		expect(await tail(page)).toBeLessThanOrEqual(margin + 1);
		expect(glided(await path(), from, to), `${from.x},${from.y} -> ${to.x},${to.y}`).toBe(true);
	});

	// "Done" keeps the card it lets go of where it is on screen, unless that
	// takes room below the last card: the room goes in the re-sort's glide,
	// and the card glides down with the page's end. Anchored to a card,
	// Chromium's scroll anchoring would make up for the row's new height a
	// second time (Sauerbraten, Maultaschen). The last card is let go of from
	// the page's end, inside the room its focus kept.
	test('a card let go of with Done holds its place, or glides down with the end', async ({
		page,
		isMobile
	}) => {
		const token = await kitchen(page);
		const url = `/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`;
		await page.goto(url);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(11);
		const margin = await tail(page);
		const faults: string[] = [];
		for (const title of ['Sauerbraten', 'Maultaschen in der Brühe', '']) {
			await page.goto(url);
			await expect(page.getByRole('main').getByRole('article')).toHaveCount(11);
			const atEnd = title === '';
			const name = atEnd ? await lastCard(page) : title;
			const box = card(page, name);
			await box.scrollIntoViewIfNeeded();
			if (!isMobile && !atEnd) await page.evaluate(() => window.scrollBy(0, 150));
			await box.getByRole('button', { name: /fehl/ }).click();
			await page
				.getByRole('group', { name: `Fehlt bei ${name}` })
				.getByRole('button')
				.first()
				.click();
			if (atEnd) {
				await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
			}
			// Off the card, whose hover lift would move its box.
			await page.mouse.move(0, 0);
			await still(page);
			const from = (await box.boundingBox())!;
			const path = await record(page, box);
			await done(page);
			const to = (await box.boundingBox())!;
			const end = await page.evaluate(
				() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
			);
			const below = await tail(page);
			if (below > margin + 1) faults.push(`${name}: ${below}px under the last card`);
			// Safari scrolls by whole pixels, and "Done" corrects twice (the
			// row's new height, then the re-sort), each up to a pixel off.
			if (Math.abs(to.y - from.y) > 2 && !(end && to.y > from.y)) {
				faults.push(`${name}: ${from.y} -> ${to.y}`);
			}
			if (!glided(await path(), from, to)) {
				faults.push(`${name}: jumped from ${from.x},${from.y} to ${to.x},${to.y}`);
			}
		}
		expect(faults).toEqual([]);
	});

	// "Done" while "Load more" still loads: the re-sort cut that answer off
	// and fetched only the pages already shown, so the reader's next page
	// never came.
	test('Done while more cards load keeps the page Load more asked for', async ({ page }) => {
		const token = await kitchen(page, 28);
		await page.goto(`/?tags=${token}&ingredients=Zwiebel`);
		const cards = page.getByRole('main').getByRole('article');
		await expect(cards).toHaveCount(24);
		await page.route(
			(url) => url.pathname === '/api/v1/recipes' && url.searchParams.get('page') === '2',
			async (route) => {
				await new Promise((resolve) => setTimeout(resolve, 1_000));
				await route.continue().catch(() => {});
			}
		);
		await cards.first().getByRole('button', { name: /fehl/ }).click();
		await page
			.getByRole('group', { name: /^Fehlt bei / })
			.getByRole('button')
			.first()
			.click();
		await page.getByRole('button', { name: 'Mehr laden' }).click();
		await done(page);
		await expect(cards).toHaveCount(26);
		expect(new URL(page.url()).searchParams.get('page')).toBe('2');
	});

	// "Load more" counts its page when it is asked for, but the address
	// names the pages on screen: a tick meanwhile wrote the next one, and a
	// reload after a failed load showed a page more than there was.
	test('the address names only the pages on screen while more load', async ({ page }) => {
		const token = await kitchen(page, 28);
		await page.goto(`/?tags=${token}&ingredients=Zwiebel`);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(24);
		let fail = () => {};
		const failing = new Promise<void>((resolve) => (fail = resolve));
		await page.route(
			(url) => url.pathname === '/api/v1/recipes' && url.searchParams.get('page') === '2',
			async (route) => {
				await failing;
				await route.fulfill({ status: 500, body: '{}' }).catch(() => {});
			}
		);
		const more = page.getByRole('button', { name: 'Mehr laden' });
		await more.click();
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		expect(new URL(page.url()).searchParams.get('page')).toBeNull();
		fail();
		await expect(page.getByText('Rezepte konnten nicht geladen werden.')).toBeVisible();
		await expect(more).toBeEnabled();
		expect(new URL(page.url()).searchParams.get('page')).toBeNull();
	});

	test('the focus flow works from the keyboard and tells a screen reader', async ({
		page,
		isMobile
	}) => {
		test.skip(isMobile, 'a keyboard');
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const stamp = page.getByRole('button', { name: 'Kartoffelsalat: 6 fehlen' });
		await stamp.focus();
		await page.keyboard.press('Enter');
		const pills = page.getByRole('group', { name: 'Fehlt bei Kartoffelsalat' }).getByRole('button');
		await expect(pills.first()).toBeFocused();
		await expect(page.locator('[aria-live="polite"]').filter({ hasText: /Fehlt bei/ })).toHaveText(
			'Fehlt bei Kartoffelsalat, 6 Zutaten'
		);
		// "Done" comes after the pills.
		await pills.last().focus();
		await page.keyboard.press('Tab');
		await expect(page.getByRole('button', { name: 'Fertig' })).toBeFocused();

		await page.keyboard.press('Escape');
		await expect(general(page)).toBeVisible();
		await expect(stamp).toBeFocused();

		// "Done" hands the focus back to the stamp too, though it goes
		// with the row.
		await page.keyboard.press('Enter');
		await expect(pills.first()).toBeFocused();
		await page.getByRole('button', { name: 'Fertig' }).focus();
		await page.keyboard.press('Enter');
		await expect(general(page)).toBeVisible();
		await expect(stamp).toBeFocused();
	});

	test('a tick in the general row reaches every card at once', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const missing = page.getByRole('main').locator('[data-missing]');
		await expect(missing.filter({ hasText: 'Salz' }).first()).toBeVisible();
		// The hint stands until the first tick.
		await expect(hint(page)).toBeVisible();
		const row = page.locator('[data-tick-row]');
		// The row's height, and where its heading and first pill sit.
		const place = async () => [
			(await row.boundingBox())!.height,
			(await row.getByText('Schon zu Hause', { exact: true }).boundingBox())!.y,
			(await general(page).getByRole('button').first().boundingBox())!.y
		];
		const before = await place();
		// A tick re-sorts through the list after 0.9 s; the cards change before.
		let listed = false;
		page.on('request', (r) => {
			if (new URL(r.url()).pathname === '/api/v1/recipes') listed = true;
		});
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		await expect(missing.filter({ hasText: /\bSalz\b/ })).toHaveCount(0);
		expect(listed, 'the cards waited for the list').toBe(false);
		await expect(hint(page)).toHaveCount(0);
		// The count takes the hint's place, so nothing in the row or under
		// it moves.
		expect(await place()).toEqual(before);
		await expect(page).toHaveURL(/have=Salz/);
	});

	test('a tick aborts the re-sort the last one started', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await expect(general(page).getByRole('button').first()).toBeVisible();
		// The re-sort for the first tick hangs until the second one lands.
		await page.route(
			(url) => url.pathname === '/api/v1/recipes' && url.searchParams.getAll('have').length === 1,
			async (route) => {
				await new Promise((resolve) => setTimeout(resolve, 3_000));
				await route.continue().catch(() => {});
			}
		);
		const first = page.waitForRequest(
			(request) => new URL(request.url()).searchParams.getAll('have').length === 1
		);
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		const hanging = await first;
		// At once, not with the next re-sort 0.9 s later: an answer landing
		// in between would glide the cards under the reader's next tick.
		const failed = page.waitForEvent('requestfailed', {
			predicate: (r) => r === hanging,
			timeout: 600
		});
		await general(page).getByRole('button', { name: 'Senf', exact: true }).click();
		await failed;
	});

	test('picking a ticked ingredient makes it a chip and drops the tick', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&have=Salz&have=Senf`);
		await expect(general(page).getByRole('button', { name: 'Salz', exact: true })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await field(page).fill('salz');
		const option = page
			.getByRole('listbox', { name: 'Vorschläge' })
			.getByRole('option', { name: /^Salz\b/ });
		await expect(option).toContainText('abgehakt – wird zur Zutat');
		await option.click();
		await expect(page.getByRole('button', { name: 'Salz entfernen' })).toBeVisible();
		await expect(page).toHaveURL(/ingredients=Kartoffel&ingredients=Salz/);
		expect(haveParam(page)).toBe('Senf');
	});

	test('clearing the ticks can be undone, and the row keeps its order', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const pills = general(page).getByRole('button');
		await expect(pills.first()).toBeVisible();
		await pills.nth(1).click();
		await pills.nth(3).click();
		const before = await pills.allTextContents();
		const pressed = () =>
			pills.evaluateAll((all) => all.map((el) => el.getAttribute('aria-pressed')));
		const was = await pressed();

		await page.getByRole('button', { name: 'Haken entfernen' }).click();
		await expect(pills.and(page.locator('[aria-pressed="true"]'))).toHaveCount(0);
		// The button goes with the ticks; the focus stays in the row.
		await expect(pills.first()).toBeFocused();
		// The undo is a finger's 44px tall, and a phone's toast clears the
		// nav, once it has slid in.
		const undo = page.getByRole('button', { name: 'Rückgängig' });
		const reach = () =>
			undo.evaluate((el) => {
				const box = el.getBoundingClientRect();
				const x = box.left + box.width / 2;
				const y = box.top + box.height / 2;
				return [y - 21, y + 21].every((at) => el.contains(document.elementFromPoint(x, at)));
			});
		await expect.poll(reach).toBe(true);
		const nav = page.locator('[data-bottom-nav]');
		if (await nav.isVisible()) {
			const bottom = async () => {
				const toast = (await page.locator('[data-sonner-toast]').boundingBox())!;
				return toast.y + toast.height;
			};
			await expect.poll(bottom).toBeLessThanOrEqual((await nav.boundingBox())!.y);
		}
		await undo.click();
		await expect.poll(pressed).toEqual(was);
		// The undo goes with its toast; the focus goes back to the row.
		await expect(pills.first()).toBeFocused();
		// Wait out the re-sort, which never moves a pill.
		await page.waitForTimeout(1_200);
		expect(await pills.allTextContents()).toEqual(before);
		// The hint does not come back after a clear or an undo.
		await page.getByRole('button', { name: 'Haken entfernen' }).click();
		await expect(hint(page)).toHaveCount(0);
	});

	// The phone's "Clear ticks" is a finger's height without reaching over
	// the heading above it.
	test('the phone\'s "Clear ticks" is 44px tall and leaves the heading alone', async ({
		page,
		isMobile
	}) => {
		test.skip(!isMobile, 'the phone header');
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		const clear = page.getByRole('button', { name: 'Haken entfernen' }).filter({ visible: true });
		await expect(clear).toBeVisible();
		const heading = (await page
			.locator('[data-tick-row]')
			.getByText('Schon zu Hause', { exact: true })
			.boundingBox())!;
		const reach = await clear.evaluate(
			(el, headingY) => {
				const box = el.getBoundingClientRect();
				const x = box.left + box.width / 2;
				const y = box.top + box.height / 2;
				return {
					tall: [y - 21, y + 21].every((at) => el.contains(document.elementFromPoint(x, at))),
					heading: el.contains(document.elementFromPoint(x, headingY))
				};
			},
			heading.y + heading.height / 2
		);
		expect(reach).toEqual({ tall: true, heading: false });
	});

	// The nav is sized in rem, so the toast's room above it must be too: at
	// a doubled root font a px offset left the toast over the nav.
	test('the undo toast clears the phone nav at a large font', async ({ page, isMobile }) => {
		test.skip(!isMobile, 'the phone nav');
		await page.addInitScript(() =>
			document.addEventListener(
				'DOMContentLoaded',
				() => (document.documentElement.style.fontSize = '32px')
			)
		);
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		await page.getByRole('button', { name: 'Haken entfernen' }).filter({ visible: true }).click();
		await expect(page.getByRole('button', { name: 'Rückgängig' })).toBeVisible();
		const nav = (await page.locator('[data-bottom-nav]').boundingBox())!;
		await expect
			.poll(async () => {
				const toast = (await page.locator('[data-sonner-toast]').boundingBox())!;
				return toast.y + toast.height;
			})
			.toBeLessThanOrEqual(nav.y);
	});

	test('a re-sort the ticks started waits while a card is focused', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await expect(general(page).getByRole('button').first()).toBeVisible();
		// Counted from the tick on: the list requests a re-sort would send.
		let lists = 0;
		page.on('request', (request) => {
			if (new URL(request.url()).pathname === '/api/v1/recipes') lists++;
		});
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		await card(page, 'Kartoffelsalat').getByRole('button', { name: '5 fehlen' }).click();
		await expect(page.getByRole('group', { name: 'Fehlt bei Kartoffelsalat' })).toBeVisible();
		// Past the 0.9 s the tick's re-sort would have waited.
		await page.waitForTimeout(1_500);
		expect(lists).toBe(0);
		// "Done" sends it.
		await page.getByRole('button', { name: 'Fertig' }).click();
		await expect.poll(() => lists).toBe(1);
	});

	test('a new order lets go of the focused card, and ticks re-sort again', async ({
		page,
		isMobile
	}) => {
		test.skip(isMobile, 'the sort control sits in the filter panel on a phone');
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await card(page, 'Kartoffelsalat').getByRole('button', { name: '6 fehlen' }).click();
		await expect(page.getByRole('button', { name: 'Fertig' })).toBeVisible();
		await page.getByRole('button', { name: 'Sortierung' }).click();
		await page.getByRole('option', { name: 'A–Z' }).click();
		await expect(general(page)).toBeVisible();
		await expect(page.getByRole('button', { name: 'Fertig' })).toHaveCount(0);
		const lists = page.waitForRequest(
			(request) => new URL(request.url()).searchParams.get('have') === 'Salz'
		);
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		await lists;
	});

	// The row lists what the cards on screen miss, so any filter that
	// changes the cards builds it anew, the time, favorites and author too.
	test('a filter beside the chips rebuilds the tick row', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel&maxMinutes=30`);
		const pills = general(page).locator('button[aria-pressed]');
		await expect(pills.first()).toBeAttached();
		const few = await pills.count();
		await page.getByRole('button', { name: /^Filter bis 30 Min.* entfernen$/ }).click();
		await expect(page).not.toHaveURL(/maxMinutes=/);
		await expect.poll(() => pills.count()).toBeGreaterThan(few);
	});

	// A stamp tapped on the old cards while a new list loads: the list
	// arrives unfrozen, so it lets go of that card too.
	test('a new list lets go of a card focused while it loaded', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await expect(general(page)).toBeVisible();
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(
			(url) =>
				url.pathname === '/api/v1/recipes' && url.searchParams.getAll('ingredients').length === 1,
			async (route) => {
				await held;
				await route.continue();
			}
		);
		await page.getByRole('button', { name: 'Zwiebel entfernen' }).click();
		// From the keyboard, which the row's first pill takes.
		const stamp = card(page, 'Kartoffelsalat').locator('[data-stamp]');
		await stamp.focus();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('button', { name: 'Fertig' })).toBeVisible();
		release();
		await expect(page.getByRole('button', { name: 'Fertig' })).toHaveCount(0);
		await expect(general(page)).toBeVisible();
		// The focus goes back to the stamp, as from "Done".
		await expect(card(page, 'Kartoffelsalat').locator('[data-stamp]')).toBeFocused();
	});

	// The hold reads the focused card's place every frame only while
	// something may move it; a focus left alone costs no frames.
	test('a focused card left alone reads no layout every frame', async ({ page }) => {
		await page.addInitScript(() => {
			const frame = window.requestAnimationFrame.bind(window);
			(window as unknown as { frames: number }).frames = 0;
			window.requestAnimationFrame = (callback) => {
				(window as unknown as { frames: number }).frames++;
				return frame(callback);
			};
		});
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await card(page, 'Kartoffelsalat').locator('[data-stamp]').click();
		await expect(page.getByRole('button', { name: 'Fertig' })).toBeVisible();
		await page.waitForTimeout(2_000);
		const frames = () => page.evaluate(() => (window as unknown as { frames: number }).frames);
		const before = await frames();
		await page.waitForTimeout(1_000);
		expect((await frames()) - before).toBeLessThan(10);
	});

	test('changing the chips lets go of the focused card', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await card(page, 'Kartoffelsalat').getByRole('button', { name: '6 fehlen' }).click();
		await expect(page.getByRole('group', { name: 'Fehlt bei Kartoffelsalat' })).toBeVisible();
		await page.getByRole('button', { name: 'Zwiebel entfernen' }).click();
		await expect(general(page)).toBeVisible();
		await expect(page.getByRole('button', { name: 'Fertig' })).toHaveCount(0);
	});

	test('chips rank by their own order and give the remembered one back', async ({ page }) => {
		const token = await kitchen(page);
		await page.evaluate(() => localStorage.setItem('rezepte-sort', 'title'));
		await page.goto(`/?tags=${token}`);
		const main = page.getByRole('main');
		await expect(main.getByRole('article').first()).toHaveAccessibleName('Flammkuchen');
		await expect(main.getByRole('heading', { level: 2 })).toHaveCount(0);

		await addChip(page, 'zwieb', 'Zwiebel');
		await expect(main.getByRole('heading', { level: 2 })).toHaveText([
			/^Mit Zwiebeln? · 11 Treffer$/
		]);
		await expect(page).not.toHaveURL(/sort=/);

		await page.getByRole('button', { name: /^Zwiebeln? entfernen$/ }).click();
		await expect(main.getByRole('heading', { level: 2 })).toHaveCount(0);
		await expect(main.getByRole('article').first()).toHaveAccessibleName('Flammkuchen');
		expect(await page.evaluate(() => localStorage.getItem('rezepte-sort'))).toBe('title');
	});

	test('an empty result offers to reset the filters and keeps the chips', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token},vegetarisch&ingredients=Speck`);
		await expect(
			page.getByText('Kein Rezept mit Speck passt zu den gesetzten Filtern.')
		).toBeVisible();
		const actions = page.locator('[data-empty]').getByRole('button');
		await expect(actions).toHaveText(['Filter zurücksetzen', 'Zutaten entfernen']);
		await actions.first().click();
		await expect(page).toHaveURL(/ingredients=Speck/);
		await expect(page).not.toHaveURL(/tags=/);
	});

	test('a chip that matches nothing offers only to remove the chips', async ({ page }) => {
		const chip = uniqueToken();
		await page.goto(`/?ingredients=${chip}`);
		await expect(page.getByText(`No recipe contains ${chip}.`)).toBeVisible();
		const actions = page.locator('[data-empty]').getByRole('button');
		await expect(actions).toHaveText(['Remove ingredients']);
		await actions.click();
		await expect(page).not.toHaveURL(/ingredients=/);
	});

	test('an empty result names the text it was searched for', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&q=zzzz&ingredients=Kartoffel`);
		await expect(page.getByText('Kein Rezept mit Kartoffel für „zzzz“ gefunden.')).toBeVisible();
	});

	test('picking an ingredient a broader tick covers keeps that tick', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&have=Essig`);
		await addChip(page, 'rotwein', 'Rotweinessig');
		await expect(page.getByRole('button', { name: 'Rotweinessig entfernen' })).toBeVisible();
		expect(haveParam(page)).toBe('Essig');
	});

	test('the missing line drops whole names, never ending in a comma', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const lines = page.getByRole('main').locator('[data-missing]');
		await expect(lines).toHaveCount(11);
		for (const width of [1440, 360]) {
			await page.setViewportSize({ width, height: 900 });
			await expect
				.poll(() =>
					lines.evaluateAll(
						(all) =>
							all.filter(
								(el) => el.scrollHeight > el.clientHeight + 1 || /,\s*$/.test(el.textContent ?? '')
							).length
					)
				)
				.toBe(0);
		}
	});

	// The stamp and the star sit concentric with the card's corners: the
	// star disc's center and the pill's rounded end are the corner's center,
	// on text cards and on a photo card alike.
	test('the stamp mirrors the star, both concentric with the corners', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Zwiebel`);
		const main = page.getByRole('main');
		await expect(main.locator('[data-stamp]')).toHaveCount(11);
		const id = await main.locator('[data-card]').first().getAttribute('data-card');
		await uploadImage(page, id!, tinyPng([200, 120, 40], 400, 300));
		await page.reload();
		await expect(main.locator('[data-stamp]')).toHaveCount(11);
		await expect(main.locator(`[data-card="${id}"] img`).first()).toBeVisible();
		const centers = await main.locator('[data-card]').evaluateAll((all) =>
			all.map((card) => {
				const c = card.getBoundingClientRect();
				const round = (n: number) => Math.round(n * 2) / 2;
				const corner = round(parseFloat(getComputedStyle(card).borderTopLeftRadius));
				const s = card.querySelector('[data-stamp]')!.getBoundingClientRect();
				const t = card.querySelector('[aria-label="Favorit"]')!.getBoundingClientRect();
				return {
					corner,
					stamp: [round(s.left - c.left + s.height / 2), round(s.top - c.top + s.height / 2)],
					star: [round(c.right - t.right + t.width / 2), round(t.top - c.top + t.height / 2)]
				};
			})
		);
		expect(centers).toHaveLength(11);
		for (const { corner, stamp, star } of centers) {
			expect(stamp).toEqual([corner, corner]);
			expect(star).toEqual([corner, corner]);
		}
	});

	// A hovered pill sets its name bold in the cards, which is wider: the
	// clamp measures again, or the line ran past its last one, cut off. Each
	// line is narrowed and the bold name spaced out, so the push is certain.
	test('a name the hover sets bold never pushes the missing line past its clamp', async ({
		page,
		isMobile
	}) => {
		test.skip(isMobile, 'the hover is desktop-only');
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const lines = page.getByRole('main').locator('[data-missing]');
		await expect(lines).toHaveCount(11);
		await page.addStyleTag({
			content: '[data-missing] { width: 9rem } [data-missing] b { letter-spacing: 0.4em }'
		});
		await general(page).getByRole('button', { name: 'Salz', exact: true }).hover();
		await expect(lines.locator('b', { hasText: 'Salz' }).first()).toBeVisible();
		await expect
			.poll(() =>
				lines.evaluateAll((all) => all.filter((el) => el.scrollHeight > el.clientHeight + 1).length)
			)
			.toBe(0);
	});

	// The reader's own ingredients wrap like the missing line, so a phone
	// card shows every one of them; a tooltip never opens on touch.
	test('your ingredients wrap on the small phone card', async ({ page, isMobile }) => {
		test.skip(!isMobile, 'the two-column card is phone-only');
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const lines = page.getByRole('main').locator('[data-used]');
		await expect(lines).toHaveCount(11);
		for (const width of [320, 360]) {
			await page.setViewportSize({ width, height: 800 });
			await expect(card(page, 'Kartoffelsalat').locator('[data-used]')).toHaveText(
				/^Kartoffeln, Zwiebeln?$/
			);
			await expect
				.poll(() =>
					lines.evaluateAll(
						(all) =>
							all.filter(
								(el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth
							).length
					)
				)
				.toBe(0);
		}
	});

	test('a name too long for the small phone card hyphenates instead of running out', async ({
		page,
		isMobile
	}) => {
		test.skip(!isMobile, 'the two-column card is phone-only');
		const token = await kitchen(page);
		await page.setViewportSize({ width: 320, height: 800 });
		await page.goto(`/?tags=${token}&ingredients=Zwiebel&have=Mehl`);
		const line = card(page, 'Schweineschnitzel mit Bratkartoffeln').locator('[data-missing]');
		await expect(line).toContainText('Schweineschnitzel');
		await expect.poll(() => line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	});

	// A desktop window narrowed below `md` gets the phone's sideways row,
	// which a mouse could only move with shift and the wheel.
	test('a mouse moves the narrow row by its arrows', async ({ page, isMobile }) => {
		test.skip(isMobile, 'a mouse; a touch screen swipes and gets no arrows');
		await page.setViewportSize({ width: 400, height: 800 });
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const pills = general(page).locator('button[aria-pressed]');
		await expect(pills.first()).toBeVisible();
		const scroller = general(page);
		const previous = page.getByRole('button', { name: 'Vorherige Zutaten' });
		const next = page.getByRole('button', { name: 'Weitere Zutaten' });
		await expect(previous).toBeHidden();
		await expect(next).toBeVisible();
		// Where the arrows leave the row: the scroller's edges and scroll
		// offset, and every pill's edges in the scroller's own coordinates.
		const state = () =>
			scroller.evaluate((el) => {
				const view = el.getBoundingClientRect();
				return {
					left: el.scrollLeft,
					width: el.clientWidth,
					pills: [...el.querySelectorAll('button[aria-pressed]')]
						.map((pill) => pill.getBoundingClientRect())
						.map((box) => [box.left - view.left, box.right - view.left])
				};
			});
		const settled = async () => {
			let last = -1;
			await expect
				.poll(async () => {
					const now = (await state()).left;
					const same = now === last;
					last = now;
					return same;
				})
				.toBe(true);
			return state();
		};

		// A step stops on a pill's edge: the pill the edge cut starts 56px
		// in, clear of the other arrow and its solid bed.
		await next.click();
		const forward = await settled();
		expect(forward.left).toBeGreaterThan(150);
		expect(forward.pills.some(([left]) => Math.abs(left - 56) <= 1)).toBe(true);
		await expect(previous).toBeVisible();

		// From the end the previous arrow mirrors it: the cut pill ends 56px
		// before the right edge.
		await scroller.evaluate((el) => (el.scrollLeft = el.scrollWidth));
		await expect(next).toBeHidden();
		await previous.click();
		const back = await settled();
		expect(back.pills.some(([, right]) => Math.abs(back.width - right - 56) <= 1)).toBe(true);
		await expect(next).toBeVisible();
	});

	// A browser leaves a focused pill where it is while any of it shows,
	// which on the narrow row was under an arrow or past the edge.
	test('Tab brings each pill of the narrow row clear of the arrows', async ({
		page,
		isMobile,
		browserName
	}) => {
		test.skip(isMobile, 'a keyboard and the mouse arrows');
		await page.setViewportSize({ width: 500, height: 800 });
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const pills = general(page).locator('button[aria-pressed]');
		await expect(pills.first()).toBeVisible();
		// A dozen pills cross the arrow's edge often enough.
		const count = Math.min(await pills.count(), 12);
		// Whether the focused pill lies whole inside the row and under no
		// arrow that shows.
		const clear = () =>
			page.evaluate(() => {
				const pill = document.activeElement!.getBoundingClientRect();
				const row = document.activeElement!.closest('[role=group]')!;
				const view = row.getBoundingClientRect();
				const arrows = [...row.parentElement!.querySelectorAll(':scope > button')]
					.filter((arrow) => getComputedStyle(arrow).visibility === 'visible')
					.map((arrow) => arrow.getBoundingClientRect());
				return (
					pill.left >= view.left - 0.5 &&
					pill.right <= view.right + 0.5 &&
					arrows.every((arrow) => arrow.right <= pill.left || arrow.left >= pill.right)
				);
			});
		// Safari's Tab skips buttons unless Option is held.
		const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
		await pills.first().focus();
		for (let i = 1; i < count; i++) {
			await page.keyboard.press(tab);
			await expect(pills.nth(i)).toBeFocused();
			await expect.poll(clear).toBe(true);
		}
		for (let i = count - 2; i >= 0; i--) {
			await page.keyboard.press(`Shift+${tab}`);
			await expect(pills.nth(i)).toBeFocused();
			await expect.poll(clear).toBe(true);
		}
	});

	// Below `md` every pill shows, so "+N more" would name nothing hidden.
	test('the narrow row shows every pill and no "+N more"', async ({ page, isMobile }) => {
		if (!isMobile) await page.setViewportSize({ width: 400, height: 800 });
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const pills = general(page).locator('button[aria-pressed]');
		await expect(pills.first()).toBeVisible();
		await expect.poll(() => pills.count()).toBeGreaterThan(11);
		await expect(general(page).getByRole('button', { name: /^\+\d+ weitere$/ })).toBeHidden();
	});

	test('the row opens past its cap and marks a hovered item in the cards', async ({
		page,
		isMobile
	}) => {
		test.skip(isMobile, 'the cap and the hover are desktop-only');
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const pills = general(page).locator('button[aria-pressed]');
		await expect(pills.first()).toBeVisible();
		const visible = () =>
			pills.evaluateAll((all) => all.filter((el) => el.checkVisibility()).length);
		expect(await visible()).toBe(11);
		const more = general(page).getByRole('button', { name: /^\+\d+ weitere$/ });
		await expect(more).toHaveAttribute('aria-expanded', 'false');
		await more.click();
		await expect.poll(visible).toBeGreaterThan(11);

		// The same button folds the row back and keeps the focus.
		const fewer = general(page).getByRole('button', { name: 'Weniger', exact: true });
		await expect(fewer).toHaveAttribute('aria-expanded', 'true');
		await expect(fewer).toBeFocused();
		await fewer.click();
		await expect.poll(visible).toBe(11);
		await expect(more).toBeFocused();
		await more.press('Enter');
		await expect.poll(visible).toBeGreaterThan(11);

		await general(page).getByRole('button', { name: 'Senf', exact: true }).hover();
		await expect(
			card(page, 'Kartoffelsalat').locator('[data-missing] b', { hasText: 'Senf' })
		).toBeVisible();
	});

	// The hint's height the row keeps after the first tick is the folded
	// row's: taken while "+N more" stood open, it stayed after "Less" as an
	// empty band and the focused sheet carried it along.
	test('"Less" after a tick folds the row back, and the focused sheet ends at its pills', async ({
		page,
		isMobile
	}) => {
		test.skip(isMobile, 'the cap is desktop-only');
		// A tablet's width, where the folded row takes more lines than the
		// focused card's pills.
		await page.setViewportSize({ width: 900, height: 900 });
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const row = page.locator('[data-tick-row]');
		await expect(general(page).getByRole('button').first()).toBeVisible();
		const folded = (await row.boundingBox())!.height;
		await general(page)
			.getByRole('button', { name: /^\+\d+ weitere$/ })
			.click();
		await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(folded);
		await general(page).getByRole('button', { name: 'Salz', exact: true }).click();
		await general(page).getByRole('button', { name: 'Weniger', exact: true }).click();
		await expect.poll(async () => (await row.boundingBox())!.height).toBe(folded);

		// The focused sheet ends under its own pills, whatever room the
		// sticky box keeps; past it the page shows and takes the pointer.
		await card(page, 'Kartoffelsalat')
			.getByRole('button', { name: /fehlen$/ })
			.click();
		const pills = page.getByRole('group', { name: 'Fehlt bei Kartoffelsalat' });
		await expect(pills).toBeVisible();
		const box = (await pills.boundingBox())!;
		const under = await page.evaluate(
			([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-tick-row]'),
			[box.x + 8, box.y + box.height + 20]
		);
		expect(under).toBe(false);
	});

	// The opened group scrolls inside; folded, it kept that scroll and showed
	// an empty band with neither a pill nor "+N more".
	test('"Less" on a focused card scrolls its pills back to the top', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 500 });
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await card(page, 'Sauerbraten').getByRole('button', { name: /fehl/ }).click();
		const group = page.getByRole('group', { name: 'Fehlt bei Sauerbraten' });
		await group.getByRole('button', { name: /^\+\d+ weitere$/ }).click();
		await group.evaluate((el) => (el.scrollTop = el.scrollHeight));
		expect(await group.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
		await group.getByRole('button', { name: 'Weniger', exact: true }).click();
		await expect.poll(() => group.evaluate((el) => el.scrollTop)).toBe(0);
		await expect(group.locator('button[data-key]').first()).toBeInViewport();
		await expect(group.getByRole('button', { name: /^\+\d+ weitere$/ })).toBeInViewport();
	});

	test('a chip from the link says what else it covers, also on focus', async ({ page }) => {
		await page.route(
			(url) => url.pathname === '/api/v1/ingredients',
			(route) =>
				route.fulfill({
					json: {
						items: [{ name: 'Zwiebel', key: 'zwiebel', count: 7, also: ['Frühlingszwiebeln'] }]
					}
				})
		);
		await page.goto('/?ingredients=Zwiebel');
		const remove = page.getByRole('button', { name: 'Remove Zwiebel' });
		await expect(remove).toHaveAccessibleDescription('Also covers: Frühlingszwiebeln');
		await remove.focus();
		await expect(page.getByRole('tooltip')).toHaveText('Also covers: Frühlingszwiebeln');
	});

	// The server ranks names by use, so a rare chip sits behind the common
	// names its word starts; the lookup still finds it.
	test('a rare chip from the link still says what it covers', async ({ page }) => {
		await page.route(
			(url) => url.pathname === '/api/v1/ingredients',
			(route) => {
				const limit = Number(new URL(route.request().url()).searchParams.get('limit'));
				const common = ['Eier', 'Eigelb', 'Eiweiß', 'Eisbergsalat'].map((name) => ({
					name,
					key: name.toLowerCase(),
					count: 9,
					also: []
				}));
				const rare = { name: 'Eis', key: 'eis', count: 1, also: ['Vanilleeis'] };
				return route.fulfill({ json: { items: [...common, rare].slice(0, limit) } });
			}
		);
		await page.goto('/?ingredients=Eis');
		await expect(page.getByRole('button', { name: 'Remove Eis' })).toHaveAccessibleDescription(
			'Also covers: Vanilleeis'
		);
	});

	// From md the tooltip stands above the chip: below it covered the tags.
	test('a desktop chip tooltip leaves the row under the field free', async ({ page, isMobile }) => {
		test.skip(isMobile, 'the desktop layout');
		await page.route(
			(url) => url.pathname === '/api/v1/ingredients',
			(route) =>
				route.fulfill({
					json: {
						items: [{ name: 'Zwiebel', key: 'zwiebel', count: 7, also: ['Frühlingszwiebeln'] }]
					}
				})
		);
		await page.goto('/?ingredients=Zwiebel');
		const remove = page.getByRole('button', { name: 'Remove Zwiebel' });
		await remove.focus();
		const tip = await page.getByRole('tooltip').boundingBox();
		const field = await searchField(page).locator('..').boundingBox();
		expect(tip!.y + tip!.height).toBeLessThanOrEqual(field!.y);

		// Hovered while the suggestions are open, it stays clear of them too.
		await searchField(page).fill('zw');
		const list = page.getByRole('listbox', { name: 'Suggestions' });
		await expect(list).toBeVisible();
		await remove.locator('..').hover({ position: { x: 12, y: 16 } });
		const hovered = await page.getByRole('tooltip').boundingBox();
		const frame = await list.locator('..').boundingBox();
		expect(hovered!.y + hovered!.height).toBeLessThanOrEqual(frame!.y);
	});

	// A link holds what a hand wrote: the client keeps one chip per key and
	// at most the server's 20, and at 20 the field says why it offers none.
	test('chips keep to one per ingredient and the server cap', async ({ page }) => {
		await page.goto('/?ingredients=Zwiebel&ingredients=Zwiebeln');
		await expect(page.getByRole('button', { name: /^Remove Zwiebel/ })).toHaveCount(1);

		const asked: string[] = [];
		page.on('request', (r) => {
			if (new URL(r.url()).pathname === '/api/v1/ingredients') asked.push(r.url());
		});
		const many = Array.from({ length: 22 }, (_, i) => `ingredients=Item${i}x`).join('&');
		await page.goto(`/?${many}`);
		await expect(page.getByRole('button', { name: /^Remove Item/ })).toHaveCount(20);
		const field = searchField(page);
		await field.fill('zw');
		await expect(
			page.getByText('Up to 20 ingredients. Remove one first, then you can add another.')
		).toBeVisible();
		await expect(field).toHaveAccessibleDescription(
			'Up to 20 ingredients. Remove one first, then you can add another.'
		);
		// A listbox holds only options and groups.
		const roles = await page
			.getByRole('listbox', { name: 'Suggestions' })
			.evaluate((list) => [...list.children].map((child) => child.getAttribute('role')));
		expect(roles.filter((role) => role !== 'option' && role !== 'group')).toEqual([]);
		expect(asked.filter((url) => url.includes('q=zw'))).toEqual([]);
	});

	// "Reset filters" with no filter on only dropped the text; the way out
	// says what it does and leaves the focus in the field.
	test('an empty result from the text alone offers to clear the search', async ({
		page,
		isMobile
	}) => {
		const chip = uniqueToken();
		await createRecipe(page, { ...loadFixture(0), title: `Pie ${chip}` });
		await page.goto('/?q=qxjvw');
		const actions = page.locator('[data-empty]').getByRole('button');
		await expect(actions.first()).toHaveText('Clear search');
		await actions.first().click();
		await expect(page).not.toHaveURL(/q=/);
		await expect(searchField(page)).toBeFocused();
		await expect(page.getByRole('listbox', { name: 'Suggestions' })).toHaveCount(0);

		await page.goto(`/?ingredients=${chip}`);
		const remove = page.locator('[data-empty]').getByRole('button', { name: 'Remove ingredients' });
		// A finger's 44px on a touch screen.
		if (isMobile) expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		await remove.click();
		await expect(searchField(page)).toBeFocused();
	});

	// Chips leave the input any width at any breakpoint, and a placeholder
	// cut mid-word ("Ingredient or wor") reads as broken: it gives way to the
	// short one instead.
	test('the field never cuts its placeholder', async ({ page }) => {
		const placeholderFits = () =>
			field(page).evaluate((input: HTMLInputElement) => {
				const style = getComputedStyle(input);
				const context = document.createElement('canvas').getContext('2d')!;
				context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
				const room =
					input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
				return context.measureText(input.placeholder).width <= room;
			});
		// Five page loads, each measured at every width: a resize lays the
		// chips out again without a load, which took over two seconds on CI.
		test.setTimeout(60_000);
		// German runs longest, and some chip runs leave the input a pixel short.
		await kitchen(page, 1);
		const names = ['Zwiebel', 'Kartoffeln', 'Essig', 'Senf'];
		const urls = names.map(
			(_, n) =>
				'/?' +
				names
					.slice(0, n + 1)
					.map((name) => `ingredients=${name}`)
					.join('&')
		);
		for (const url of ['/', ...urls]) {
			await page.goto(url);
			for (const width of [320, 768, 1024, 1180, 1280]) {
				await page.setViewportSize({ width, height: 800 });
				await expect.poll(placeholderFits, { message: `${width} ${url}` }).toBe(true);
			}
		}
	});

	// From md to lg the chips leave the field too little room beside the
	// toolbar: it takes the whole line and the toolbar the next.
	test('the field takes its own line beside chips below lg', async ({ page, isMobile }) => {
		test.skip(isMobile, 'the desktop layout');
		await page.setViewportSize({ width: 900, height: 800 });
		await page.goto('/?ingredients=Zwiebel&ingredients=Kartoffeln');
		const field = await searchField(page).locator('..').boundingBox();
		const filter = await page.getByRole('button', { name: /^Filter/ }).boundingBox();
		expect(field!.height).toBeLessThanOrEqual(52);
		expect(filter!.y).toBeGreaterThan(field!.y + field!.height);
		expect(Math.abs(filter!.x - field!.x)).toBeLessThanOrEqual(1);

		await page.setViewportSize({ width: 1280, height: 800 });
		const wide = await searchField(page).locator('..').boundingBox();
		const beside = await page.getByRole('button', { name: /^Filter/ }).boundingBox();
		expect(beside!.x).toBeGreaterThan(wide!.x + wide!.width);
	});

	// A landscape phone is wider than md and an iPad's keyboard covers half
	// of it: wherever the pointer is coarse the field lifts and the list
	// ends above the keyboard, even when the room left holds one option.
	// Chromium shrinks the layout for the keyboard, which a resize stands in for.
	for (const [width, height, keyboard] of [
		[915, 412, 200],
		[740, 360, 190],
		[1024, 768, 330]
	]) {
		test(`a touch screen at ${width}x${height} shows an ingredient above the keyboard`, async ({
			page,
			isMobile
		}) => {
			test.skip(!isMobile, 'a coarse pointer');
			await page.route(
				(url) => url.pathname === '/api/v1/ingredients',
				(route) =>
					route.fulfill({
						json: { items: [{ name: 'Zwiebel', key: 'zwiebel', count: 7, also: [] }] }
					})
			);
			// Enough cards that the page scrolls the field to its top.
			for (let i = 0; i < 6; i++) await createRecipe(page, loadFixture(i));
			await page.setViewportSize({ width, height });
			await page.goto('/');
			// The field scrolls to the top once, on focus: tapped before the
			// cards are in, the page is too short to scroll.
			await expect(cards(page).nth(5)).toBeVisible();
			const field = searchField(page);
			await field.tap();
			// The keyboard comes up as the field glides to the top.
			await expect
				.poll(async () => (await field.boundingBox())!.y, { timeout: 3_000 })
				.toBeLessThan(24);
			await page.setViewportSize({ width, height: height - keyboard });
			await field.fill('zw');
			const option = page
				.getByRole('group', { name: 'Add ingredient' })
				.getByRole('option', { name: /^Zwiebel/ });
			await expect(option).toBeVisible();
			await expect
				.poll(async () => {
					const box = await option.boundingBox();
					const list = await page.getByRole('listbox').boundingBox();
					// Its name shows: at least the upper 80% within the list and the screen.
					const bottom = Math.min(list!.y + list!.height, height - keyboard);
					return box!.y + box!.height * 0.8 <= bottom;
				})
				.toBe(true);
			// A mouse hint has no place on a touch screen.
			await expect(page.getByRole('button', { name: /command palette/i })).toBeHidden();
		});
	}

	// The clear ✕ keeps its padding only while there is text to clear.
	test('two chips at 320px fit one line beside the add hint', async ({ page, isMobile }) => {
		test.skip(!isMobile, 'the phone layout');
		await page.setViewportSize({ width: 320, height: 568 });
		await page.goto('/?ingredients=Zwiebel&ingredients=Kartoffeln');
		const box = await searchField(page).locator('..').boundingBox();
		expect(box!.height).toBeLessThan(100);
	});

	test('phone chips share a line, keep a 44px ✕ and drop the keyboard on a pick', async ({
		page,
		isMobile
	}) => {
		test.skip(!isMobile, 'the phone layout');
		await page.route(
			(url) => url.pathname === '/api/v1/ingredients',
			(route) =>
				route.fulfill({
					json: { items: [{ name: 'Essig', key: 'essig', count: 3, also: ['Rotweinessig'] }] }
				})
		);
		await page.setViewportSize({ width: 360, height: 780 });
		await page.goto('/?ingredients=Zwiebel&ingredients=Kartoffeln');
		const remove = page.getByRole('button', { name: /^Remove (Zwiebel|Kartoffeln)$/ });
		await expect(remove).toHaveCount(2);
		const [a, b] = await Promise.all((await remove.all()).map((x) => x.boundingBox()));
		expect(a!.y).toBe(b!.y);

		// The ✕'s ::after reaches 44x44: its four corners land on the button.
		const hit = await remove.first().evaluate((el) => {
			const box = el.getBoundingClientRect();
			const after = getComputedStyle(el, '::after');
			const area = {
				left: box.left + parseFloat(after.left),
				right: box.right - parseFloat(after.right),
				top: box.top + parseFloat(after.top),
				bottom: box.bottom - parseFloat(after.bottom)
			};
			const points = [
				[area.left + 1, area.top + 1],
				[area.right - 1, area.top + 1],
				[area.left + 1, area.bottom - 1],
				[area.right - 1, area.bottom - 1]
			];
			return {
				width: area.right - area.left,
				height: area.bottom - area.top,
				misses: points.filter(([x, y]) => document.elementFromPoint(x, y) !== el).length
			};
		});
		expect(hit.width).toBeGreaterThanOrEqual(44);
		expect(hit.height).toBeGreaterThanOrEqual(44);
		expect(hit.misses).toBe(0);

		const field = page.getByRole('combobox', { name: 'Search recipes' });
		await field.tap();
		await field.fill('ess');
		await page.getByRole('option', { name: /^Essig/ }).tap();
		await expect(page.getByRole('button', { name: 'Remove Essig' })).toBeVisible();
		await expect(field).not.toBeFocused();
	});

	test('a long press on a chip shows what it covers until the finger lifts', async ({
		page,
		isMobile
	}) => {
		test.skip(!isMobile, 'a touch screen');
		await page.route(
			(url) => url.pathname === '/api/v1/ingredients',
			(route) =>
				route.fulfill({
					json: {
						items: [{ name: 'Zwiebel', key: 'zwiebel', count: 7, also: ['Frühlingszwiebeln'] }]
					}
				})
		);
		await page.goto('/?ingredients=Zwiebel');
		const chip = page.getByRole('button', { name: 'Remove Zwiebel' }).locator('..');
		const box = (await chip.boundingBox())!;
		const tooltip = page.getByRole('tooltip').filter({ visible: true });
		const touch = await page.context().newCDPSession(page);
		const at = { x: box.x + 16, y: box.y + box.height / 2 };
		await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
		await expect(tooltip).toHaveText('Also covers: Frühlingszwiebeln');
		await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(tooltip).toHaveCount(0, { timeout: 500 });
	});

	// Ticking is watching the focused card's missing line shrink: a phone
	// too short for the row and the whole card scrolls on to that line,
	// and the row takes at most a share of the screen.
	test("a short phone keeps the focused card's missing line in view", async ({
		page,
		isMobile
	}) => {
		test.skip(!isMobile, 'a phone');
		const token = await kitchen(page);
		for (const [width, height] of [
			[320, 568],
			[740, 360]
		]) {
			await page.setViewportSize({ width, height });
			await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
			const schnitzel = card(page, 'Schweineschnitzel mit Bratkartoffeln');
			await schnitzel.locator('[data-stamp]').click();
			await expect(page.getByRole('button', { name: 'Fertig' })).toBeVisible();
			await page.waitForTimeout(500);
			const sheet = (await page.locator('[data-tick-row] > div').boundingBox())!;
			const line = (await schnitzel.locator('[data-missing]').boundingBox())!;
			const bar = (await page.locator('[data-bottom-nav]').boundingBox())!;
			expect(sheet.height).toBeLessThanOrEqual(height * 0.45);
			expect(line.y).toBeGreaterThanOrEqual(sheet.y + sheet.height);
			expect(line.y + line.height).toBeLessThanOrEqual(bar.y);
		}
	});

	// A tablet's "Done" sits beside the pills at a mouse's 40px; a finger
	// gets 44.
	test('"Done" is a finger\'s size on a touch tablet', async ({ page, isMobile }) => {
		test.skip(!isMobile, 'a touch screen');
		await page.setViewportSize({ width: 1024, height: 768 });
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await card(page, 'Kartoffelsalat').locator('[data-stamp]').click();
		const done = page.getByRole('button', { name: 'Fertig' });
		await expect(done).toBeVisible();
		expect((await done.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	});

	test('a focused card sits below the sticky row on a phone', async ({ page }) => {
		const token = await kitchen(page);
		await page.setViewportSize({ width: 360, height: 780 });
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		const last = page.getByRole('main').getByRole('article').last();
		await last.scrollIntoViewIfNeeded();
		await last.getByRole('button', { name: /fehl/ }).click();
		await expect(page.getByRole('button', { name: 'Fertig' })).toBeVisible();
		await page.waitForTimeout(500);
		const row = (await page.locator('[data-tick-row]').boundingBox())!;
		const box = (await last.boundingBox())!;
		expect(row.y).toBeLessThanOrEqual(1);
		// 12px under the sticky row.
		expect(Math.abs(box.y - (row.y + row.height) - 12)).toBeLessThanOrEqual(2);

		// On a phone the filter is an icon beside the field.
		const filter = page.getByRole('button', { name: 'Filter', exact: true });
		expect((await filter.boundingBox())!.width).toBeLessThanOrEqual(48);
	});

	test('the suggestions span the search row on a phone', async ({ page, isMobile }) => {
		// Desktop Chrome's scrollbar takes 15px of a 320px window; a phone's overlays.
		test.skip(!isMobile, 'the phone layout');
		// More tags than the room above the keyboard holds rows.
		const recipe = loadFixture(0);
		const tags = Array.from({ length: 8 }, () => uniqueToken());
		await createRecipe(page, { ...recipe, tags: [...recipe.tags, ...tags] });
		await page.setViewportSize({ width: 320, height: 568 });
		await page.goto('/');
		const field = searchField(page);
		// On a phone the filter is an icon beside the field, chips or not.
		const filter = page.getByRole('button', { name: 'Filters', exact: true });
		const filterBox = (await filter.boundingBox())!;
		expect(filterBox.width).toBeLessThanOrEqual(48);
		// The phone's placeholder fits the field.
		const fit = await field.evaluate((input: HTMLInputElement) => {
			const style = getComputedStyle(input);
			const context = document.createElement('canvas').getContext('2d')!;
			context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
			return {
				text: context.measureText(input.placeholder).width,
				room: input.clientWidth - parseFloat(style.paddingLeft)
			};
		});
		expect(fit.text).toBeLessThanOrEqual(fit.room);

		await field.click();
		const listbox = page.getByRole('listbox', { name: 'Suggestions' });
		await expect(listbox).toBeVisible();
		const frame = (await listbox.locator('..').boundingBox())!;
		const wrapper = (await field.locator('..').boundingBox())!;
		expect(Math.abs(frame.x - wrapper.x)).toBeLessThanOrEqual(1);
		expect(Math.abs(frame.x + frame.width - (filterBox.x + filterBox.width))).toBeLessThanOrEqual(
			1
		);
		// The header's dotted rule hides under the open list, or its ends
		// poke out past the list's rounded corners.
		const rule = () =>
			field.evaluate(
				(input) => getComputedStyle(input.closest('.border-dotted')!).borderBottomColor
			);
		await expect.poll(rule).toBe('rgba(0, 0, 0, 0)');

		// A keyboard that shrinks the layout, as on Android: the list ends at
		// least 12px above it, cut through a row at 48-55% so it shows that it
		// scrolls (fitAboveKeyboard).
		await page.setViewportSize({ width: 320, height: 315 });
		const fitted = () =>
			listbox.evaluate((node) => {
				const bottom = node.getBoundingClientRect().bottom;
				const frame = node.parentElement!.getBoundingClientRect().bottom;
				const cut = [...node.querySelectorAll('[role=option]')]
					.map((option) => option.getBoundingClientRect())
					.find((r) => r.top < bottom && r.bottom > bottom);
				return {
					gap: Math.round(innerHeight - frame),
					cut: cut ? (bottom - cut.top) / cut.height : 0,
					scrolls: node.scrollHeight > node.clientHeight
				};
			});
		await expect.poll(async () => (await fitted()).gap).toBeGreaterThanOrEqual(12);
		const shown = await fitted();
		expect(shown.scrolls).toBe(true);
		expect(shown.cut).toBeGreaterThanOrEqual(0.47);
		expect(shown.cut).toBeLessThanOrEqual(0.56);
		// A touch screen past a phone (an iPad) still fits the list to the
		// room it has, within the stylesheet's 26rem.
		await page.setViewportSize({ width: 1024, height: 768 });
		await expect
			.poll(() => listbox.evaluate((node) => parseFloat((node as HTMLElement).style.maxHeight)))
			.toBeLessThanOrEqual(26 * 16);
		await page.setViewportSize({ width: 320, height: 568 });
		await page.keyboard.press('Escape');
		await expect(listbox).toHaveCount(0);
		await expect.poll(rule).not.toBe('rgba(0, 0, 0, 0)');
	});

	// A new list swaps the grids (the skeleton's too), and for a moment the
	// page is shorter than where it stands: the browser clamped the scroll
	// and dropped the field the focus lifted. `reserve` holds the height.
	test.describe('the search field on a phone', () => {
		// WebKit's service worker answers the list itself, past `page.route`.
		test.use({ serviceWorkers: 'block' });

		async function lifted(page: Page) {
			// Enough cards that the page can scroll the field to the top.
			for (let i = 0; i < 6; i++) await createRecipe(page, loadFixture(i));
			await page.setViewportSize({ width: 320, height: 568 });
			await page.goto('/');
			await expect(cards(page).first()).toBeVisible();
			const field = searchField(page);
			const top = async () => (await field.locator('..').boundingBox())!.y;
			await field.tap();
			await expect.poll(top).toBeLessThanOrEqual(17);
			return { field, top };
		}
		const answer = (page: Page) =>
			page.waitForResponse(
				(r) => new URL(r.url()).pathname === '/api/v1/recipes' && r.url().includes('q=')
			);

		test('the search field stays at the top while typing', async ({ page, isMobile }) => {
			test.skip(!isMobile, "the focus scroll is the phone's");
			const { field, top } = await lifted(page);
			const answered = answer(page);
			await field.pressSequentially('on');
			await answered;
			await page.evaluate(() => new Promise(requestAnimationFrame));
			expect(await top()).toBeLessThanOrEqual(17);
		});

		test('the search field stays at the top while typing on a slow network', async ({
			page,
			isMobile
		}) => {
			test.skip(!isMobile, "the focus scroll is the phone's");
			let hits = 0;
			await page.route(
				(url) => url.pathname === '/api/v1/recipes' && url.searchParams.has('q'),
				async (route) => {
					hits++;
					// Long past the page's 300 ms skeleton delay: a loaded CI machine
					// polled right past a shorter window.
					await new Promise((resolve) => setTimeout(resolve, 2000));
					await route.continue();
				}
			);
			const { field, top } = await lifted(page);
			const answered = answer(page);
			await field.pressSequentially('o');
			// The page's skeleton, not a card's photo frame (also bg-skeleton).
			await expect(page.locator('main [class*="animate-pulse"]').first()).toBeVisible();
			expect(await top()).toBeLessThanOrEqual(17);
			await answered;
			await page.evaluate(() => new Promise(requestAnimationFrame));
			expect(await top()).toBeLessThanOrEqual(17);
			expect(hits).toBeGreaterThan(0);
		});

		// The room only holds the field where it stands: a short list under it
		// reaches the screen's bottom and no further, not the full list's height.
		test('a short list keeps no room past the screen', async ({ page, isMobile }) => {
			test.skip(!isMobile, "the focus scroll is the phone's");
			const token = uniqueToken();
			const tag = `${token}short`;
			await createRecipe(page, { ...loadFixture(1), title: `Short ${token}`, tags: [tag] });
			const { field, top } = await lifted(page);
			await field.fill(token);
			const answered = page.waitForResponse(
				(r) => new URL(r.url()).pathname === '/api/v1/recipes' && r.url().includes(`tags=${tag}`)
			);
			await page
				.getByRole('listbox', { name: 'Suggestions' })
				.getByRole('option', { name: new RegExp(`^${tag}`) })
				.tap();
			await answered;
			await expect(cards(page)).toHaveText([`Short ${token}`]);
			await expect(field).toBeFocused();
			await page.evaluate(() => new Promise(requestAnimationFrame));
			expect(await top()).toBeLessThanOrEqual(17);
			const past = await page.evaluate(
				() => document.documentElement.scrollHeight - innerHeight - scrollY
			);
			expect(past).toBeLessThanOrEqual(1);
			// The shrunk room still holds the field through the next list.
			const next = answer(page);
			await field.pressSequentially('zz');
			await next;
			await page.evaluate(() => new Promise(requestAnimationFrame));
			expect(await top()).toBeLessThanOrEqual(17);
		});
	});
});

test('at 360 every section name fits the phone bar, in German too', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the bar is the phone header');
	// "Bearbeitungsrechte" is the longest name: it needs the bar's whole middle.
	const username = `bar${uniqueToken()}`.slice(0, 20);
	await createUser(page, { username, role: 'user', locale: 'de' });
	await page.context().clearCookies();
	await login(page, username);
	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto('/recipes/new');
	const bar = page.locator('[data-editor-bar]');
	for (const name of ['Grunddaten', 'Bilder', 'Zutaten', 'Schritte', 'Bearbeitungsrechte']) {
		await bar.getByRole('button', { name: /Inhalt öffnen/ }).click();
		await page
			.getByRole('dialog')
			.getByRole('button', { name: new RegExp(name) })
			.click();
		const label = bar.getByText(name, { exact: true });
		await expect(label).toBeVisible();
		for (const colorScheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme });
			expect(
				await label.evaluate((el) => el.scrollWidth <= el.clientWidth),
				`${name} ${colorScheme}`
			).toBe(true);
		}
	}
});
