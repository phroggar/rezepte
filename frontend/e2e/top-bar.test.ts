import { expect, test, type Page } from '@playwright/test';
import { createRecipe, createUser, loadFixture, login, uniqueToken } from './helpers';

test.skip(({ isMobile }) => isMobile, 'the top bar is desktop-only');

const places = (page: Page) => page.getByRole('banner').getByRole('navigation');

test('the places mark where you are, and give way on a recipe', async ({ page }) => {
	await login(page);
	const lists = places(page).getByRole('link', { name: /^Lists/ });
	const week = places(page).getByRole('link', { name: /^Plans/ });
	await expect(places(page).getByRole('link', { name: 'Recipes' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	// One click to either side of the lists place.
	await lists.click();
	await expect(page).toHaveURL(/\/lists$/);
	await expect(lists).toHaveAttribute('aria-current', 'page');
	await expect(places(page).getByRole('link', { name: 'Recipes' })).not.toHaveAttribute(
		'aria-current'
	);
	await week.click();
	await expect(page).toHaveURL(/\/plans$/);
	await expect(week).toHaveAttribute('aria-current', 'page');
	await expect(lists).not.toHaveAttribute('aria-current');

	const recipe = await createRecipe(page, loadFixture(0));
	await page.goto(`/recipes/${recipe.slug}`);
	await expect(page.getByRole('banner').getByRole('link', { name: 'Edit' })).toBeVisible();
	await expect(places(page)).toHaveCount(0);
});

// The places sit in the exact middle, nothing in the bar overlaps, and the
// action ticket folds only where its labels do not fit, the import stub
// before "New recipe" or "New list" - in both languages, whose labels differ
// in length.
for (const locale of ['en', 'de'] as const) {
	test(`the places stay centered and "New recipe" or "New list" fits at every width (${locale})`, async ({
		page
	}) => {
		// An account of that language: the login sets the interface from it.
		const username = `bar${locale}${uniqueToken()}`;
		await login(page);
		await createUser(page, { username, role: 'user', locale });
		await page.context().clearCookies();
		await login(page, username);
		await expect(places(page)).toBeVisible();
		const seen = new Set<string>();
		const failures: string[] = [];
		// The recipes, then the plans and the lists reached through the bar,
		// whose "New plan" (a coupon alone) and "New list" have labels of
		// their own to measure.
		const doors = {
			plans: locale === 'de' ? 'Pläne' : 'Plans',
			lists: locale === 'de' ? 'Listen' : 'Lists'
		};
		for (const place of ['recipes', 'plans', 'lists'] as const) {
			if (place !== 'recipes') {
				await page.setViewportSize({ width: 1440, height: 700 });
				await places(page)
					.getByRole('link', { name: new RegExp(`^${doors[place]}`) })
					.click();
				await expect(page).toHaveURL(new RegExp(`/${place}$`));
			}
			for (let width = 768; width <= 1440; width += 24) {
				await page.setViewportSize({ width, height: 700 });
				// Two frames: the resize, then the measurement it triggers.
				await page.evaluate(
					() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
				);
				const bar = await page.evaluate(() => {
					const header = document.querySelector('header')!.getBoundingClientRect();
					const nav = document.querySelector('header nav')!.getBoundingClientRect();
					const row = document.querySelector('header > :last-child > div')!.getBoundingClientRect();
					const newRecipe = document.querySelector('header [data-new]')!;
					// The plans' coupon stands alone, without a stub.
					const stub = newRecipe.previousElementSibling;
					return {
						offCenter: Math.abs(nav.left + nav.width / 2 - (header.left + header.width / 2)),
						gap: row.left - nav.right,
						overflow: row.right - (header.right - 32),
						labeled: (newRecipe.textContent ?? '').trim().length > 0,
						stubLabeled: (stub?.textContent ?? '').trim().length > 0,
						// The ticket is the nav's height; a wrapped label would grow it.
						tall: newRecipe.getBoundingClientRect().height > 42
					};
				});
				seen.add(`${bar.stubLabeled}/${bar.labeled}`);
				const outOfOrder = bar.stubLabeled && !bar.labeled;
				if (bar.offCenter > 1 || bar.gap < 16 || bar.overflow > 1 || bar.tall || outOfOrder) {
					failures.push(`${place} ${width}px: ${JSON.stringify(bar)}`);
				}
			}
		}
		expect(failures).toEqual([]);
		// All three folds occur across the range, so the check saw each.
		expect([...seen].sort()).toEqual(['false/false', 'false/true', 'true/true']);
		await expect(
			page
				.getByRole('banner')
				.getByRole('button', { name: locale === 'de' ? 'Neue Liste' : 'New list' })
		).toBeVisible();
	});
}

test('the own avatar wears the signed-in person’s color, ringed', async ({ page }) => {
	const name = `bar${uniqueToken()}`.toLowerCase();
	await login(page);
	await createUser(page, { username: name, role: 'user' });
	await login(page, name);
	const me = (await (await page.request.get('/api/v1/auth/me')).json()) as { color: string };
	const mark = page.getByRole('button', { name: 'Account menu' }).locator('span').first();
	const look = await mark.evaluate((el, color) => {
		const resolve = (token: string) => {
			const probe = document.createElement('span');
			probe.style.color = `var(${token})`;
			document.body.append(probe);
			const value = getComputedStyle(probe).color;
			probe.remove();
			return value;
		};
		const cs = getComputedStyle(el);
		return {
			fill: cs.backgroundColor === resolve(`--color-user-${color}`),
			ring:
				cs.outlineStyle === 'solid' &&
				cs.outlineColor === resolve(`--color-user-${color}-foreground`),
			gap: cs.outlineOffset
		};
	}, me.color);
	expect(look).toEqual({ fill: true, ring: true, gap: '2px' });
});
