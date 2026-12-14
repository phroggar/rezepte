import { expect, test } from '@playwright/test';
import {
	createRecipe,
	createUser,
	DRAW,
	frames,
	loadFixture,
	openLinkTab,
	signIn,
	uniqueToken
} from './helpers';

// The public-sharing tests that never flip the instance-wide switch: they
// read a page no share backs, or answer the settings themselves, so they run
// beside the rest and on a phone too. public-shares.test.ts holds the others.

// A stub that awaits route.fetch() may still run when the test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('an unknown token', { tag: '@desktop-only' }, async ({ page }) => {
	await page.goto(`/s/${uniqueToken()}`);
	await expect(
		page.getByRole('heading', { level: 1, name: 'This link has expired' })
	).toBeVisible();
	await expect(page.getByText('Whoever shared it can send you a new one.')).toBeVisible();
	// A way to learn what sent the link, not a way into the app.
	await expect(page.getByRole('link', { name: 'What is Rezepte?' })).toHaveAttribute(
		'href',
		'https://getrezepte.app/'
	);
	// Nothing was shared, so there is nothing to credit.
	await expect(page.getByRole('contentinfo')).toHaveCount(0);
});

// getPublicRecipe bypasses api() and must never let a network failure or a
// malformed body propagate into SvelteKit's generic error page: that would
// drop this route's own header along with the friendly message. The other
// failures are covered in src/lib/api/public.test.ts.
test('a public link that fails to load', { tag: '@desktop-only' }, async ({ page }) => {
	await page.route('**/api/v1/public/shares/**', (route) => route.abort());
	await page.goto(`/s/${uniqueToken()}`);
	await expect(page.getByRole('img', { name: 'Rezepte' })).toBeVisible();
	await expect(page.getByText('Whoever shared it can send you a new one.')).toBeVisible();
});

// The tabs share one height on a phone: whatever the Link tab holds, the
// switch above and the buttons below never move on a switch, nor on a pick
// of the audience. Answered, not set: public sharing is instance-wide and
// this runs beside the rest.
test(
	'the switch and the buttons stay put across the tabs',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		// Short enough that the public rows cost the preview a fit step, and
		// narrow enough that a detail one line taller than the other shows.
		await page.setViewportSize({ width: 300, height: 640 });
		// A share sheet for files and links, so both tabs lead with Share.
		await page.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'canShare', { value: () => true });
			Object.defineProperty(Navigator.prototype, 'share', { value: () => Promise.resolve() });
		});
		let publicShares = false;
		let share: object | null = null;
		await page.route('**/api/v1/settings', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, json: { ...(await response.json()), publicShares } });
		});
		await page.route('**/api/v1/shares/by-recipe/*', (route) => route.fulfill({ json: { share } }));
		await signIn(page);
		const title = `Steady ${uniqueToken()}`;
		const recipe = await createRecipe(page, { ...loadFixture(0), title });
		const now = Date.now();
		const active = {
			id: 'steady',
			recipe: { id: recipe.id, slug: recipe.slug, title },
			path: '/s/steadytoken',
			createdAt: new Date(now).toISOString(),
			startsAt: new Date(now).toISOString(),
			expiresAt: new Date(now + 7 * 86_400_000).toISOString(),
			status: 'active'
		};

		for (const [name, on, link] of [
			['just for us', false, null],
			['with the choice', true, null],
			['with a public link', true, active]
		] as const) {
			publicShares = on;
			share = link;
			await page.goto(`/recipes/${recipe.slug}`);
			await page.getByRole('button', { name: 'Share', exact: true }).click();
			const sheet = page.getByRole('dialog', { name: 'Pass on recipe' });
			const where = async (button: string) => {
				await expect(sheet.getByRole('button', { name: button, exact: true })).toBeVisible();
				const tabs = await sheet.getByRole('radiogroup', { name: 'Pass on as' }).boundingBox();
				const primary = await sheet
					.getByRole('button', { name: button, exact: true })
					.boundingBox();
				return { tabs: Math.round(tabs!.y), buttons: Math.round(primary!.y) };
			};
			await sheet.getByRole('radio', { name: 'Image', exact: true }).click();
			// The drawn card is the last thing in: the tab has its layout.
			await expect(sheet.getByRole('img', { name: /^Recipe image:/ })).toBeVisible({
				timeout: DRAW
			});
			await frames(page);
			const image = await where('Share image');
			await sheet.getByRole('radio', { name: 'Link', exact: true }).click();
			if (link) {
				await expect(
					sheet.getByRole('radio', { name: 'For everyone with the link' })
				).toBeChecked();
			}
			await expect(sheet.locator('[data-ticket]')).toBeVisible();
			await frames(page);
			expect(await where('Share link'), name).toEqual(image);
			if (on) {
				// Each row's detail is as tall as the other's, so the sheet keeps its
				// height and both audiences show the ticket at one step.
				const ticket = sheet.locator('[data-ticket]');
				const size = async () => {
					const box = (await ticket.boundingBox())!;
					return `${Math.round(box.width)}x${Math.round(box.height)}`;
				};
				const before = await size();
				const other = link ? 'Just for us' : 'For everyone with the link';
				await sheet.getByRole('radio', { name: other }).click();
				await expect(sheet.getByRole('radio', { name: other })).toBeChecked();
				const primary = !link ? 'Create public link' : 'Share link';
				await expect(sheet.getByRole('button', { name: primary, exact: true })).toBeVisible();
				await frames(page);
				expect(await where(primary), `${name}, ${other}`).toEqual(image);
				expect(await size(), `${name}, ${other}`).toBe(before);
			}
			await page.keyboard.press('Escape');
			await expect(sheet).toBeHidden();
		}
	}
);

// The dialog keeps its size too when the audience changes: a centered box
// that grew would move both its edges.
test(
	'the dialog keeps its size when the audience changes',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.route('**/api/v1/settings', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, json: { ...(await response.json()), publicShares: true } });
		});
		await page.route('**/api/v1/shares/by-recipe/*', (route) =>
			route.fulfill({ json: { share: null } })
		);
		await signIn(page);
		// A title over three lines makes the column taller than the preview, so a
		// detail taller than the other would grow the dialog.
		const recipe = await createRecipe(page, {
			...loadFixture(0),
			title: `Sized ${uniqueToken()}, a recipe whose title runs on over three lines of the dialog`
		});
		await page.goto(`/recipes/${recipe.slug}`);

		const sheet = await openLinkTab(page);
		const size = async () => {
			const box = (await sheet.boundingBox())!;
			return [Math.round(box.y), Math.round(box.height)];
		};
		await expect(sheet.getByRole('radio', { name: 'Just for us' })).toBeChecked();
		await expect(sheet.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
		await frames(page);
		const us = await size();
		await sheet.getByRole('radio', { name: 'For everyone with the link' }).click();
		await expect(sheet.getByRole('button', { name: 'Create public link' })).toBeVisible();
		await frames(page);
		expect(await size()).toEqual(us);
	}
);

// The Image tab's facts card gives way rather than make that tab taller
// than the Link tab: a long title and a third button ("Share…", where the
// browser shares files) leave it no room.
test(
	'the dialog keeps its size between the Image and Link tabs',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'canShare', { value: () => true });
			Object.defineProperty(Navigator.prototype, 'share', { value: () => Promise.resolve() });
		});
		await page.route('**/api/v1/settings', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, json: { ...(await response.json()), publicShares: false } });
		});
		await signIn(page);
		for (const title of [
			`Short ${uniqueToken()}`,
			`Sized ${uniqueToken()}, a recipe whose title runs on over three lines of the dialog`
		]) {
			const recipe = await createRecipe(page, { ...loadFixture(0), title });
			await page.goto(`/recipes/${recipe.slug}`);
			await page.getByRole('button', { name: 'Pass on', exact: true }).click();
			const sheet = page.getByRole('dialog', { name: 'Pass on recipe' });
			await sheet.getByRole('radio', { name: 'Image', exact: true }).click();
			await expect(sheet.getByRole('button', { name: 'Share…' })).toBeVisible();
			const facts = sheet.getByRole('definition').first();
			const line = sheet.getByText(/^Servings 4 · Ingredients \d+ · Steps \d+/);
			// The short title leaves the card its room; the long one gets the line.
			if (title.startsWith('Short')) {
				await expect(facts).toBeVisible();
				await expect(line).toBeHidden();
			} else {
				await expect(facts).toBeHidden();
				await expect(line).toBeVisible();
			}
			const size = async () => {
				const box = (await sheet.boundingBox())!;
				return [Math.round(box.y), Math.round(box.height)];
			};
			await expect(sheet.getByRole('img', { name: /^Recipe image:/ })).toBeVisible({
				timeout: DRAW
			});
			await frames(page);
			const image = await size();
			await sheet.getByRole('radio', { name: 'Link', exact: true }).click();
			await expect(sheet.getByRole('button', { name: 'Copy link' })).toBeVisible();
			await frames(page);
			expect(await size()).toEqual(image);
			await page.keyboard.press('Escape');
			await expect(sheet).toBeHidden();
		}
	}
);

test(
	"only the owner switches an admin's right to share",
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		await signIn(page);
		const token = uniqueToken();
		const admin = `rankadmin${token}`;
		const otherAdmin = `rankpeer${token}`;
		const member = `rankmember${token}`;
		await createUser(page, { username: admin, role: 'admin' });
		await createUser(page, { username: otherAdmin, role: 'admin' });
		await createUser(page, { username: member, role: 'user' });

		// People are grouped by role, one list per group, so a row is found by
		// name across all of them.
		const rowOf = (p: typeof page, username: string) =>
			p.getByRole('listitem').filter({ hasText: username });
		// A card the viewer may open is one link.
		const openRow = (p: typeof page, username: string) =>
			rowOf(p, username).getByRole('link').click();

		// The owner reaches every row but their own, admins included: each of
		// those cards leads to the person's page, where the switch is.
		await page.goto('/settings/users');
		await openRow(page, otherAdmin);
		await expect(page.getByRole('switch', { name: 'May share publicly' })).toBeVisible();
		await page.goBack();
		await openRow(page, member);
		await expect(page.getByRole('switch', { name: 'May share publicly' })).toBeVisible();

		// An admin reaches plain members only - not another admin, not themselves.
		const adminContext = await browser.newContext();
		try {
			const adminPage = await adminContext.newPage();
			await signIn(adminPage, admin);
			await adminPage.goto('/settings/users');
			await expect(rowOf(adminPage, admin).getByRole('link')).toHaveAttribute('href', '/settings');
			await expect(rowOf(adminPage, otherAdmin)).toBeVisible();
			await frames(adminPage);
			await expect(rowOf(adminPage, otherAdmin).getByRole('link')).toHaveCount(0);
			await openRow(adminPage, member);
			await expect(adminPage.getByRole('switch', { name: 'May share publicly' })).toBeVisible();
		} finally {
			await adminContext.close();
		}
	}
);
