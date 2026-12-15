import { expect, test, type Locator, type Page } from '@playwright/test';
import {
	cards,
	createRecipe,
	createUser,
	frames,
	isPhone,
	loadFixture,
	login,
	loginFresh,
	openDialog,
	personalPlanId,
	type Refusal,
	signedInAs,
	switchTo,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';

// A stub that awaits `route.fetch()` must not outlive its test.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const phone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

/** The place's link on a phone: the bottom nav's one slot, opening the side last used. */
const placeLink = (page: Page) =>
	phone(page)
		? page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Shopping & plans' })
		: page
				.getByRole('banner')
				.getByRole('navigation')
				.getByRole('link', { name: /^Lists/ });

/** A side's control: the switch under the title on a phone, the top bar's own segment from `md`. */
const side = (page: Page, name: 'Lists' | 'Plans') =>
	phone(page)
		? page.getByRole('radiogroup', { name: 'Lists or plans' }).getByRole('radio', { name })
		: page
				.getByRole('banner')
				.getByRole('navigation')
				.getByRole('link', { name: new RegExp(`^${name}`) });

async function expectSide(page: Page, name: 'Lists' | 'Plans') {
	if (phone(page)) await expect(side(page, name)).toBeChecked();
	else await expect(side(page, name)).toHaveAttribute('aria-current', 'page');
}

test('place switch remembers the side', async ({ page }) => {
	await loginFresh(page);
	const title = (side: string) => (phone(page) ? 'Shopping & plans' : side);
	// A first visit opens the lists; from `md` each side has its own segment.
	await expect(placeLink(page)).toHaveAttribute('href', '/lists');
	await placeLink(page).click();
	await expect(page).toHaveURL(/\/lists$/);
	await expect(
		page.getByRole('heading', { level: 1, name: title('Shopping lists') })
	).toBeVisible();
	await expectSide(page, 'Lists');

	await side(page, 'Plans').click();
	await expect(page).toHaveURL(/\/plans$/);
	await expect(page.getByRole('heading', { level: 1, name: title('Meal plans') })).toBeVisible();
	await expectSide(page, 'Plans');
	// The week side opens on the plans overview.
	await expect(page.getByRole('heading', { level: 2, name: 'Your plans' })).toBeVisible();
	if (!phone(page)) {
		// The overview's own action replaces New list, and the page's switch
		// steps aside for the bar's segments.
		const bar = page.getByRole('banner');
		await expect(bar.getByRole('button', { name: 'New plan' })).toBeVisible();
		await expect(bar.getByRole('button', { name: 'New list' })).toHaveCount(0);
		await expect(page.getByRole('radiogroup', { name: 'Lists or plans' })).toBeHidden();
		return;
	}

	// The phone's one slot reopens the place on the week, also after a reload.
	await page.goto('/');
	await expect(placeLink(page)).toHaveAttribute('href', '/plans');
	await placeLink(page).click();
	await expect(page).toHaveURL(/\/plans$/);
	await expectSide(page, 'Plans');

	await side(page, 'Lists').click();
	await expect(page).toHaveURL(/\/lists$/);
	await expect(placeLink(page)).toHaveAttribute('href', '/lists');
});

// Reduced motion draws no page transition at all, so only with motion on
// could a fade between the sides show.
test.describe('with motion', () => {
	test.use({ reducedMotion: 'no-preference' });

	test('the switch swaps the sides in place, without a reload or a fade', async ({ page }) => {
		await loginFresh(page);
		const list = `Switch ${uniqueToken()}`;
		expect((await page.request.post('/api/v1/shopping-lists', { data: { name: list } })).ok()).toBe(
			true
		);
		await page.goto('/lists');
		await expect(page.getByRole('link', { name: list })).toBeVisible();
		const documents: string[] = [];
		page.on('request', (r) => {
			if (r.resourceType() === 'document') documents.push(r.url());
		});
		// Recorded on every change, not read once at the end: an expect that
		// retries passes over a skeleton or a bare page that came and went.
		// A reload would drop the marker; a page transition sets its attribute.
		await page.evaluate((list) => {
			const seen = { faded: false, skeleton: false, bare: false };
			Object.assign(window, { seen });
			const look = () => {
				const main = document.querySelector('main');
				if (document.documentElement.hasAttribute('data-page-transition')) seen.faded = true;
				if (main?.querySelector('.bg-skeleton')) seen.skeleton = true;
				// Some side is always whole on screen: its list card or its plans.
				const text = main?.textContent ?? '';
				if (!text.includes(list) && !text.includes('Your plans')) seen.bare = true;
			};
			new MutationObserver(look).observe(document.documentElement, {
				attributes: true,
				childList: true,
				subtree: true
			});
		}, list);
		for (const [to, url] of [
			['Plans', /\/plans$/],
			['Lists', /\/lists$/],
			['Plans', /\/plans$/],
			['Lists', /\/lists$/]
		] as const) {
			await side(page, to).click();
			await expect(page).toHaveURL(url);
			await expectSide(page, to);
		}
		await expect(page.getByRole('link', { name: list })).toBeVisible();
		await frames(page);
		expect(documents).toEqual([]);
		// eslint-disable-next-line no-restricted-syntax -- the observer kept every change; read once at rest
		expect(await page.evaluate(() => (window as unknown as { seen: object }).seen)).toEqual({
			faded: false,
			skeleton: false,
			bare: false
		});
	});
});

test(
	'a phone pages by weeks, says where it is, and Today leads back',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
		await loginFresh(page);
		await plan(page, { day: '2026-11-21', title: 'Pizza bestellen' });
		await page.goto('/lists');
		const id = await openOwn(page);
		const label = page.getByRole('heading', { level: 2 }).first();
		await expect(label).toContainText(/November 16–22|Nov 16–22/);
		const friday = day(page, 'Friday, November 20');
		await expect(friday).toHaveAttribute('aria-current', 'date');
		await expect(friday.getByText('Today')).toBeVisible();
		const where = page.locator('[data-week-from-now]');
		await expect(where).toHaveText('This week');
		// In this week Today rests, a Tab stop that does nothing.
		const today = page.getByRole('button', { name: 'Today', exact: true });
		await expect(today).toHaveAttribute('aria-disabled', 'true');
		// (Playwright will not click an aria-disabled button; the keyboard can press it.)
		await today.focus();
		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}$`));
		await expect(today).toBeFocused();
		await page.getByRole('button', { name: 'Next week' }).click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-23$`));
		await expect(label).toContainText(/November 23–29|Nov 23–29/);
		await expect(where).toHaveText('Next week');
		await expect(page.locator('[aria-current="date"]')).toHaveCount(0);
		await page.getByRole('button', { name: 'Today, go to the current week' }).click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}$`));
		await expect(where).toHaveText('This week');
		await expect(today).toHaveAttribute('aria-disabled', 'true');
		await expect(friday).toHaveAttribute('aria-current', 'date');
		await expect(day(page, 'Saturday, November 21').getByText('Pizza bestellen')).toBeVisible();
		await page.getByRole('button', { name: 'Previous week' }).click();
		await expect(where).toHaveText('Last week');
		await page.getByRole('button', { name: 'Previous week' }).click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-02$`));
		await expect(where).toHaveText('2 weeks ago');
		await expect(
			page.getByRole('button', { name: 'Today, go to the current week' })
		).not.toHaveAttribute('aria-disabled');
		await page.getByRole('button', { name: 'Next week' }).click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-09$`));
		// An empty week shows its days all the same, each with its "+".
		await expect(
			page.getByRole('button', { name: 'Plan for Wednesday, November 11' })
		).toBeVisible();
		// The plan has a meal in another week: no hint how to begin.
		await expect(hint(page)).toHaveCount(0);
		// Paging replaced the plan's entry: one Back leaves the plan.
		await page.goBack();
		await expect(page).toHaveURL(/\/lists$/);
	}
);

/** From md: the strip of days, and the day at its left edge. */
const strip = (page: Page) => page.getByRole('region', { name: 'Days', exact: true });
const firstInView = (page: Page) =>
	strip(page).evaluate((el) => {
		const left = el.getBoundingClientRect().left;
		return [...el.querySelectorAll<HTMLElement>('[data-day]')]
			.find((d) => d.getBoundingClientRect().left >= left - 2)
			?.getAttribute('data-day');
	});
const weekBar = (page: Page) => page.getByRole('heading', { level: 2 }).first();
const lens = (page: Page) => page.getByRole('slider', { name: 'Days in view' });

/**
 * Requests for other days of a plan than the ones from `from`, counted from
 * now on: a live refetch of the loaded days does not count.
 */
function planLoads(page: Page, id: string, from: string) {
	let n = 0;
	page.on('request', (r) => {
		const url = new URL(r.url());
		if (
			r.method() === 'GET' &&
			url.pathname === `/api/v1/meal-plans/${id}` &&
			url.searchParams.get('from') !== from
		)
			n++;
	});
	return () => n;
}

/** The copy svelte-dnd-action lifts and moves (its `DRAGGED_ELEMENT_ID`). */
const dragged = (page: Page) => page.locator('#dnd-action-dragged-el');
/** The dashed slot a dragged card would land in, inside `zone`. */
const slot = (zone: Locator) => zone.locator('[data-drop-slot]');
/** `day` plus `n` days, `YYYY-MM-DD`. */
const plus = (day: string, n: number) =>
	new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

/** Presses the mouse on `card` and nudges it until its zone lifts it; gives the pointer's height. */
async function lift(page: Page, card: Locator): Promise<number> {
	const box = (await card.boundingBox())!;
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + 12, { steps: 4 });
	await expect(dragged(page)).toBeAttached();
	return y;
}

/** The day `entry` of plan `planId` is on, read in `from`–`to`. */
async function dayOf(page: Page, planId: string, entry: string, from: string, to: string) {
	const got = await page.request.get(`/api/v1/meal-plans/${planId}?from=${from}&to=${to}`);
	return ((await got.json()) as Plan).entries.find((e) => e.id === entry)?.day;
}

test(
	'from md the strip opens around today, steps by days, and the address keeps it',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
		await loginFresh(page);
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${uniqueToken()}` });
		await plan(page, { day: '2026-11-27', recipeId: pie.id });
		await page.goto('/lists');
		const id = await openOwn(page);
		const where = page.locator('[data-week-from-now]');
		const today = page.getByRole('button', { name: 'Today', exact: true });
		// Today in the middle: three days back, three ahead.
		await expect(where).toHaveText('Around today');
		await expect(weekBar(page)).toContainText('November 17–23');
		await expect.poll(() => firstInView(page)).toBe('2026-11-17');
		await expect(today).toHaveAttribute('aria-disabled', 'true');

		const next = page.getByRole('button', { name: 'One day ahead' });
		const back = page.getByRole('button', { name: 'One day back' });
		for (let i = 0; i < 3; i++) await next.click();
		await expect(where).toHaveText('From today');
		await expect(weekBar(page)).toContainText('November 20–26');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-20$`));
		// Shift: a week; a day beyond tomorrow is named by its date.
		await next.click({ modifiers: ['Shift'] });
		await expect(where).toHaveText('From Fri Nov 27');
		await expect(weekBar(page)).toContainText('November 27 – December 3');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-27$`));

		// Back from a meal and a reload open where the strip rested.
		await page.getByRole('link', { name: pie.title }).click();
		await expect(page.getByRole('heading', { level: 1, name: pie.title })).toBeVisible();
		await page.goBack();
		await expect(weekBar(page)).toContainText('November 27 – December 3');
		await expect.poll(() => firstInView(page)).toBe('2026-11-27');
		await page.reload();
		await expect(weekBar(page)).toContainText('November 27 – December 3');
		await expect.poll(() => firstInView(page)).toBe('2026-11-27');

		// The arrow keys step the strip a day at a time.
		await strip(page).focus();
		await page.keyboard.press('ArrowLeft');
		await expect(weekBar(page)).toContainText('November 26 – December 2');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-26$`));

		// Today goes back around today, and the address drops the day.
		await page.getByRole('button', { name: 'Today, show around today' }).click();
		await expect(where).toHaveText('Around today');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}$`));
		await expect(today).toHaveAttribute('aria-disabled', 'true');
		await expect.poll(() => firstInView(page)).toBe('2026-11-17');
		// There and back again: the address follows the strip home too.
		await next.click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-18$`));
		await back.click();
		await expect(where).toHaveText('Around today');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}$`));

		// Opened on a Monday, seven days are that week; back to the day it
		// opened on, the address says so again.
		await page.goto(`/plans/${id}?from=2026-11-23`);
		await expect(where).toHaveText('Next week');
		await next.click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-24$`));
		await back.click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-23$`));
		await page.reload();
		await expect(where).toHaveText('Next week');
		await expect.poll(() => firstInView(page)).toBe('2026-11-23');
	}
);

test(
	'from md the timeline shows the days in view as a lens, by pointer and by keyboard',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
		await loginFresh(page);
		await plan(page, { day: '2026-11-24', title: 'Pizza bestellen' });
		await plan(page, { day: '2026-12-18', title: 'Raclette' });
		const id = await openOwn(page);
		const where = page.locator('[data-week-from-now]');
		const timeline = page.locator('[data-timeline]');
		await expect(lens(page)).toHaveAttribute('aria-valuetext', 'November 17–23');
		await expect(timeline.locator('[data-today]')).toHaveCount(1);
		await expect(timeline.locator('[data-planned]')).toHaveCount(1);

		// Up a week, down a day: a slider's keys.
		await lens(page).focus();
		await page.keyboard.press('PageUp');
		await expect(lens(page)).toHaveAttribute('aria-valuetext', 'November 24–30');
		await expect(where).toHaveText('From Tue Nov 24');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-24$`));
		await page.keyboard.press('ArrowDown');
		await expect(lens(page)).toHaveAttribute('aria-valuetext', 'November 23–29');
		await expect(where).toHaveText('Next week');
		await expect(lens(page)).toBeFocused();

		// Dragged, the lens takes the strip along and comes to rest on a day.
		const line = (await timeline.boundingBox())!;
		const per = line.width / (await timeline.locator('li').count());
		const box = (await lens(page).boundingBox())!;
		const y = box.y + box.height / 2;
		await page.mouse.move(box.x + box.width / 2, y);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2 - 3 * per, y, { steps: 10 });
		await page.mouse.up();
		await expect(lens(page)).toHaveAttribute('aria-valuetext', 'November 20–26');
		await expect.poll(() => firstInView(page)).toBe('2026-11-20');

		// A week's date brings that week. Near the end of the loaded weeks the
		// next ones load once the strip rests: the ruler and the lens stay where
		// they are, and only the new days' dots come in (18 Dec's). The load is
		// held until the test has read where both rest; the address follows it.
		await expect(timeline.locator('[data-planned]')).toHaveCount(1);
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(
			(url) =>
				url.pathname === `/api/v1/meal-plans/${id}` &&
				url.searchParams.get('from') !== '2026-11-02',
			async (route) => {
				await held;
				await route.continue();
			}
		);
		const loading = page.waitForResponse(
			(r) => r.url().includes(`/api/v1/meal-plans/${id}?`) && !r.url().includes('from=2026-11-02')
		);
		await timeline.locator('[data-week="2026-12-07"]').click();
		await expect(lens(page)).toHaveAttribute('aria-valuetext', 'December 7–13');
		await expect(where).toHaveText('In 3 weeks');
		await expect.poll(() => firstInView(page)).toBe('2026-12-07');
		const monday = timeline.locator('[data-week="2026-12-07"]');
		const rest = async () => [
			Math.round((await lens(page).boundingBox())!.x),
			Math.round((await monday.boundingBox())!.x)
		];
		// The lens sits on the week it shows (its left edge at that Monday's rule).
		await expect
			.poll(async () => {
				const [l, m] = await rest();
				return Math.abs(l - m);
			})
			.toBeLessThan(8);
		const before = await rest();
		release();
		await loading;
		await expect(timeline.locator('[data-planned]')).toHaveCount(2);
		// Loaded, the strip, the lens and the address are still on that week.
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-12-07$`));
		await expect(lens(page)).toHaveAttribute('aria-valuetext', 'December 7–13');
		await expect.poll(() => firstInView(page)).toBe('2026-12-07');
		await frames(page);
		// Read once after the dots, the address and frames: a ruler the load moved is the bug.
		expect(await rest()).toEqual(before);
	}
);

test(
	'from md a week step is a week, near the end of the loaded days too',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
		await loginFresh(page);
		await plan(page, { day: '2026-12-08', title: 'Pizza bestellen' });
		const id = await openOwn(page);
		const next = page.getByRole('button', { name: 'One day ahead' });
		for (const from of ['2026-11-24', '2026-12-01', '2026-12-08']) {
			await next.click({ modifiers: ['Shift'] });
			await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=${from}$`));
		}
		await expect(page.locator('[data-week-from-now]')).toHaveText('From Tue Dec 8');
		await expect.poll(() => firstInView(page)).toBe('2026-12-08');
		// Quick steps add up past the loaded days as well.
		for (let i = 0; i < 3; i++) await next.click({ modifiers: ['Shift'] });
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-12-29$`));
		await expect.poll(() => firstInView(page)).toBe('2026-12-29');
	}
);

test(
	'from md the badge and the dialog take the days in view from today on',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
		const fish = await createRecipe(page, { ...loadFixture(1), title: `Fish ${t}` });
		await plan(page, { day: '2026-11-19', recipeId: pie.id });
		await plan(page, { day: '2026-11-20', recipeId: mash.id });
		await plan(page, { day: '2026-11-30', recipeId: fish.id });
		await openOwn(page);
		// Yesterday is done, and Monday week is out of view.
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
		const next = page.getByRole('button', { name: 'One day ahead' });
		const back = page.getByRole('button', { name: 'One day back' });
		await next.click({ modifiers: ['Shift'] });
		await expect(weekBar(page)).toContainText('November 24–30');
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
		await back.click();
		await expect(weekBar(page)).toContainText('November 23–29');
		// Days without a recipe have nothing for a list: no button.
		await expect(toListButton(page)).toHaveCount(0);
		await next.click();
		await expect(weekBar(page)).toContainText('November 24–30');
		// The badge and the dialog follow the days once they rest (the address says so).
		await expect(page).toHaveURL(/from=2026-11-24$/);
		const dialog = await openDialog(page, toListButton(page), 'Put on the list');
		await expect(dialog.getByRole('button', { name: /^Days/ })).toContainText(
			'Tue Nov 24 – Mon Nov 30'
		);
		await expect(dialog.getByText(`Fish ${t}`)).toBeVisible();
		await expect(dialog.getByText(`Mash ${t}`)).toHaveCount(0);
		await expect(dialog.getByText(`Pie ${t}`)).toHaveCount(0);
	}
);

test(
	'at 1024 five days sit around today, and the badge and words follow them',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.setViewportSize({ width: 1024, height: 800 });
		await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
		const fish = await createRecipe(page, { ...loadFixture(1), title: `Fish ${t}` });
		await plan(page, { day: '2026-11-10', recipeId: mash.id });
		await plan(page, { day: '2026-11-20', recipeId: mash.id });
		await plan(page, { day: '2026-11-30', recipeId: fish.id });
		const id = await openOwn(page);
		const where = page.locator('[data-week-from-now]');
		await expect(where).toHaveText('Around today');
		await expect(weekBar(page)).toContainText('Nov 18–22');
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
		let dialog = await openDialog(page, toListButton(page), 'Put on the list');
		await expect(dialog.getByRole('button', { name: /^Days/ })).toContainText(
			'Fri Nov 20 – Sun Nov 22'
		);
		await page.keyboard.press('Escape');
		// Five days from a Monday are no week: named by their first day.
		await page.goto(`/plans/${id}?from=2026-11-23`);
		await expect(where).toHaveText('From Mon Nov 23');
		await expect(toListButton(page)).toHaveCount(0);
		await page.getByRole('button', { name: 'One day ahead' }).click();
		await expect(weekBar(page)).toContainText('Nov 24–28');
		await expect(toListButton(page)).toHaveCount(0);
		await page.getByRole('button', { name: 'One day ahead' }).click({ modifiers: ['Shift'] });
		await expect(weekBar(page)).toContainText('Dec 1–5');
		await page.getByRole('button', { name: 'One day back' }).click();
		await expect(weekBar(page)).toContainText('Nov 30 – Dec 4');
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
		// Days gone by: the dialog says so about days, not a week.
		await page.goto(`/plans/${id}?from=2026-11-09`);
		dialog = await openDialog(page, toListButton(page), 'Put on the list');
		await expect(
			dialog.getByText('These days are over. Pick days or take “Someday” along.')
		).toBeVisible();
	}
);

test(
	'a card held at the strip’s edge steps it calmly and lands beyond',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// The page's clock beats the steps (how fast: `edge-step.test.ts`).
		await page.clock.install({ time: new Date('2026-11-20T10:00:00') });
		await loginFresh(page);
		const made = await plan(page, { day: '2026-11-20', title: 'Pizza bestellen' });
		const id = made.entries.find((e) => e.title === 'Pizza bestellen')!.id;
		await openOwn(page);
		await expect.poll(() => firstInView(page)).toBe('2026-11-17');
		const card = day(page, 'Friday, November 20').getByText('Pizza bestellen');
		const edge = (await strip(page).boundingBox())!;
		await page.clock.pauseAt(new Date('2026-11-20T11:00:00'));
		const y = await lift(page, card);
		await page.mouse.move(edge.x + edge.width - 16, y, { steps: 12 });
		// A day at a time, not a rush: two days in a second and a half.
		await page.clock.runFor(1500);
		await expect.poll(() => firstInView(page)).toBe('2026-11-19');
		// Back inside, over the last day in view, and let go there.
		await page.mouse.move(edge.x + edge.width - 80, y, { steps: 4 });
		await page.clock.runFor(500);
		await expect(slot(strip(page).locator('[data-day="2026-11-25"]'))).toBeVisible();
		await page.mouse.up();
		await page.clock.resume();
		await expect
			.poll(() => dayOf(page, made.id, id, '2026-11-16', '2026-12-06'))
			.toBe('2026-11-25');
	}
);

test(
	'a card dragged past the loaded weeks loads more only once it is dropped',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.install({ time: new Date('2026-11-20T10:00:00') });
		await loginFresh(page);
		const made = await plan(page, { day: '2026-12-21', title: 'Pizza bestellen' });
		const entry = made.entries.find((e) => e.title === 'Pizza bestellen')!.id;
		// Loaded: Nov 30 to Jan 10, around the week of Dec 14.
		await page.goto(`/plans/${made.id}?from=2026-12-18`);
		await expect.poll(() => firstInView(page)).toBe('2026-12-18');
		const loads = planLoads(page, made.id, '2026-11-30');
		const card = day(page, 'Monday, December 21').getByText('Pizza bestellen');
		const edge = (await strip(page).boundingBox())!;
		await page.clock.pauseAt(new Date('2026-11-20T11:00:00'));
		const y = await lift(page, card);
		await page.mouse.move(edge.x + edge.width - 16, y, { steps: 12 });
		// Into the last days loaded, past where the strip at rest would load more.
		await page.clock.runFor(8000);
		await expect.poll(async () => ((await firstInView(page)) ?? '') >= '2027-01-01').toBe(true);
		// Every timer of those eight seconds has run: no load asked.
		expect(loads()).toBe(0);
		await page.mouse.move(edge.x + edge.width - 80, y, { steps: 4 });
		await page.clock.runFor(500);
		const last = plus((await firstInView(page))!, 6);
		await expect(slot(strip(page).locator(`[data-day="${last}"]`))).toBeVisible();
		await page.mouse.up();
		await page.clock.resume();
		// The drop saves, then the next weeks load around the days at rest.
		await expect.poll(loads).toBeGreaterThan(0);
		await expect.poll(() => dayOf(page, made.id, entry, '2026-12-14', '2027-01-17')).toBe(last);
	}
);

test(
	'a drag let go outside the days leaves the card and the strip on a day',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.install({ time: new Date('2026-11-20T10:00:00') });
		await loginFresh(page);
		const made = await plan(page, { day: '2026-11-20', title: 'Pizza bestellen' });
		const id = made.entries.find((e) => e.title === 'Pizza bestellen')!.id;
		await openOwn(page);
		await expect.poll(() => firstInView(page)).toBe('2026-11-17');
		const card = day(page, 'Friday, November 20').getByText('Pizza bestellen');
		const edge = (await strip(page).boundingBox())!;
		await page.clock.pauseAt(new Date('2026-11-20T11:00:00'));
		const y = await lift(page, card);
		await page.mouse.move(edge.x + edge.width - 16, y, { steps: 12 });
		await page.clock.runFor(1000);
		await expect.poll(() => firstInView(page)).not.toBe('2026-11-17');
		// Let go over the page's head, no day under it.
		await page.mouse.move(edge.x + edge.width / 2, 60, { steps: 8 });
		await page.clock.runFor(500);
		await page.mouse.up();
		await page.clock.resume();
		await expect(strip(page)).toHaveClass(/snap-mandatory/);
		await expect
			.poll(() =>
				strip(page).evaluate((el) => {
					const [a, b] = el.children;
					const step = b.getBoundingClientRect().left - a.getBoundingClientRect().left;
					const off = el.scrollLeft / step;
					return Math.abs(off - Math.round(off)) < 0.02;
				})
			)
			.toBe(true);
		const saved = (await (
			await page.request.get(`/api/v1/meal-plans/${made.id}?from=2026-11-16&to=2026-11-29`)
		).json()) as Plan;
		expect(saved.entries.find((e) => e.id === id)?.day).toBe('2026-11-20');
		await expect(day(page, 'Friday, November 20').getByText('Pizza bestellen')).toBeVisible();
	}
);

// The pick lands on another page; the keyboard stays in the switch.
test(
	'an arrow key in the switch keeps the focus on the side it picked',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// The switch is the phone's: from `md` the top bar has the sides.
		await page.setViewportSize({ width: 600, height: 900 });
		await loginFresh(page);
		await page.goto('/lists');
		await side(page, 'Lists').focus();
		await page.keyboard.press('ArrowRight');
		await expect(page).toHaveURL(/\/plans$/);
		await expectSide(page, 'Plans');
		await expect(side(page, 'Plans')).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(page).toHaveURL(/\/lists$/);
		await expect(side(page, 'Lists')).toBeFocused();
	}
);

test('the overview opens a plan, and the way back leads to it', async ({ page }) => {
	// The page's week is the one it is pinned to, and every day below is from it.
	await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
	await loginFresh(page);
	const idle = `Idle ${uniqueToken()}`;
	const busy = `Busy ${uniqueToken()}`;
	const idleId = await namedPlan(page, idle);
	const busyId = await namedPlan(page, busy);
	const added = await page.request.post(`/api/v1/meal-plans/${busyId}/entries`, {
		data: { day: '2026-11-18', title: 'Pizza bestellen' }
	});
	expect(added.ok()).toBe(true);
	// Two weeks on.
	const planned = await page.request.post(`/api/v1/meal-plans/${idleId}/entries`, {
		data: { day: '2026-12-02', title: 'Raclette' }
	});
	expect(planned.ok()).toBe(true);
	await page.goto('/plans');

	// Every plan a card: my plan first, then the plan with meals this week,
	// then the one empty this week, which names what comes later.
	await expect(page.getByRole('article').getByRole('heading', { level: 3 })).toHaveText([
		'My plan',
		busy,
		idle
	]);
	const card = page.getByRole('article', { name: busy });
	await expect(card.getByText('1 meal', { exact: true })).toBeVisible();
	await expect(card.getByRole('list', { name: 'This week' }).getByRole('listitem')).toHaveCount(7);
	const quiet = page.getByRole('article', { name: idle });
	await expect(quiet.getByText('Empty this week · 1 planned later')).toBeVisible();
	await quiet.getByRole('link', { name: /^Next: Raclette, / }).click();
	// The plan opens on that week (it drops `day` and `entry` once shown).
	await expect(page).toHaveURL(new RegExp(`/plans/${idleId}\\?from=\\d{4}-\\d{2}-\\d{2}`));
	await expect(page.getByRole('main').getByText('Raclette')).toBeVisible();
	await page.goto('/plans');

	await card.getByRole('link', { name: busy }).click();
	await expect(page).toHaveURL(new RegExp(`/plans/${busyId}$`));
	await expect(page.getByRole('heading', { level: 1, name: busy })).toBeVisible();
	if (phone(page)) {
		await page.getByRole('main').getByRole('link', { name: 'Back' }).click();
	} else {
		await page.getByRole('banner').getByRole('link', { name: 'Meal plans' }).click();
	}
	await expect(page).toHaveURL(/\/plans$/);

	// "Today …" on the card opens the plan at today.
	await page
		.getByRole('article', { name: busy })
		.getByRole('link', { name: /^Today/ })
		.click();
	await expect(page).toHaveURL(new RegExp(`/plans/${busyId}#today$`));
	await expect(page.locator('#today')).toBeInViewport();

	// An empty today offers to plan it: the plan opens with the add sheet on today.
	await page.goto('/plans');
	await page
		.getByRole('article', { name: 'My plan' })
		.getByRole('link', { name: 'Plan today' })
		.click();
	await expect(page.getByRole('dialog', { name: 'Plan a meal' })).toBeVisible();
	await expect(page).toHaveURL(/\/plans\/[^?]+#today$/);
});

test(
	'unknown and invited-only plan links land on the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { token, owner, guest, guestId } = await twoPeople(page);
		const name = `Invited ${token}`;
		const invited = await namedPlan(page, name, guestId);

		// A plan the reader cannot see (here deleted): the overview, saying so, never a 404.
		const gone = await namedPlan(page, `Gone ${token}`);
		expect((await page.request.delete(`/api/v1/meal-plans/${gone}`)).ok()).toBe(true);
		await page.goto(`/plans/${gone}`);
		await expect(page).toHaveURL(/\/plans$/);
		await expect(page.getByText('You no longer have access to this plan.')).toBeVisible();
		await expect(page.getByRole('heading', { level: 2, name: 'Your plans' })).toBeVisible();

		// A card gone stale under the open overview: one toast, and the card goes.
		const stale = `Stale ${token}`;
		const staleId = await namedPlan(page, stale);
		await page.request.post(`/api/v1/meal-plans/${staleId}/entries`, { data: { title: 'Suppe' } });
		await page.goto('/lists');
		await page.goto('/plans');
		// The card first: `goto` returns before the SPA has read the week, and
		// a read after the stubs below would never show it.
		await expect(page.getByRole('article', { name: stale })).toBeVisible();
		const toast = page.getByText('You no longer have access to this plan.');
		await expect(toast).toHaveCount(0);
		// Gone for the reader from now on, as the server would say it: a real
		// deletion would reach the open overview by its live stream and could
		// take the card away before the click (and a hover preloads the plan).
		await page.route(`**/api/v1/meal-plans/${staleId}?*`, (route) =>
			route.fulfill({
				status: 404,
				json: {
					title: 'Not Found',
					status: 404,
					errors: [{ location: '', code: 'not_found' }] satisfies Refusal[]
				}
			})
		);
		await page.route('**/api/v1/meal-plans/week?*', async (route) => {
			const response = await route.fetch();
			const body = (await response.json()) as { plans: { id: string }[] };
			body.plans = body.plans.filter((p) => p.id !== staleId);
			await route.fulfill({ response, json: body });
		});
		await page.getByRole('article', { name: stale }).getByRole('link', { name: stale }).click();
		await expect(page).toHaveURL(/\/plans$/);
		await expect(toast).toHaveCount(1);
		await expect(page.getByRole('article', { name: stale })).toHaveCount(0);
		// The tap left no second overview entry: one Back leaves the overview.
		await page.goBack();
		await expect(page).toHaveURL(/\/lists$/);

		// Only invited: the overview under the invitation's card.
		await switchTo(page, guest);
		await page.goto(`/plans/${invited}`);
		await expect(page).toHaveURL(/\/plans$/);
		await expect(page.getByText(`${owner} invites you to the plan “${name}”`)).toBeVisible();
		await expect(page.getByText('You no longer have access to this plan.')).toHaveCount(0);
	}
);

// The week view. Entries are arranged through the API; what is tested is the page.

type Plan = { id: string; entries: { id: string; title: string; day: string | null }[] };

/** The week's "Plan a meal": the top bar's from md, the bottom bar's "+" (named alike) on a phone. */
const emptyWeekAdd = (page: Page) =>
	page.getByRole('button', { name: 'Plan a meal', exact: true }).filter({ visible: true });

/** The empty plan's hint over the days. */
const hint = (page: Page) => page.getByRole('complementary', { name: 'Nothing planned yet' });

/** Opens the signed-in person's own plan (from `from`: a phone's week, a desktop's strip), and gives its id. */
async function openOwn(page: Page, from?: string): Promise<string> {
	const id = await personalPlanId(page);
	await page.goto(`/plans/${id}${from ? `?from=${from}` : ''}`);
	return id;
}

async function plan(
	page: Page,
	entry: { day?: string; recipeId?: string; title?: string; servings?: number }
): Promise<Plan> {
	const id = await personalPlanId(page);
	const made = await page.request.post(`/api/v1/meal-plans/${id}/entries`, { data: entry });
	expect(made.ok(), await made.text()).toBe(true);
	if (!entry.day) return (await made.json()) as Plan;
	// The answer holds the server's own week, and the server keeps the real
	// date while a test fixes only the browser's clock: read the entry's day
	// back by its range, or a test pinned to a past week loses it.
	const read = await page.request.get(`/api/v1/meal-plans/${id}?from=${entry.day}&to=${entry.day}`);
	expect(read.ok(), await read.text()).toBe(true);
	return (await read.json()) as Plan;
}

const day = (page: Page, name: string) => page.getByRole('region', { name });
const tray = (page: Page) => page.getByRole('region', { name: 'Someday' });

/**
 * A finger's drag: held until the zone lifts the card, moved over `to` until
 * `zone` shows the slot it would land in, then let go (after `beforeLift`).
 */
async function touchDrag(
	page: Page,
	from: Locator,
	to: Locator,
	zone: Locator,
	beforeLift?: () => Promise<void>
) {
	const a = (await from.boundingBox())!;
	const b = (await to.boundingBox())!;
	const cdp = await page.context().newCDPSession(page);
	const point = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y) });
	const start = point(a.x + a.width / 2, a.y + a.height / 2);
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
	await expect(dragged(page)).toBeAttached();
	const end = point(b.x + b.width / 2, b.y + Math.min(b.height / 2, 40));
	for (let i = 1; i <= 12; i++) {
		const at = point(
			start.x + ((end.x - start.x) * i) / 12,
			start.y + ((end.y - start.y) * i) / 12
		);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at] });
	}
	// The slot shows dashed, not as a blank block.
	await expect(slot(zone)).toBeVisible();
	await beforeLift?.();
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await cdp.detach();
}

/** Whether a click on the page still reaches the document: a drop's click guard swallows it on the window. */
const clicksHeard = (page: Page) =>
	page.evaluate(() => {
		let heard = false;
		const hear = () => (heard = true);
		document.addEventListener('click', hear, { capture: true });
		document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		document.removeEventListener('click', hear, { capture: true });
		return heard;
	});

test('plans a recipe and a note on a day', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	const title = `Curry ${uniqueToken()}`;
	await createRecipe(page, { ...loadFixture(1), title });
	await openOwn(page);

	// The empty week's button (the bar's "+" on a phone) opens the sheet; the day is picked in it.
	const sheet = await openDialog(page, emptyWeekAdd(page), 'Plan a meal');
	// A phone's sheet opens on the recipes, with no keyboard over them; a desktop's on the field.
	const field = sheet.getByRole('combobox', { name: 'Recipe or note' });
	if (phone(page)) {
		await expect(field).not.toBeFocused();
		await expect(sheet).toBeFocused();
	}
	// The day first: on a phone the chips fold away while the field has focus.
	await sheet.getByRole('radio', { name: 'Wednesday, November 18' }).click();
	await field.click();
	await expect(field).toBeFocused();
	await field.fill(title.slice(0, 12));
	await sheet.getByRole('option', { name: title }).click();
	await expect(sheet).toBeHidden();
	const wednesday = day(page, 'Wednesday, November 18');
	await expect(wednesday.getByRole('link', { name: title })).toBeVisible();

	// The day's own "+" knows its day; a typed text that is no recipe is a note.
	const again = await openDialog(
		page,
		wednesday.getByRole('button', { name: 'Plan for Wednesday, November 18' }),
		'Plan a meal'
	);
	await expect(again.getByRole('radio', { name: 'Wednesday, November 18' })).toBeChecked();
	await again.getByRole('combobox', { name: 'Recipe or note' }).fill('Pizza bestellen');
	await again.getByRole('option', { name: 'Add “Pizza bestellen” as a note' }).click();
	await expect(wednesday.getByText('Pizza bestellen')).toBeVisible();
	await expect(day(page, 'Thursday, November 19').getByText('Pizza bestellen')).toHaveCount(0);

	// Someday's own "+" plans straight onto it.
	const tray = page.getByRole('region', { name: 'Someday' });
	const someday = await openDialog(
		page,
		tray.getByRole('button', { name: 'Plan for someday' }),
		'Plan a meal'
	);
	await expect(someday.getByRole('radio', { name: 'Someday' })).toBeChecked();
	await someday.getByRole('combobox', { name: 'Recipe or note' }).fill('Kuchen backen');
	await someday.getByRole('option', { name: 'Add “Kuchen backen” as a note' }).click();
	await expect(tray.getByText('Kuchen backen')).toBeVisible();
});

test('moves an entry to another day by menu', async ({ page, isMobile }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	const title = `Klopse ${uniqueToken()}`;
	const recipe = await createRecipe(page, { ...loadFixture(1), title });
	await plan(page, { day: '2026-11-17', recipeId: recipe.id, servings: 7 });
	await openOwn(page);

	await day(page, 'Tuesday, November 17')
		.getByRole('button', { name: `Actions for ${title}` })
		.click();
	await page.getByRole('menuitem', { name: 'Move to a day…' }).click();
	const sheet = page.getByRole('dialog', { name: 'Move to a day' });
	await sheet.getByRole('button', { name: 'Thursday, November 19' }).click();
	await expect(sheet).toBeHidden();
	const thursday = day(page, 'Thursday, November 19');
	await expect(thursday.getByRole('link', { name: title })).toBeVisible();
	await expect(day(page, 'Tuesday, November 17').getByText(title)).toHaveCount(0);

	// A tap opens the recipe at the planned servings.
	const link = thursday.getByRole('link', { name: title });
	// A touch screen's card has no href (`CardLink`); the stepper below checks it there.
	if (!isMobile) await expect(link).toHaveAttribute('href', `/recipes/${recipe.slug}?servings=7`);
	await link.click();
	const stepper = page.getByRole('group', { name: 'Servings' }).first();
	await expect(stepper.getByText('7 servings', { exact: true })).toBeVisible();
	// Applied once, the ask leaves the address: the reader's own change
	// outlasts the recipe loading again.
	await expect(page).toHaveURL(new RegExp(`/recipes/${recipe.slug}$`));
	await stepper.getByRole('button', { name: 'Fewer servings' }).click();
	await expect(stepper.getByText('6 servings', { exact: true })).toBeVisible();
	await page.reload();
	await expect(
		page.getByRole('group', { name: 'Servings' }).first().getByText('6 servings', { exact: true })
	).toBeVisible();
});

test(
	"an entry's servings change, and a refused change takes the count back",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const title = `Klopse ${uniqueToken()}`;
		const recipe = await createRecipe(page, { ...loadFixture(1), title });
		await plan(page, { day: '2026-11-17', recipeId: recipe.id, servings: 4 });
		await openOwn(page);
		const card = page.locator('[data-entry-id]', { hasText: title });
		const dialog = page.getByRole('dialog', { name: 'Servings' });
		const change = async () => {
			await card.getByRole('button', { name: `Actions for ${title}` }).click();
			await page.getByRole('menuitem', { name: 'Servings' }).click();
			await dialog.getByRole('button', { name: 'More servings' }).click();
			await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		};

		await change();
		await expect(dialog).toBeHidden();
		await expect(card.getByText('5 servings')).toBeVisible();

		// Refused, the card takes the count back and the dialog stays at Save to retry.
		await page.route(/\/api\/v1\/meal-plans\/[^/]+\/entries\/[^/?]+/, (route) =>
			route.request().method() === 'PATCH' ? route.fulfill({ status: 500 }) : route.fallback()
		);
		const refused = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.status() === 500
		);
		await change();
		await refused;
		await expect(card.getByText('5 servings')).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
		await expect(dialog).toBeVisible();
	}
);

test(
	'a note typed fast and taken with Enter is the note, never a recipe',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		await createRecipe(page, { ...loadFixture(1), title: `Curry ${uniqueToken()}` });
		await openOwn(page);
		const sheet = await openDialog(page, emptyWeekAdd(page), 'Plan a meal');
		const field = sheet.getByRole('combobox', { name: 'Recipe or note' });
		// The recently changed recipes are listed, but Enter on the empty field plans nothing.
		await expect(sheet.getByRole('option').first()).toBeVisible();
		await field.press('Enter');
		await expect(sheet).toBeVisible();
		// Typed and taken before the search for it answers: that answer is held
		// until Enter has planned the note.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		let asked!: () => void;
		const searched = new Promise<void>((resolve) => (asked = resolve));
		await page.route(
			(url) => url.pathname === '/api/v1/recipes' && !!url.searchParams.get('q'),
			async (route) => {
				asked();
				await held;
				await route.fallback();
			}
		);
		await field.fill('Pizza bestellen');
		await searched;
		await field.press('Enter');
		await expect(sheet).toBeHidden();
		release();
		const monday = day(page, 'Monday, November 16');
		await expect(monday.getByText('Pizza bestellen')).toBeVisible();
		await expect(monday.getByRole('link')).toHaveCount(0);
	}
);

/**
 * Takes `name` from the open entry menu by keyboard. Bits focuses the first
 * item twice: a tick after opening, and again from the focus scope's
 * `requestAnimationFrame`, which would undo a pick made in between. So: wait
 * for an item to hold the focus, then for one frame - a frame callback asked
 * for now runs after the scope's, which was asked for when the menu opened.
 */
async function pickByKey(page: Page, name: string) {
	const menu = page.getByRole('menu');
	await expect
		.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role')))
		.toBe('menuitem');
	await frames(page, 1);
	await menu.getByRole('menuitem', { name }).focus();
	await page.keyboard.press('Enter');
}

test(
	'the keyboard stays on the week after a move or a removal',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		await plan(page, { day: '2026-11-17', title: 'Reste' });
		await plan(page, { day: '2026-11-18', title: 'Suppe' });
		await plan(page, { day: '2026-11-18', title: 'Brot' });
		await openOwn(page);

		// Moved: the focus is on the card's ⋯ in its new day.
		await day(page, 'Tuesday, November 17')
			.getByRole('button', { name: 'Actions for Reste' })
			.focus();
		await page.keyboard.press('Enter');
		await pickByKey(page, 'Move to a day…');
		const sheet = page.getByRole('dialog', { name: 'Move to a day' });
		// Bits UI focuses into the sheet a frame after it opens.
		await expect.poll(() => sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
		await sheet.getByRole('button', { name: 'Thursday, November 19' }).focus();
		await page.keyboard.press('Enter');
		await expect(sheet).toBeHidden();
		const thursday = day(page, 'Thursday, November 19');
		await expect(thursday.getByRole('button', { name: 'Actions for Reste' })).toBeFocused();

		// Removed: the next card's ⋯, then, with the day empty, its "+".
		const wednesday = day(page, 'Wednesday, November 18');
		await wednesday.getByRole('button', { name: 'Actions for Suppe' }).focus();
		await page.keyboard.press('Enter');
		await pickByKey(page, 'Remove');
		await expect(wednesday.getByRole('button', { name: 'Actions for Brot' })).toBeFocused();
		await page.keyboard.press('Enter');
		await pickByKey(page, 'Remove');
		await expect(
			wednesday.getByRole('button', { name: 'Plan for Wednesday, November 18' }).first()
		).toBeFocused();
	}
);

test(
	'a phone plans an empty future week day by day, and its "+" stays in that week',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const title = `Curry ${uniqueToken()}`;
		await createRecipe(page, { ...loadFixture(1), title });
		const id = await openOwn(page);
		await page.getByRole('button', { name: 'Next week' }).click();
		await page.getByRole('button', { name: 'Next week' }).click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-30$`));

		// The empty plan's hint heads the days, never stands in for them: every day has its "+".
		await expect(hint(page)).toContainText('Plan a recipe or a note with a day’s “+”.');
		await expect(page.locator('[data-day-add]')).toHaveCount(7);
		await expect(toListButton(page)).toHaveCount(0);
		const wednesday = day(page, 'Wednesday, December 2');
		const sheet = await openDialog(
			page,
			wednesday.getByRole('button', { name: 'Plan for Wednesday, December 2' }),
			'Plan a meal'
		);
		await expect(sheet.getByRole('radio', { name: 'Wednesday, December 2' })).toBeChecked();
		await sheet.getByRole('combobox', { name: 'Recipe or note' }).fill(title.slice(0, 12));
		await sheet.getByRole('option', { name: title }).click();
		await expect(sheet).toBeHidden();
		await expect(wednesday.getByRole('link', { name: title })).toBeVisible();
		await expect(hint(page)).toHaveCount(0);

		// The bar's "+" plans on the week shown: its Monday, since today is not in it.
		await page.getByRole('button', { name: 'Next week' }).click();
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-12-07$`));
		// The nav's "+", named by its label (the days' own "+" name their day).
		const plus = page.locator('button[aria-label="Plan a meal"]');
		await expect(plus).toHaveAttribute('aria-expanded', 'false');
		const bar = await openDialog(page, plus, 'Plan a meal');
		await expect(plus).toHaveAttribute('aria-expanded', 'true');
		await expect(bar.getByRole('radio', { name: 'Monday, December 7' })).toBeChecked();
	}
);

test(
	'from md an empty plan shows its days, one "+" an empty day, and plans through it',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const title = `Curry ${uniqueToken()}`;
		await createRecipe(page, { ...loadFixture(1), title });
		await openOwn(page);

		// A plan without a single entry is the strip and its timeline, never a note in their place.
		await expect(strip(page)).toBeVisible();
		await expect(lens(page)).toBeVisible();
		await expect(hint(page)).toBeVisible();
		// Nothing to put on a list: no "Put on the list".
		await expect(toListButton(page)).toHaveCount(0);
		const wednesday = day(page, 'Wednesday, November 18');
		const add = wednesday.getByRole('button', { name: 'Plan for Wednesday, November 18' });
		// An empty day has one "+", the dashed box; the header's comes with the first card.
		await expect(add).toHaveCount(1);
		await expect(add).toContainText('Plan a meal');

		// A note alone is nothing for a list either.
		const note = await openDialog(page, add, 'Plan a meal');
		await expect(note.getByRole('radio', { name: 'Wednesday, November 18' })).toBeChecked();
		await note.getByRole('combobox', { name: 'Recipe or note' }).fill('Pizza bestellen');
		await note.getByRole('option', { name: 'Add “Pizza bestellen” as a note' }).click();
		await expect(wednesday.getByText('Pizza bestellen')).toBeVisible();
		// One entry anywhere, and the hint has done its work.
		await expect(hint(page)).toHaveCount(0);
		await expect(add).toHaveCount(1);
		await expect(add).not.toContainText('Plan a meal');
		await expect(toListButton(page)).toHaveCount(0);

		const sheet = await openDialog(page, add, 'Plan a meal');
		await sheet.getByRole('combobox', { name: 'Recipe or note' }).fill(title.slice(0, 12));
		await sheet.getByRole('option', { name: title }).click();
		await expect(wednesday.getByRole('link', { name: title })).toBeVisible();
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
	}
);

test('drags an entry from the tray to a day', async ({ page, isMobile }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	await plan(page, { title: 'Flammkuchen' });
	await plan(page, { day: '2026-11-20', title: 'Pizza bestellen' });
	await openOwn(page);

	const card = tray(page).getByText('Flammkuchen');
	const friday = day(page, 'Friday, November 20');
	// From md Friday is just past the strip's days around Monday.
	if (!isMobile) await friday.getByText('Pizza bestellen').scrollIntoViewIfNeeded();
	if (isMobile) {
		await card.scrollIntoViewIfNeeded();
		await touchDrag(page, card, friday.getByText('Pizza bestellen'), friday);
	} else {
		const target = (await friday.getByText('Pizza bestellen').boundingBox())!;
		await lift(page, card);
		// svelte-dnd-action places the card on an observation interval: the
		// pointer rests over the target until the day shows its slot.
		await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
		await expect(slot(friday)).toBeVisible();
		await page.mouse.up();
	}
	await expect(friday.getByText('Flammkuchen')).toBeVisible();
	await expect(tray(page).getByText('Flammkuchen')).toHaveCount(0);
	// The server took it: a reload shows it on Friday.
	await page.reload();
	await expect(day(page, 'Friday, November 20').getByText('Flammkuchen')).toBeVisible();
});

test(
	'a finger drops a card on an empty day by its name, over a dashed slot',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		await plan(page, { day: '2026-11-17', title: 'Linsensuppe' });
		await openOwn(page);
		const card = day(page, 'Tuesday, November 17').getByText('Linsensuppe');
		await card.scrollIntoViewIfNeeded();
		// Straight down onto the empty day's name, nowhere near its "+"; the
		// slot it would land in shows, dashed, not as a blank block.
		const wednesday = day(page, 'Wednesday, November 18');
		await touchDrag(page, card, wednesday.getByText('Wednesday', { exact: true }), wednesday);
		await expect(day(page, 'Wednesday, November 18').getByText('Linsensuppe')).toBeVisible();
		await page.reload();
		await expect(day(page, 'Wednesday, November 18').getByText('Linsensuppe')).toBeVisible();
	}
);

test(
	'a held finger on a card gets no link menu, a tap opens the recipe',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.install({ time: new Date('2026-11-16T10:00:00') });
		await loginFresh(page);
		const title = `Klopse ${uniqueToken()}`;
		const recipe = await createRecipe(page, { ...loadFixture(0), title });
		await plan(page, { day: '2026-11-18', recipeId: recipe.id });
		await plan(page, { day: '2026-11-18', title: 'Pizza bestellen' });
		await openOwn(page);
		const link = day(page, 'Wednesday, November 18').getByRole('link', { name: title });
		await link.scrollIntoViewIfNeeded();
		// No <a href> under the finger: iOS previews any on a long press, and
		// Chrome there ignores -webkit-touch-callout. Still a link to a screen reader.
		const card = day(page, 'Wednesday, November 18').locator('li', { hasText: title });
		await expect(card.locator('a[href]')).toHaveCount(0);
		// Two fingers: the guard holds until the last one lifts. (Chromium knows
		// no -webkit-touch-callout, so its style reads empty: ask a menu instead.)
		const blocked = () =>
			page.evaluate(() => {
				const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
				return !document.body.dispatchEvent(menu);
			});
		const box = (await link.boundingBox())!;
		const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
		const touch = await page.context().newCDPSession(page);
		const send = (type: 'touchStart' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
			touch.send('Input.dispatchTouchEvent', { type, touchPoints });
		await send('touchStart', [at]);
		await send('touchStart', [at, { x: 20, y: 20 }]);
		await send('touchEnd', [at]);
		expect(await blocked()).toBe(true);
		await send('touchEnd', []);
		expect(await blocked()).toBe(false);

		// The long press reaches the copy the drag lifted into <body>, outside
		// the list: the window has to refuse the menu there. (Held still, a
		// finger fires no menu in Chromium: the test sends one to the copy.)
		await send('touchStart', [at]);
		await expect(dragged(page)).toBeAttached();
		const menu = await dragged(page).evaluate((copy) => {
			const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
			copy.querySelector('a, [role="link"]')!.dispatchEvent(event);
			return { prevented: event.defaultPrevented, inList: !!copy.closest('ul') };
		});
		expect(menu).toEqual({ prevented: true, inList: false });
		// The held press became a drag: the click at its lift is swallowed. The
		// page's clock stands still from the lift, so the guard cannot run out.
		await page.clock.pauseAt(new Date('2026-11-16T11:00:00'));
		await send('touchEnd', []);
		expect(await clicksHeard(page)).toBe(false);
		await touch.detach();
		await page.clock.resume();
		await expect(page).toHaveURL(/\/plans\//);

		// The held press was a drag too: the click after it is swallowed for a
		// moment, then a tap is a tap again.
		await expect.poll(() => clicksHeard(page)).toBe(true);
		await link.tap();
		await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
		// Enter opens it too, not a keyboard drag of the card.
		await page.goBack();
		await link.focus();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
		// Space does nothing on a link: no hidden keyboard drag that an arrow then saves.
		await page.goBack();
		await link.focus();
		await page.keyboard.press('Space');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Space');
		const order = () => day(page, 'Wednesday, November 18').locator('li').allInnerTexts();
		await expect
			.poll(async () => (await order()).map((t) => t.includes(title)))
			.toEqual([true, false]);
		// After the reload the day fills in only once the week has loaded.
		await openOwn(page);
		await expect
			.poll(async () => (await order()).map((t) => t.includes(title)))
			.toEqual([true, false]);
	}
);

test(
	'the click that ends a long drag never opens the recipe, a tap does',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.install({ time: new Date('2026-11-16T10:00:00') });
		await loginFresh(page);
		const title = `Klopse ${uniqueToken()}`;
		const recipe = await createRecipe(page, { ...loadFixture(0), title });
		await plan(page, { day: '2026-11-17', recipeId: recipe.id });
		await plan(page, { day: '2026-11-18', title: 'Pizza bestellen' });
		await openOwn(page);
		const card = day(page, 'Tuesday, November 17').getByRole('link', { name: title });
		await card.scrollIntoViewIfNeeded();
		const wednesday = day(page, 'Wednesday, November 18');
		// The page's clock stands still from the lift: the moment after the drop lasts.
		await touchDrag(page, card, wednesday.getByText('Pizza bestellen'), wednesday, () =>
			page.clock.pauseAt(new Date('2026-11-16T11:00:00'))
		);
		// iOS lifts the finger from a long press as a tap: a trusted click on the
		// link under it, the lifted copy's, right after the drop. It never
		// reaches the page.
		await page.evaluate(() => {
			Object.assign(window, { heard: false });
			document.addEventListener('click', () => Object.assign(window, { heard: true }), {
				capture: true
			});
		});
		const box = (await dragged(page).boundingBox())!;
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { heard: boolean }).heard))
			.toBe(false);

		// Past the moment after the drop, a tap is a tap again.
		await page.clock.resume();
		const link = wednesday.getByRole('link', { name: title });
		await expect(link).toBeVisible();
		await expect(page).toHaveURL(/\/plans\//);
		await expect.poll(() => clicksHeard(page)).toBe(true);
		await link.tap();
		await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
	}
);

test('a keyboard drag leaves the clicks alone', { tag: '@desktop-only' }, async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	const title = `Klopse ${uniqueToken()}`;
	const recipe = await createRecipe(page, { ...loadFixture(0), title });
	await plan(page, { day: '2026-11-18', title: 'Pizza bestellen' });
	await plan(page, { day: '2026-11-18', recipeId: recipe.id });
	await openOwn(page);
	const wednesday = day(page, 'Wednesday, November 18');
	// The library still drags a focused card by Space, and its drop sends no finalize.
	await wednesday.locator('li', { hasText: 'Pizza bestellen' }).focus();
	await page.keyboard.press('Space');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Space');
	const order = () => wednesday.locator('li').allInnerTexts();
	await expect
		.poll(async () => (await order()).map((t) => t.includes(title)))
		.toEqual([true, false]);
	expect(await clicksHeard(page)).toBe(true);
	await wednesday.getByRole('link', { name: title }).click();
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
	// The move was a real one: the server has the new order.
	await openOwn(page);
	await expect
		.poll(async () => (await order()).map((t) => t.includes(title)))
		.toEqual([true, false]);
});

test('removes and undoes', { tag: '@desktop-only' }, async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	await plan(page, { day: '2026-11-18', title: 'Reste vom Sonntag' });
	await openOwn(page);
	const wednesday = day(page, 'Wednesday, November 18');
	await wednesday.getByRole('button', { name: 'Actions for Reste vom Sonntag' }).click();
	await page.getByRole('menuitem', { name: 'Remove' }).click();
	await expect(wednesday.getByText('Reste vom Sonntag')).toHaveCount(0);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(wednesday.getByText('Reste vom Sonntag')).toBeVisible();
	await page.reload();
	await expect(day(page, 'Wednesday, November 18').getByText('Reste vom Sonntag')).toBeVisible();
});

test(
	'removing a listed recipe says the list lost it too',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		await plan(page, { day: '2026-11-18', recipeId: pie.id });
		await planOnList(page, await personalPlanId(page), '2026-11-16', '2026-11-22', `Week ${t}`);
		await openOwn(page);
		const wednesday = day(page, 'Wednesday, November 18');
		await wednesday.getByRole('button', { name: `Actions for Pie ${t}` }).click();
		await page.getByRole('menuitem', { name: 'Remove' }).click();
		await expect(page.getByText(`Pie ${t} removed – from “Week ${t}” too`)).toBeVisible();
	}
);

test('collapses past days on a phone', { tag: '@mobile-only' }, async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
	await loginFresh(page);
	await plan(page, { day: '2026-11-16', title: 'Klopse' });
	await plan(page, { day: '2026-11-17', title: 'Rouladen' });
	await plan(page, { day: '2026-11-20', title: 'Spätzle' });
	await openOwn(page);

	const fold = page.getByRole('button', { name: /^Mon–Thu/ });
	await expect(fold).toHaveAccessibleName('Mon–Thu · 2 entries');
	await expect(fold).toHaveAttribute('aria-expanded', 'false');
	await expect(day(page, 'Monday, November 16')).toBeHidden();
	await expect(day(page, 'Friday, November 20').getByText('Spätzle')).toBeVisible();
	await fold.click();
	await expect(fold).toHaveAttribute('aria-expanded', 'true');
	await expect(day(page, 'Monday, November 16').getByText('Klopse')).toBeVisible();

	// Another week shows all its days.
	await page.getByRole('button', { name: 'Previous week' }).click();
	await expect(page.getByRole('button', { name: /^Mon–Thu/ })).toHaveCount(0);
});

// "Put on the list": the dialog over the shown week's rest.

type List = {
	name: string;
	entries: { id: string; title: string; servings: number }[];
	items: { id: string; entryId: string | null; name: string }[];
};

const toListButton = (page: Page) =>
	page.getByRole('main').getByRole('button', { name: /^Put on the list/ });

async function listFromToast(page: Page): Promise<List> {
	await page.getByRole('button', { name: 'Open list' }).click();
	await expect(page).toHaveURL(/\/lists\/[^/?]+$/);
	const id = new URL(page.url()).pathname.split('/').pop()!;
	return (await (await page.request.get(`/api/v1/shopping-lists/${id}`)).json()) as List;
}

test(
	'puts the rest of the week on a new list without staples',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
		const fish = await createRecipe(page, { ...loadFixture(3), title: `Fish ${t}` });
		await plan(page, { day: '2026-11-16', recipeId: fish.id });
		await plan(page, { day: '2026-11-18', recipeId: pie.id, servings: 6 });
		await plan(page, { day: '2026-11-21', recipeId: mash.id, servings: 3 });
		const staple = await page.request.put(
			`/api/v1/meal-plans/${await personalPlanId(page)}/staples`,
			{
				data: { name: 'salt', staple: true }
			}
		);
		expect(staple.ok()).toBe(true);
		await openOwn(page, '2026-11-16');

		const dialog = await openDialog(page, toListButton(page), 'Put on the list');
		// Today to Sunday; Monday is behind us.
		await expect(dialog.getByRole('button', { name: /^Days/ })).toContainText(
			'Wed Nov 18 – Sun Nov 22'
		);
		await expect(dialog.getByText(`Pie ${t}`)).toBeVisible();
		await expect(dialog.getByText(`Mash ${t}`)).toBeVisible();
		await expect(dialog.getByText(`Fish ${t}`)).toHaveCount(0);
		// No list yet: a new one, named after the week.
		await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue(
			'Shopping Nov\u00A018–22'
		);

		// The staple starts deselected, everything else picked.
		await dialog.getByRole('button', { name: `Ingredients of Pie ${t}` }).click();
		await expect(
			dialog.getByRole('checkbox', { name: 'salt', exact: true }).first()
		).not.toBeChecked();
		await expect(dialog.getByRole('checkbox', { name: 'onion', exact: true })).toBeChecked();
		// Marked as always at home here, it leaves this recipe and the other one
		// (Mash's "onions" is the same ingredient to the list).
		const mashOnions = dialog.getByRole('checkbox', { name: 'onions', exact: true });
		await dialog.getByRole('button', { name: `Ingredients of Mash ${t}` }).click();
		await expect(mashOnions).toBeChecked();
		await dialog.getByRole('button', { name: 'We always have onion', exact: true }).click();
		await expect(
			dialog.getByRole('button', { name: 'We always have onion', exact: true })
		).toHaveAttribute('aria-pressed', 'true');
		await expect(dialog.getByRole('checkbox', { name: 'onion', exact: true })).not.toBeChecked();
		await expect(mashOnions).not.toBeChecked();
		// The bulk dialog never asks for a second list: the server's skip rule holds.
		const sent = page.waitForRequest(
			(r) => r.method() === 'POST' && /\/meal-plans\/[^/]+\/shopping\?/.test(r.url())
		);
		await dialog.getByRole('button', { name: 'Add 2 recipes' }).click();
		expect((await sent).postDataJSON()).not.toHaveProperty('alsoListed');
		await expect(dialog).toBeHidden();

		const list = await listFromToast(page);
		expect(list.name).toBe('Shopping Nov\u00A018–22');
		expect(list.entries.map((e) => [e.title, e.servings]).sort()).toEqual([
			[`Mash ${t}`, 3],
			[`Pie ${t}`, 6]
		]);
		expect(list.items.some((i) => i.name === 'carrots')).toBe(true);
		expect(list.items.filter((i) => ['salt', 'onion', 'onions'].includes(i.name))).toEqual([]);
		await expect(page.getByRole('main').getByText(`Pie ${t}`).first()).toBeVisible();
	}
);

test(
	'the chip of an unlisted meal gets the focus back from its dialog',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${uniqueToken()}` });
		await plan(page, { day: '2026-11-19', recipeId: pie.id });
		await openOwn(page);
		const chip = page
			.getByRole('button', { name: /is on no list: put it on one/ })
			.filter({ visible: true });
		const dialog = await openDialog(page, chip);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await expect(chip).toBeFocused();
	}
);

test(
	'the badge counts what the dialog picks: no past day',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
		await plan(page, { day: '2026-11-17', recipeId: pie.id });
		await plan(page, { day: '2026-11-20', recipeId: mash.id });
		await page.goto('/plans');
		await expect(page.getByText('1 not on a list yet')).toBeVisible();
		await openOwn(page);
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
		// Only the coming day's card says so; yesterday's is done.
		await expect(page.getByRole('main').getByText('On no list')).toHaveCount(1);
		const dialog = await openDialog(page, toListButton(page), 'Put on the list');
		await expect(dialog.getByText(`Mash ${t}`)).toBeVisible();
		await expect(dialog.getByText(`Pie ${t}`)).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: 'Add 1 recipe' })).toBeEnabled();
	}
);

test('a week gone by starts the dialog on the tray alone', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-25T10:00:00'));
	await loginFresh(page);
	const t = uniqueToken();
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
	const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
	await plan(page, { day: '2026-11-17', recipeId: pie.id });
	await plan(page, { recipeId: mash.id });
	await test.step('the days in view hold no recipe: the tray is in from the start', async () => {
		await openOwn(page);
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
		const dialog = await openDialog(page, toListButton(page), 'Put on the list');
		await expect(dialog.getByRole('switch', { name: 'Include Someday' })).toBeChecked();
		await expect(dialog.getByText(`Mash ${t}`)).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Add 1 recipe' })).toBeEnabled();
	});
	await page.goto(`/plans/${await personalPlanId(page)}?from=2026-11-16`);
	// The tray belongs to the plan, not to a week: it counts; last Tuesday does not.
	await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
	const dialog = await openDialog(page, toListButton(page), 'Put on the list');
	await expect(dialog.getByRole('button', { name: /^Days/ })).toHaveAccessibleName('Days No days');
	await expect(dialog.getByRole('switch', { name: 'Include Someday' })).toBeChecked();
	// No days, no dates in the name.
	await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Shopping');
	await expect(dialog.getByText(`Mash ${t}`)).toBeVisible();
	await expect(dialog.getByText(`Pie ${t}`)).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Add 1 recipe' })).toBeEnabled();
	// Without the tray nothing is picked, and the dialog says what to do:
	// about a phone's week, or the strip's days.
	await dialog.getByRole('switch', { name: 'Include Someday' }).click();
	await expect(
		dialog.getByText(
			`${phone(page) ? 'This week is' : 'These days are'} over. Pick days or take “Someday” along.`
		)
	).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Put on the list', exact: true })).toBeDisabled();
});

test(
	'a plan left open in view moves on at midnight',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.install({ time: new Date('2026-11-18T23:58:00') });
		await loginFresh(page);
		const t = uniqueToken();
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
		await plan(page, { day: '2026-11-18', recipeId: pie.id });
		await plan(page, { day: '2026-11-19', recipeId: mash.id });
		await openOwn(page);
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 2 recipes on no list');
		await expect(page.getByRole('main').getByText('On no list')).toHaveCount(2);
		// Wednesday is gone: its recipe needs no shopping.
		await page.clock.fastForward('05:00');
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
		await expect(page.getByRole('main').getByText('On no list')).toHaveCount(1);
		// A day later, back on the tab (its timer has not come yet): Thursday is gone too.
		await page.clock.setFixedTime(new Date('2026-11-20T07:00:00'));
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect(toListButton(page)).toHaveAccessibleName('Put on the list');
		await expect(page.getByRole('main').getByText('On no list')).toHaveCount(0);
	}
);

test('the week bar moves on at midnight without a page turn', async ({ page, isMobile }) => {
	await page.clock.install({ time: new Date('2026-11-22T23:58:00') });
	await loginFresh(page);
	await plan(page, { day: '2026-11-23', title: 'Pizza bestellen' });
	await openOwn(page);
	const label = page.getByRole('heading', { level: 2 }).first();
	const where = page.locator('[data-week-from-now]');
	if (!isMobile) {
		// The strip keeps today in its middle, the next day too.
		await expect(label).toContainText('November 19–25');
		await page.clock.fastForward('05:00');
		await expect(label).toContainText('November 20–26');
		await expect(where).toHaveText('Around today');
		return;
	}
	await expect(label).toContainText(/November 16–22|Nov 16–22/);
	// A page turn declares a fade on the heading and the days (a slide with
	// motion on); count those from here.
	await page.evaluate(() => {
		const w = window as unknown as { turns: number };
		w.turns = 0;
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			const [keyframes] = args;
			if (Array.isArray(keyframes) && keyframes[0]?.opacity === 0.35) w.turns++;
			return animate.apply(this, args);
		};
	});
	await page.clock.fastForward('05:00');
	await expect(label).toContainText(/November 23–29|Nov 23–29/);
	await expect(where).toHaveText('This week');
	await frames(page);
	// Only the pager turns the page; the new day moves the week quietly.
	// eslint-disable-next-line no-restricted-syntax -- read once after the moved week and frames: a turn declares its fade in the same update
	expect(await page.evaluate(() => (window as unknown as { turns: number }).turns)).toBe(0);
});

// A slow connection: a second tap while a week loads steps on from it, and
// the days stay dimmed and busy until the last week has arrived.
test(
	'quick taps on the pager stay dimmed until the last week arrives',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
		await loginFresh(page);
		await plan(page, { day: '2026-11-21', title: 'Pizza bestellen' });
		const id = await openOwn(page);
		const where = page.locator('[data-week-from-now]');
		await expect(where).toHaveText('This week');
		// Each tap's week is held until the test lets it answer: the first's
		// after the second tap. Only the pager's weeks count: a live refetch of
		// the shown week may land after the taps.
		const pager = (url: URL) =>
			url.pathname === `/api/v1/meal-plans/${id}` && url.searchParams.get('from') !== '2026-11-16';
		const releases: (() => void)[] = [];
		await page.route(pager, async (route) => {
			await new Promise<void>((resolve) => releases.push(resolve));
			await route.continue();
		});
		const next = page.getByRole('button', { name: 'Next week' });
		await next.click();
		await next.click();
		const busy = page.locator('[aria-busy="true"]');
		await expect(busy).toHaveCount(1);
		await expect.poll(() => releases.length).toBe(2);
		// The first tap's week comes back and is dropped; still dimmed.
		const first = (r: { url(): string }) => pager(new URL(r.url()));
		const answered = Promise.race([
			page.waitForEvent('requestfinished', first),
			page.waitForEvent('requestfailed', first)
		]);
		releases[0]();
		await answered;
		await frames(page);
		await expect(busy).toHaveCount(1);
		await expect(where).toHaveText('This week');
		releases[1]();
		await expect(where).toHaveText('In 2 weeks');
		await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-30$`));
		await expect(busy).toHaveCount(0);
	}
);

// A narrow phone: the dates of a week across two months, or across New
// Year, stay clear of the pager.
test('the dates never run under the pager', { tag: '@mobile-only' }, async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
	await page.setViewportSize({ width: 320, height: 640 });
	await loginFresh(page);
	await plan(page, { day: '2026-11-21', title: 'Pizza bestellen' });
	const id = await openOwn(page);
	for (const [from, dates] of [
		['2026-11-30', '11/30–12/6'],
		['2026-12-28', '12/28–1/3']
	] as const) {
		await page.goto(`/plans/${id}?from=${from}`);
		const shown = page.getByRole('heading', { level: 2 }).first().getByText(dates);
		await expect(shown).toBeVisible();
		// Whole, not cut short by the truncation that guards the pager.
		await expect.poll(() => shown.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		const previous = page.getByRole('button', { name: 'Previous week' });
		await expect
			.poll(async () => {
				const end = await shown.evaluate((el) => el.getBoundingClientRect().right);
				return end <= (await previous.boundingBox())!.x;
			})
			.toBe(true);
	}
});

test('second time adds only new entries', { tag: '@desktop-only' }, async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	const t = uniqueToken();
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
	const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
	await plan(page, { day: '2026-11-17', recipeId: pie.id });
	await openOwn(page, '2026-11-16');

	let dialog = await openDialog(page, toListButton(page), 'Put on the list');
	await dialog.getByRole('button', { name: 'Add 1 recipe' }).click();
	await expect(dialog).toBeHidden();
	await expect(toListButton(page)).toHaveAccessibleName('Put on the list');

	await plan(page, { day: '2026-11-19', recipeId: mash.id });
	await page.reload();
	await expect(toListButton(page)).toHaveAccessibleName('Put on the list, 1 recipe on no list');
	dialog = await openDialog(page, toListButton(page), 'Put on the list');
	// The list the plan went to last; the recipe on it is left out and said so.
	await expect(dialog.getByRole('button', { name: 'List', exact: true })).toHaveText(
		'Shopping Nov\u00A016–22'
	);
	await expect(dialog.getByText('1 recipe is already on “Shopping Nov\u00A016–22”')).toBeVisible();
	await expect(dialog.getByText(`Pie ${t}`)).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Add 1 recipe' }).click();
	await expect(dialog).toBeHidden();

	const list = await listFromToast(page);
	expect(list.entries.map((e) => e.title).sort()).toEqual([`Mash ${t}`, `Pie ${t}`]);
});

test(
	'a changed range waits for its recipes before it goes on a list',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
		await plan(page, { day: '2026-11-18', recipeId: pie.id });
		await plan(page, { day: '2026-11-23', recipeId: mash.id, servings: 4 });
		await openOwn(page, '2026-11-16');

		const dialog = await openDialog(page, toListButton(page), 'Put on the list');
		const submit = dialog.getByRole('button', { name: 'Add 1 recipe' });
		await expect(submit).toBeEnabled();
		await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue(
			'Shopping Nov\u00A018–22'
		);

		// Escape in the calendar folds the calendar, not the dialog.
		const days = dialog.getByRole('button', { name: /^Days/ });
		await days.click();
		await expect(days).toHaveAttribute('aria-expanded', 'true');
		await dialog.locator('[data-bits-day][data-value="2026-11-20"]').focus();
		await page.keyboard.press('Escape');
		await expect(dialog).toBeVisible();
		await expect(days).toHaveAttribute('aria-expanded', 'false');
		await expect(days).toBeFocused();

		// Next week: until its recipes are in, the old ones cannot go on the list.
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route('**/shopping-preview**', async (route) => {
			await held;
			await route.continue();
		});
		await days.click();
		await dialog.locator('[data-bits-day][data-value="2026-11-23"]').click();
		await dialog.locator('[data-bits-day][data-value="2026-11-29"]').click();
		await expect(days).toContainText('Mon Nov 23 – Sun Nov 29');
		await expect(submit).toBeDisabled();
		await expect(dialog.getByText(`Pie ${t}`)).toBeVisible();
		release();
		await expect(dialog.getByText(`Mash ${t}`)).toBeVisible();
		await expect(dialog.getByText(`Pie ${t}`)).toHaveCount(0);
		// Out of the shown week, a row says its date; the new list's name follows the days.
		await expect(dialog.getByText('Mon Nov 23 · 4 servings')).toBeVisible();
		await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue(
			'Shopping Nov\u00A023–29'
		);
		await expect(submit).toBeEnabled();

		// With one end picked, the calendar offers 62 days at most: the server's limit.
		await days.click();
		await dialog.locator('[data-bits-day][data-value="2026-11-18"]').click();
		const next = dialog.getByRole('button', { name: 'Next', exact: true });
		await next.click();
		await next.click();
		await expect(dialog.locator('[data-bits-day][data-value="2027-01-18"]')).not.toHaveAttribute(
			'data-disabled'
		);
		await expect(dialog.locator('[data-bits-day][data-value="2027-01-19"]')).toHaveAttribute(
			'data-disabled'
		);
	}
);

test('plans a recipe from its page for Wednesday at 6 servings', async ({ page, isMobile }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	const title = `Frühstück ${uniqueToken()}`;
	const recipe = await createRecipe(page, { ...loadFixture(1), title });
	await plan(page, { day: '2026-11-17', title: 'Reste' });
	await page.goto(`/recipes/${recipe.slug}`);
	const stepper = page.getByRole('group', { name: 'Servings' }).first();
	for (let i = 0; i < 4; i++) await stepper.getByRole('button', { name: 'More servings' }).click();
	await expect(stepper.getByText('6 servings', { exact: true })).toBeVisible();

	const dialog = await openDialog(
		page,
		page.getByRole('button', { name: 'Add to plan' }),
		'Add to plan'
	);
	await expect(dialog.getByRole('radio', { name: 'Monday, November 16, Today' })).toBeChecked();
	await expect(dialog.getByRole('radio', { name: 'Sunday, November 29' })).toBeVisible();
	// Every day names what the plan already holds, on a phone's chip as on the calendar.
	await expect(
		dialog.getByRole('radio', { name: 'Tuesday, November 17, already planned: Reste' })
	).toBeVisible();
	await expect(
		dialog.getByRole('group', { name: 'Servings' }).getByText('6', { exact: true })
	).toBeVisible();
	await dialog.getByRole('radio', { name: 'Wednesday, November 18' }).check();
	await dialog.getByRole('button', { name: 'Add to plan' }).click();
	await expect(dialog).toBeHidden();

	await page.getByRole('button', { name: 'Open plan' }).click();
	await expect(page).toHaveURL(/\/plans\/[^?]+$/);
	const link = day(page, 'Wednesday, November 18').getByRole('link', { name: title });
	// A touch screen's card has no href (`CardLink`): the tap shows the servings.
	if (!isMobile) {
		await expect(link).toHaveAttribute('href', `/recipes/${recipe.slug}?servings=6`);
		return;
	}
	await link.tap();
	await expect(page).toHaveURL(/\/recipes\//);
	await expect(stepper.getByText('6 servings', { exact: true })).toBeVisible();
});

// Named plans: made, shared, renamed, deleted and left like lists.

/** The shown plan's name, the plan page's h1. */
const planTitle = (page: Page) => page.getByRole('main').getByRole('heading', { level: 1 });

/** A plan's card on the overview, by the link that opens it. */
const planLink = (page: Page, name: string) =>
	page.getByRole('main').getByRole('link', { name: new RegExp(`^${name}`) });

/** The plans overview, where a plan gone for the reader leads. */
const overview = (page: Page) =>
	page.getByRole('main').getByRole('heading', { level: 2, name: 'Your plans' });

/** Two fresh people, `owner` signed in on `page`; the admin makes them. */
async function twoPeople(page: Page) {
	const token = uniqueToken();
	const owner = `pown${token}`.slice(0, 20);
	const guest = `pgst${token}`.slice(0, 20);
	await login(page);
	await createUser(page, { username: owner, role: 'user' });
	const made = await createUser(page, { username: guest, role: 'user' });
	await switchTo(page, owner);
	return { token, owner, guest, guestId: made.id };
}

/** A named plan of the signed-in person, made through the API. */
async function namedPlan(page: Page, name: string, invite?: string): Promise<string> {
	const made = await page.request.post('/api/v1/meal-plans', { data: { name } });
	expect(made.ok(), await made.text()).toBe(true);
	const { id } = (await made.json()) as { id: string };
	if (invite) {
		const sent = await page.request.post(`/api/v1/meal-plans/${id}/invitations`, {
			data: { userId: invite }
		});
		expect(sent.ok(), await sent.text()).toBe(true);
	}
	return id;
}

test(
	'creates a named plan and invites someone',
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		const { token, owner, guest } = await twoPeople(page);
		const name = `Household ${token}`;
		await page.goto('/plans');

		// "New plan" is the overview's action; the draft names it, Enter makes it.
		await page.getByRole('banner').getByRole('button', { name: 'New plan' }).click();
		await expect(page).toHaveURL(/\/plans\/new$/);
		const field = page.getByRole('textbox', { name: 'Name' });
		await expect(field).toBeFocused();
		await field.fill(name);
		await field.press('Enter');
		await expect(page).toHaveURL(/\/plans\/[^/?]+$/);
		await expect(planTitle(page)).toHaveText(name);
		// Created, the plan offers its sharing right away.
		await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeFocused();

		// The guest has the week open before the invitation exists.
		const other = await signedInAs(browser, guest);
		try {
			const them = other.page;
			await them.goto('/plans');
			await expect(overview(them)).toBeVisible();
			await expect(them.getByText(/invites you to the plan/)).toHaveCount(0);

			await page.getByRole('button', { name: 'Share', exact: true }).click();
			const dialog = page.getByRole('dialog', { name: `Share “${name}”` });
			await dialog.getByRole('combobox', { name: 'Invite people' }).click();
			await dialog.getByRole('option', { name: `@${guest}` }).click();
			await dialog.getByRole('button', { name: 'Invite 1 person' }).click();
			await expect(dialog.getByText('Waiting for an answer')).toBeVisible();
			// The answer replaced the plan; the focus stays in the dialog.
			await expect(dialog.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
			await expect(page.locator('[data-plan-share]').filter({ visible: true })).not.toBeFocused();
			await dialog.getByRole('button', { name: 'Done' }).filter({ visible: true }).first().click();
			await expect(dialog).toBeHidden();

			// Back on the tab, the open overview shows the new invitation's card.
			await them.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
			await expect(side(them, 'Plans')).toHaveAccessibleName(/1 invitation/);
			await expect(them.getByText(`${owner} invites you to the plan “${name}”`)).toBeVisible();
			await them.getByRole('button', { name: 'Accept' }).click();
			await expect(planTitle(them)).toHaveText(name);
			await expect(placeLink(them)).not.toHaveAccessibleName(/invitation/);
			await expect(them.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);

			// One plans, the other sees it without a reload.
			const sheet = await openDialog(page, emptyWeekAdd(page), 'Plan a meal');
			await sheet.getByRole('combobox', { name: 'Recipe or note' }).fill('Pizza bestellen');
			await sheet.getByRole('option', { name: 'Add “Pizza bestellen” as a note' }).click();
			await expect(sheet).toBeHidden();
			await expect(page.getByRole('main').getByText('Pizza bestellen')).toBeVisible();
			await expect(them.getByRole('main').getByText('Pizza bestellen')).toBeVisible();

			// The share button took the focus once, on arrival: a change arriving
			// later (here the guest's, over the stream) leaves the focus where it is.
			const menu = page.getByRole('main').getByRole('button', { name: 'More actions' });
			await menu.focus();
			const id = new URL(page.url()).pathname.split('/').pop();
			const added = await them.request.post(`/api/v1/meal-plans/${id}/entries`, {
				data: { title: 'Suppe' }
			});
			expect(added.ok()).toBe(true);
			await expect(page.getByRole('main').getByText('Suppe')).toBeVisible();
			await frames(page);
			await expect(menu).toBeFocused();

			// The faces show who is on it.
			await them.getByRole('button', { name: '2 people on this plan' }).click();
			const people = them.getByRole('dialog', { name: 'Shared with' });
			await expect(people.getByText('You · can plan and change')).toBeVisible();
			await people.getByRole('button', { name: 'Done' }).last().click();

			// Removed by the owner, the open plan says so and goes to the overview.
			await page.getByRole('button', { name: 'Share', exact: true }).click();
			await page
				.getByRole('dialog')
				.getByRole('button', { name: `Remove ${guest}` })
				.click();
			await page
				.getByRole('dialog', { name: `Remove ${guest}?` })
				.getByRole('button', { name: 'Remove', exact: true })
				.click();
			await expect(page.getByRole('dialog').getByText(guest)).toHaveCount(0);
			await expect(them.getByText('You no longer have access to this plan.')).toBeVisible();
			await expect(them).toHaveURL(/\/plans$/);
			await expect(overview(them)).toBeVisible();
		} finally {
			await other.context.close();
		}
	}
);

test('personal plan has no share or rename', { tag: '@desktop-only' }, async ({ page }) => {
	await loginFresh(page);
	await openOwn(page);
	await expect(planTitle(page)).toHaveText('My plan');
	const main = page.getByRole('main');
	await expect(main.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
	// Its ⋯ holds only its staples and the calendar, the same feed every plan offers.
	await main.getByRole('button', { name: 'More actions' }).click();
	await expect(page.getByRole('menuitem')).toHaveText([
		'We always have it',
		'Subscribe in calendar'
	]);
	await page.keyboard.press('Escape');
	// Nor does the API rename it.
	const own = await personalPlanId(page);
	const renamed = await page.request.patch(`/api/v1/meal-plans/${own}`, { data: { name: 'X' } });
	expect(renamed.status()).toBe(422);
});

test('the owner renames and deletes a plan', async ({ page }) => {
	await loginFresh(page);
	const name = `Holiday ${uniqueToken()}`;
	const id = await namedPlan(page, name);
	// Opened from the overview, so Back after the delete has somewhere to go.
	await page.goto('/plans');
	await planLink(page, name).click();
	await expect(page).toHaveURL(new RegExp(`/plans/${id}$`));

	await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
	await expect(page.getByRole('menuitem')).toHaveText([
		'Rename',
		'Share',
		'We always have it',
		'Subscribe in calendar',
		'Delete plan'
	]);
	await page.getByRole('menuitem', { name: 'Rename' }).click();
	const rename = page.getByRole('dialog', { name: 'Rename' });
	// The field takes the focus, on the phone's sheet as on the computer.
	await expect(rename.getByLabel('Name')).toBeFocused();
	await rename.getByLabel('Name').fill(`${name} 2`);
	await rename.getByRole('button', { name: 'Save' }).click();
	await expect(planTitle(page)).toHaveText(`${name} 2`);
	await expect(rename).toBeHidden();

	await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'Delete plan' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByText(`“${name} 2” deleted`)).toBeVisible();
	// Opened from the overview, the plan goes back to it, focus on its heading.
	await expect(page).toHaveURL(/\/plans$/);
	await expect(overview(page)).toBeFocused();
	await expect(planLink(page, `${name} 2`)).toHaveCount(0);
	// The deleted plan left the history: Back never reopens it.
	await page.goBack();
	await expect(page).not.toHaveURL(new RegExp(id));
	await frames(page);
	await expect(page.getByText('You no longer have access to this plan.')).toHaveCount(0);
});

test(
	'a plan deleted when opened directly replaces itself with the overview',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await loginFresh(page);
		const name = `Direct ${uniqueToken()}`;
		const id = await namedPlan(page, name);
		await page.goto('/lists');
		await page.goto(`/plans/${id}`);
		await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
		await page.getByRole('menuitem', { name: 'Delete plan' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
		await expect(page).toHaveURL(/\/plans$/);
		await expect(overview(page)).toBeFocused();
		await page.goBack();
		await expect(page).toHaveURL(/\/lists$/);
		await frames(page);
		await expect(page.getByText('You no longer have access to this plan.')).toHaveCount(0);
	}
);

test('member leaves a plan', { tag: '@desktop-only' }, async ({ page }) => {
	const { token, guest, guestId } = await twoPeople(page);
	const name = `Family ${token}`;
	const id = await namedPlan(page, name, guestId);
	await switchTo(page, guest);
	const accepted = await page.request.post(`/api/v1/meal-plans/${id}/membership`);
	expect(accepted.ok()).toBe(true);
	await page.goto('/plans');
	await planLink(page, name).click();
	await expect(planTitle(page)).toHaveText(name);

	// A member renames and leaves; sharing and deleting are the owner's.
	await expect(page.getByRole('main').getByRole('button', { name: 'Share' })).toHaveCount(0);
	await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
	await expect(page.getByRole('menuitem')).toHaveText([
		'Rename',
		'We always have it',
		'Subscribe in calendar',
		'Leave plan'
	]);
	await page.getByRole('menuitem', { name: 'Leave plan' }).click();
	const confirm = page.getByRole('dialog', { name: `Leave the plan “${name}”?` });
	await confirm.getByRole('button', { name: 'Leave plan' }).click();
	await expect(page.getByText(`You left “${name}”`)).toBeVisible();
	await expect(page).toHaveURL(/\/plans$/);
	await expect(planLink(page, name)).toHaveCount(0);
	await page.goBack();
	await expect(page).not.toHaveURL(new RegExp(id));
	await frames(page);
	await expect(page.getByText('You no longer have access to this plan.')).toHaveCount(0);
});

test('invitation dot shows on the place and the Plans segment', async ({ page }) => {
	const { token, owner, guest, guestId } = await twoPeople(page);
	const name = `Weekend ${token}`;
	await namedPlan(page, name, guestId);
	await switchTo(page, guest);

	await page.goto('/lists');
	// The phone's one slot counts both sides; from `md` each side its own.
	if (phone(page)) await expect(placeLink(page)).toHaveAccessibleName(/1 invitation/);
	await expect(side(page, 'Plans')).toHaveAccessibleName(/1 invitation/);
	await expect(side(page, 'Lists')).not.toHaveAccessibleName(/invitation/);

	// The card waits on the week; declined, every dot is gone.
	await side(page, 'Plans').click();
	await expect(page.getByText(`${owner} invites you to the plan “${name}”`)).toBeVisible();
	await page.getByRole('button', { name: 'Decline' }).click();
	await expect(page.getByText(`invites you to the plan “${name}”`)).toHaveCount(0);
	await expect(side(page, 'Plans')).not.toHaveAccessibleName(/invitation/);
	await expect(placeLink(page)).not.toHaveAccessibleName(/invitation/);
});

// The list side: the planned day, the way back to the week, staples from the list.

/** Every recipe of the plan's `from`–`to` on a new list, all ingredients picked, through the API. */
async function planOnList(page: Page, planId: string, from: string, to: string, name: string) {
	const range = `from=${from}&to=${to}`;
	const preview = (await (
		await page.request.get(`/api/v1/meal-plans/${planId}/shopping-preview?${range}&tray=false`)
	).json()) as { entries: { entryId: string; ingredients: { group: number; index: number }[] }[] };
	const picks = preview.entries.map((e) => ({
		entryId: e.entryId,
		ingredients: e.ingredients.map(({ group, index }) => ({ group, index }))
	}));
	const made = await page.request.post(`/api/v1/meal-plans/${planId}/shopping?${range}`, {
		data: { newListName: name, picks }
	});
	expect(made.ok(), await made.text()).toBe(true);
	return ((await made.json()) as { listId: string }).listId;
}

test('a planned block wears its plan stamp, which jumps to the meal', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
	await loginFresh(page);
	const t = uniqueToken();
	const fish = await createRecipe(page, { ...loadFixture(3), title: `Fish ${t}` });
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
	const mash = await createRecipe(page, { ...loadFixture(2), title: `Mash ${t}` });
	await plan(page, { day: '2026-11-16', recipeId: fish.id });
	await plan(page, { day: '2026-11-18', recipeId: pie.id });
	await plan(page, { day: '2026-11-25', recipeId: mash.id });
	const planId = await personalPlanId(page);
	const listId = await planOnList(page, planId, '2026-11-16', '2026-11-29', `Week ${t}`);

	await page.goto(`/lists/${listId}`);
	// By department, each source line names the day; beyond this week, the date too.
	await page.getByRole('radio', { name: 'Department' }).click();
	const main = page.getByRole('main');
	await expect(main.getByText(`Wed · Pie ${t}`).first()).toBeVisible();
	await expect(main.getByText(`Wed 25 · Mash ${t}`).first()).toBeVisible();
	// By recipe, the block's stamp names the plan and the day, kind first.
	await page.getByRole('radio', { name: 'Recipe' }).click();
	await expect(main.getByRole('heading', { level: 2, name: `Pie ${t}` })).toBeVisible();
	const head = main
		.getByRole('list', { name: 'From plans' })
		.getByRole('link', { name: 'My plan' });
	await expect(head).toHaveAttribute('href', `/plans/${planId}?day=2026-11-16`);
	await main.getByRole('link', { name: 'My plan, Wednesday, November 25' }).click();
	await expect(page).toHaveURL(`/plans/${planId}?from=2026-11-23`);
	await expect(page.locator('[data-entry-id]', { hasText: `Mash ${t}` })).toBeInViewport();

	// The head's stamp, by keyboard, lands on the plan's first day, which takes
	// the focus and shows it: `toBeFocused` alone passes with no ring drawn.
	await page.goBack();
	await head.focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(`/plans/${planId}`);
	const monday = page.locator('[data-day="2026-11-16"]');
	await expect(monday).toBeFocused();
	await expect
		.poll(() =>
			monday.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle)
		)
		.not.toMatch(/^(none|false)$/);

	// Monday is gone by: a phone folds it, and the jump opens the fold.
	await page.goBack();
	await main.getByRole('link', { name: 'My plan, Monday, November 16' }).click();
	await expect(page).toHaveURL(`/plans/${planId}`);
	const card = page.locator('[data-entry-id]', { hasText: `Fish ${t}` });
	await expect(card).toBeInViewport();
	await expect(card.getByRole('link', { name: `Fish ${t}` })).toBeFocused();
});

test(
	'a list member outside the plan sees who planned it, and no way to the plan',
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		const { token, owner, guest, guestId } = await twoPeople(page);
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${token}` });
		await plan(page, { day: '2026-11-18', recipeId: pie.id });
		const listId = await planOnList(
			page,
			await personalPlanId(page),
			'2026-11-16',
			'2026-11-22',
			`W ${token}`
		);
		const invited = await page.request.post(`/api/v1/shopping-lists/${listId}/invitations`, {
			data: { userId: guestId }
		});
		expect(invited.ok()).toBe(true);

		const other = await signedInAs(browser, guest);
		try {
			await other.page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
			expect(
				(await other.page.request.post(`/api/v1/shopping-lists/${listId}/membership`)).ok()
			).toBe(true);
			await other.page.goto(`/lists/${listId}`);
			await other.page.getByRole('radio', { name: 'Recipe' }).click();
			const main = other.page.getByRole('main');
			await expect(main.getByRole('heading', { level: 2, name: `Pie ${token}` })).toBeVisible();
			// Not the plan's name ("My plan" is the owner's), and no link that would be a 404.
			await expect(main.getByText(`Planned by ${owner}`).first()).toBeVisible();
			await expect(main.getByText('My plan')).toHaveCount(0);
			await expect(main.locator('a[href^="/plans/"]')).toHaveCount(0);
			// Nor its staples: the item sheet has no "We always have it" for a plan they are not in.
			await other.page.getByRole('radio', { name: 'Department' }).click();
			const sheet = await openDialog(
				other.page,
				main.getByRole('button', { name: 'salt', exact: true }),
				'salt'
			);
			await expect(sheet.getByRole('switch')).toHaveCount(0);
		} finally {
			await other.context.close();
		}
	}
);

test("a card's list stamp lands on the meal's block, its title in view", async ({
	page,
	isMobile
}) => {
	if (isMobile) await page.setViewportSize({ width: 360, height: 780 });
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	const t = uniqueToken();
	// A block taller than the screen, below another: centered, its title went out of view.
	const breakfast = await createRecipe(page, { ...loadFixture(1), title: `Breakfast ${t}` });
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
	await plan(page, { day: '2026-11-17', recipeId: breakfast.id });
	await plan(page, { day: '2026-11-18', recipeId: pie.id });
	const planId = await personalPlanId(page);
	const name = `Jump ${t.slice(-4)}`;
	await planOnList(page, planId, '2026-11-16', '2026-11-22', name);
	await page.goto(`/plans/${planId}`);
	const card = page.locator('[data-entry-id]', { hasText: `Pie ${t}` });
	const stamp = card.getByRole('link', { name: `List ${name}` });
	await stamp.scrollIntoViewIfNeeded();
	if (isMobile) await stamp.tap();
	else await stamp.click();

	const title = page.getByRole('main').getByRole('heading', { level: 2, name: `Pie ${t}` });
	await expect(title).toBeFocused();
	// The title is on screen, without a ring of its own.
	await expect(title).toBeInViewport({ ratio: 1 });
	await expect.poll(() => title.evaluate((h) => getComputedStyle(h).outlineStyle)).toBe('none');
});

test('a meal whose list block is all bought wears a check', async ({ page, isMobile }) => {
	await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
	await loginFresh(page);
	const t = uniqueToken();
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
	await plan(page, { day: '2026-11-19', recipeId: pie.id });
	const planId = await personalPlanId(page);
	const name = `Shop ${t.slice(-3)}`;
	const listId = await planOnList(page, planId, '2026-11-16', '2026-11-22', name);
	await page.goto(`/plans/${planId}`);
	const card = page.locator('[data-entry-id]', { hasText: `Pie ${t}` });
	await expect(card.getByRole('link', { name: `List ${name}`, exact: true })).toBeVisible();

	// Everything ticked and cleared: the block leaves the list, the card keeps the link, checked.
	const list = (await (await page.request.get(`/api/v1/shopping-lists/${listId}`)).json()) as List;
	const ticked = await page.request.post(`/api/v1/shopping-lists/${listId}/items/check`, {
		data: { itemIds: list.items.map((i) => i.id), checked: true }
	});
	expect(ticked.ok(), await ticked.text()).toBe(true);
	expect((await page.request.post(`/api/v1/shopping-lists/${listId}/clear-checked`)).ok()).toBe(
		true
	);
	await page.reload();
	// A status now, not a link: the list has nothing left for this meal.
	await expect(
		card.getByRole('list', { name: 'On lists' }).getByText(`${name}, shopped`)
	).toBeVisible();
	await expect(card.getByRole('link', { name: `List ${name}`, exact: true })).toHaveCount(0);
	if (!isMobile) {
		// Under a mouse the done bar says so; a finger has no hover.
		await card.getByRole('list', { name: 'On lists' }).getByText(`${name}, shopped`).hover();
		await expect(page.getByText('All bought', { exact: true })).toBeVisible();
	}
	await page.getByRole('button', { name: `Actions for Pie ${t}` }).click();
	await expect(page.getByRole('menuitem', { name: `Open “${name}”` })).toHaveCount(0);
});

test('one meal goes on a second list from its menu', async ({ page, isMobile }) => {
	await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
	await loginFresh(page);
	const t = uniqueToken();
	// Short list names: two fit a desktop column's card whole, so the card shows them as links.
	const a = `A ${t.slice(-3)}`;
	const b = `B ${t.slice(-3)}`;
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
	await plan(page, { day: '2026-11-19', recipeId: pie.id });
	const planId = await personalPlanId(page);
	const first = await planOnList(page, planId, '2026-11-16', '2026-11-22', a);
	const made = await page.request.post('/api/v1/shopping-lists', { data: { name: b } });
	expect(made.ok(), await made.text()).toBe(true);
	const second = ((await made.json()) as { id: string }).id;
	await page.goto(`/plans/${planId}`);

	await page.getByRole('button', { name: `Actions for Pie ${t}` }).click();
	await page.getByRole('menuitem', { name: 'Put on another list…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Put on another list' });
	// Only the list it is not on yet, and where it is already.
	await expect(dialog.getByRole('button', { name: 'List', exact: true })).toHaveText(b);
	await expect(dialog.getByText(`Already on “${a}”`)).toBeVisible();
	await expect(dialog.getByRole('checkbox', { name: `Pie ${t}`, exact: true })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Put on the list' }).click();
	await expect(dialog).toBeHidden();

	// The card and the week's head show both lists, each a link: a phone's row
	// as two bars, a desktop column's card, which holds one, behind "2 lists".
	const card = page.locator('[data-entry-id]', { hasText: `Pie ${t}` });
	const entryId = (await card.getAttribute('data-entry-id'))!;
	if (isMobile) {
		// A touch screen's card has no href (`CardLink`).
		await expect(card.getByRole('link', { name: `List ${a}` })).toBeVisible();
		await expect(card.getByRole('link', { name: `List ${b}` })).toBeVisible();
	} else {
		await card.getByRole('button', { name: 'Show 2 lists' }).click();
		const lists = page.getByRole('dialog', { name: 'On lists' });
		await expect(lists.getByRole('link', { name: `List ${a}` })).toHaveAttribute(
			'href',
			`/lists/${first}?entry=${entryId}`
		);
		await expect(lists.getByRole('link', { name: `List ${b}` })).toBeVisible();
		await page.keyboard.press('Escape');
	}
	await expect(
		page.getByRole('list', { name: 'Lists of this plan' }).getByRole('link', { name: /^List B / })
	).toBeVisible();
	for (const id of [first, second]) {
		const list = (await (await page.request.get(`/api/v1/shopping-lists/${id}`)).json()) as List;
		expect(list.entries.map((e) => e.title)).toEqual([`Pie ${t}`]);
	}

	// Both lists name the plan the meal came from.
	await page.goto(`/lists/${second}`);
	await page.getByRole('radio', { name: 'Recipe' }).click();
	await expect(
		page.getByRole('main').getByRole('link', { name: 'My plan, Thursday, November 19' })
	).toBeVisible();
	// The reader's own view from here on is by department.
	await page.getByRole('radio', { name: 'Department' }).click();
	// The menu leads to each list.
	await page.goto(`/plans/${planId}`);
	await page.getByRole('button', { name: `Actions for Pie ${t}` }).click();
	await page.getByRole('menuitem', { name: `Open “${a}”` }).click();
	// The list opens at the meal's block, by recipe, its heading focused.
	await expect(page).toHaveURL(`/lists/${first}`);
	await expect(page.getByRole('radio', { name: 'Recipe' })).toBeChecked();
	await expect(
		page.getByRole('main').getByRole('heading', { level: 2, name: `Pie ${t}` })
	).toBeFocused();
	// The recipe view was for that visit: the next list is by department again.
	await page.goBack();
	await page
		.getByRole('list', { name: 'Lists of this plan' })
		.getByRole('link', { name: /^List B / })
		.click();
	await expect(page).toHaveURL(`/lists/${second}`);
	await expect(page.getByRole('radio', { name: 'Department' })).toBeChecked();
});

/** The staple names of one plan, by key. */
async function stapleKeys(page: Page, planId: string) {
	const got = await page.request.get(`/api/v1/meal-plans/${planId}/staples`);
	expect(got.ok()).toBe(true);
	return ((await got.json()) as { staples: { nameKey: string }[] }).staples.map((s) => s.nameKey);
}

test(
	"a list item's staple acts on the plans its recipes came from, no other",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		const own = await personalPlanId(page);
		const made = await page.request.post('/api/v1/meal-plans', { data: { name: `Home ${t}` } });
		const home = ((await made.json()) as { id: string }).id;
		for (const id of [own, home]) {
			const entry = await page.request.post(`/api/v1/meal-plans/${id}/entries`, {
				data: { day: '2026-11-19', recipeId: pie.id }
			});
			expect(entry.ok()).toBe(true);
		}
		const listId = await planOnList(page, home, '2026-11-16', '2026-11-22', `L ${t}`);
		const typed = await page.request.post(`/api/v1/shopping-lists/${listId}/items`, {
			data: { text: 'tahini' }
		});
		expect(typed.ok()).toBe(true);

		await page.goto(`/lists/${listId}`);
		const row = (name: string) => page.getByRole('main').getByRole('button', { name, exact: true });
		let sheet = await openDialog(page, row('salt'), 'salt');
		await expect(sheet.getByText(`We always have it · Home ${t}`)).toBeVisible();
		const always = sheet.getByRole('switch', { name: `We always have salt in Home ${t}` });
		await expect(always).not.toBeChecked();
		await always.click();
		await expect(always).toBeChecked();
		await expect.poll(() => stapleKeys(page, home)).toEqual(['salt']);
		// The reader's other plan, which holds the same recipe, is left alone.
		expect(await stapleKeys(page, own)).toEqual([]);
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();

		// A name typed in comes from no plan: no switch, and no gap where it was.
		sheet = await openDialog(page, row('tahini'), 'tahini');
		await expect(sheet.getByRole('switch')).toHaveCount(0);
		await expect(sheet.getByText('We always have it')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();

		// From two plans, the switch names both, is on only when both have it, and sets both.
		const range = 'from=2026-11-16&to=2026-11-22';
		const preview = (await (
			await page.request.get(`/api/v1/meal-plans/${own}/shopping-preview?${range}&tray=false`)
		).json()) as {
			entries: { entryId: string; ingredients: { group: number; index: number }[] }[];
		};
		const second = await page.request.post(`/api/v1/meal-plans/${own}/shopping?${range}`, {
			data: {
				listId,
				picks: preview.entries.map((e) => ({
					entryId: e.entryId,
					ingredients: e.ingredients.map(({ group, index }) => ({ group, index }))
				}))
			}
		});
		expect(second.ok(), await second.text()).toBe(true);
		await page.reload();
		sheet = await openDialog(page, row('salt'), 'salt');
		// One switch per plan, each for its own: Home has salt, My plan not yet.
		const mine = sheet.getByRole('switch', { name: 'We always have salt in My plan' });
		await expect(sheet.getByRole('switch')).toHaveCount(2);
		await expect(always).toBeChecked();
		await expect(mine).not.toBeChecked();
		await always.click();
		await expect(always).not.toBeChecked();
		await expect.poll(() => stapleKeys(page, home)).toEqual([]);
		expect(await stapleKeys(page, own)).toEqual([]);
		await mine.click();
		await expect(mine).toBeChecked();
		await expect.poll(() => stapleKeys(page, own)).toEqual(['salt']);
		expect(await stapleKeys(page, home)).toEqual([]);
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
		// The recipe view offers the same plans for the name as the department view.
		await page.getByRole('radio', { name: 'Recipe' }).click();
		sheet = await openDialog(page, row('salt').first(), 'salt');
		await expect(sheet.getByRole('switch')).toHaveCount(2);
		await expect(mine).toBeChecked();
		await page.keyboard.press('Escape');

		// A recipe's own "Add to shopping list" belongs to no plan: no house, salt picked.
		await page.goto(`/recipes/${pie.slug}`);
		const basket = await openDialog(
			page,
			page.getByRole('button', { name: 'Add to shopping list' }),
			'Add to shopping list'
		);
		await expect(basket.getByRole('checkbox', { name: 'salt', exact: true }).first()).toBeChecked();
		await expect(basket.getByRole('button', { name: /^We always have/ })).toHaveCount(0);
		await expect(basket.getByText('We always have it')).toHaveCount(0);
	}
);

test('a plan shows its staples and takes one off', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
	await loginFresh(page);
	const t = uniqueToken();
	const pie = await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
	await plan(page, { day: '2026-11-19', recipeId: pie.id });
	const own = await personalPlanId(page);
	for (const name of ['salt', 'pepper']) {
		const put = await page.request.put(`/api/v1/meal-plans/${own}/staples`, {
			data: { name, staple: true }
		});
		expect(put.ok()).toBe(true);
	}
	await openOwn(page);

	await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'We always have it' }).click();
	const sheet = page.getByRole('dialog', { name: 'We always have it' });
	await expect(sheet.getByRole('listitem')).toHaveText(['pepper', 'salt']);
	// How else they get here stays said beside the list, not only when it is empty.
	await expect(sheet.getByText('You can also mark ingredients with the house')).toBeVisible();
	await sheet.getByRole('button', { name: 'Remove salt' }).click();
	await expect(sheet.getByRole('listitem')).toHaveText(['pepper']);
	// The keyboard stays in the list.
	await expect(sheet.getByRole('button', { name: 'Remove pepper' })).toBeFocused();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(sheet.getByRole('listitem')).toHaveText(['pepper', 'salt']);
	await sheet.getByRole('button', { name: 'Remove salt' }).click();
	await sheet.getByRole('button', { name: 'Remove pepper' }).click();
	await expect(sheet.getByRole('listitem')).toHaveCount(0);
	await expect(sheet.getByRole('button', { name: 'Done' })).toBeFocused();
	// A real tap: while the sheet is open a phone shows the removal toasts at
	// the top, clear of Done.
	await sheet.getByRole('button', { name: 'Done' }).click();
	await expect(sheet).toBeHidden();

	// Taken off, salt is picked again.
	const dialog = await openDialog(page, toListButton(page), 'Put on the list');
	await dialog.getByRole('button', { name: `Ingredients of Pie ${t}` }).click();
	await expect(dialog.getByRole('checkbox', { name: 'salt', exact: true }).first()).toBeChecked();
});

test(
	'a plan adds a staple from the ingredient search, folded until asked',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		await createRecipe(page, { ...loadFixture(0), title: `Pie ${t}` });
		// A longer name starting the same, so the search offers more than salt.
		const pie = loadFixture(0);
		await createRecipe(page, {
			...pie,
			title: `Soup ${t}`,
			ingredientGroups: pie.ingredientGroups.map((g) => ({
				...g,
				ingredients: g.ingredients.map((i) => ({
					...i,
					name: i.name.replace(/^salt$/, 'salt to taste')
				}))
			}))
		});
		const own = await personalPlanId(page);
		await openOwn(page);

		await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
		await page.getByRole('menuitem', { name: 'We always have it' }).click();
		const sheet = page.getByRole('dialog', { name: 'We always have it' });
		await expect(sheet.getByText('You can also mark ingredients with the house')).toBeVisible();
		// Folded on opening: the sheet looks as it always did, with one way to add.
		await expect(sheet.getByRole('combobox')).toHaveCount(0);
		await sheet.getByRole('button', { name: 'Add ingredient' }).click();
		const field = sheet.getByRole('combobox', { name: 'Search ingredients' });
		await expect(field).toBeFocused();

		// A name in use: Enter takes it, and the field is ready for the next.
		await field.fill('salt');
		await expect(sheet.getByRole('option', { name: 'salt', exact: true })).toBeVisible();
		await field.press('Enter');
		await expect(sheet.getByRole('listitem')).toHaveText(['salt']);
		await expect(field).toHaveValue('');
		await expect(field).toBeFocused();
		// The same key again is shown as in already, never added twice.
		await field.fill('Salt');
		await expect(sheet.getByRole('option', { name: /salt.*Already in/ })).toBeVisible();
		// Enter on it says so, never takes "salt to taste" instead.
		await field.press('Enter');
		await expect(sheet.getByText('salt is already in')).toBeAttached();
		await expect(sheet.getByRole('listitem')).toHaveText(['salt']);
		// A name nobody uses yet goes in as typed.
		const sumac = `Sumac ${t}`;
		await field.fill(sumac);
		await sheet.getByRole('option', { name: `Add “${sumac}”` }).click();
		await expect(sheet.getByRole('listitem')).toHaveText(['salt', sumac]);
		await expect.poll(() => stapleKeys(page, own)).toHaveLength(2);
		// Taking one off while searching keeps the field focused (a phone keeps its keyboard).
		await sheet.getByRole('button', { name: `Remove ${sumac}` }).click();
		await expect(sheet.getByRole('listitem')).toHaveText(['salt']);
		await expect(field).toBeFocused();

		// Escape folds the search first, from its close button too; the sheet stays.
		await sheet.getByRole('button', { name: 'Close search' }).focus();
		await page.keyboard.press('Escape');
		await expect(sheet.getByRole('combobox')).toHaveCount(0);
		await expect(sheet.getByRole('button', { name: 'Add ingredient' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
	}
);

test(
	'on a phone, the keyboard leaves the search and its names in view',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		// Three names of its own, so the rows under the field are the same in any run.
		const t = uniqueToken().toLowerCase();
		const base = loadFixture(0);
		await createRecipe(page, {
			...base,
			title: `Pie ${t}`,
			ingredientGroups: [
				{
					name: null,
					ingredients: ['one', 'two', 'three'].map((n) => ({
						quantity: 1,
						unit: null,
						name: `zq${t} ${n}`,
						note: null
					}))
				}
			],
			steps: [{ text: 'Mix.', references: [], times: [] }]
		});
		const own = await personalPlanId(page);
		for (const name of ['salt', 'pepper', 'oil', 'flour', 'sugar']) {
			const put = await page.request.put(`/api/v1/meal-plans/${own}/staples`, {
				data: { name, staple: true }
			});
			expect(put.ok()).toBe(true);
		}
		for (const width of [320, 390]) {
			await page.setViewportSize({ width, height: 700 });
			await openOwn(page);
			await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
			await page.getByRole('menuitem', { name: 'We always have it' }).click();
			const sheet = page.getByRole('dialog', { name: 'We always have it' });
			await sheet.getByRole('button', { name: 'Add ingredient' }).click();
			const field = sheet.getByRole('combobox', { name: 'Search ingredients' });
			await expect(field).toBeFocused();
			// A phone's keyboard comes up after the tap and takes its height from the view.
			await keyboard(page, width, true);
			// Three names in use, the typed text last.
			await field.fill(`zq${t}`);
			await expect(sheet.getByRole('option')).toHaveCount(4);
			const typed = sheet.getByRole('option', { name: `Add “zq${t}”` });
			await expect(typed).toBeVisible();
			await expect
				.poll(async () => {
					const box = await typed.boundingBox();
					const view = await page.evaluate(() => window.visualViewport?.height ?? innerHeight);
					return !!box && box.y >= 0 && box.y + box.height <= view;
				})
				.toBe(true);
			// More keys: the field and the sheet's top stay where they are.
			await typeStill(sheet, field, [
				['x', 1],
				['Backspace', 4],
				['x', 1],
				['Backspace', 4]
			]);
			await page.keyboard.press('Escape');
			await page.keyboard.press('Escape');
			await expect(sheet).toBeHidden();
		}
	}
);

// The box holds its height while names change under quick keys
// (`settle-height.test.ts`) and glides while it does (the `motion`
// project); here it follows each answer once that rests.
test(
	'the staples search box follows the names once they rest',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await loginFresh(page);
		// Six names of their own, the search's cap: "x" after them matches none.
		const t = uniqueToken().toLowerCase();
		await createRecipe(page, {
			...loadFixture(0),
			title: `Pie ${t}`,
			ingredientGroups: [
				{
					name: null,
					ingredients: ['one', 'two', 'three', 'four', 'five', 'six'].map((n) => ({
						quantity: 1,
						unit: null,
						name: `zq${t} ${n}`,
						note: null
					}))
				}
			],
			steps: [{ text: 'Mix.', references: [], times: [] }]
		});
		await openOwn(page);
		await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
		await page.getByRole('menuitem', { name: 'We always have it' }).click();
		const sheet = page.getByRole('dialog', { name: 'We always have it' });
		await sheet.getByRole('button', { name: 'Add ingredient' }).click();
		const field = sheet.getByRole('combobox', { name: 'Search ingredients' });
		await field.fill(`zq${t}`);
		const options = sheet.getByRole('option');
		await expect(options).toHaveCount(7);
		const box = sheet.locator('#staple-options').locator('..');
		await expect.poll(async () => (await box.boundingBox())?.height).toBeGreaterThan(300);
		const full = (await box.boundingBox())!.height;

		await field.press('x');
		await expect(options).toHaveCount(1);
		await expect.poll(async () => (await box.boundingBox())!.height).toBeLessThan(full / 2);
		// An empty field waits for nothing: the box lets go of the rows.
		await field.fill('');
		await expect(options).toHaveCount(0);
		await expect.poll(async () => (await box.boundingBox())!.height).toBeLessThan(10);
	}
);

/**
 * A phone's soft keyboard comes up (or goes) and takes its height from the
 * view; returns once the page has had the resize, so a keyboard put away
 * right after is a second resize, never the same one.
 */
async function keyboard(page: Page, width: number, up: boolean) {
	await page.setViewportSize({ width, height: up ? 380 : 700 });
	await frames(page);
}

/**
 * Types `keys` one by one, each once the answer to the one before is in (the
 * options then, where the count is known). The page itself records, on every
 * frame, how far the field's top and the sheet's top stray from where they
 * stood: a jump that heals before a poll samples it is still seen, and a slow
 * runner only paints fewer frames.
 */
async function typeStill(sheet: Locator, field: Locator, keys: [string, number?][]) {
	const watch = await sheet.evaluateHandle(
		(sheetEl, fieldEl) => {
			const tops = () => [
				fieldEl!.getBoundingClientRect().top,
				sheetEl.getBoundingClientRect().top
			];
			const start = tops();
			const record = { most: 0, frame: 0 };
			const look = () => {
				tops().forEach((v, i) => (record.most = Math.max(record.most, Math.abs(v - start[i]))));
				record.frame = requestAnimationFrame(look);
			};
			look();
			return record;
		},
		await field.elementHandle()
	);
	for (const [key, count] of keys) {
		await field.press(key);
		await expect(sheet.getByRole('listbox')).toHaveAttribute('aria-busy', 'false');
		if (count !== undefined) await expect(sheet.getByRole('option')).toHaveCount(count);
	}
	await frames(sheet.page());
	const most = await watch.evaluate((record) => {
		cancelAnimationFrame(record.frame);
		return record.most;
	});
	expect(most, 'the field and the sheet never moved while typing').toBeLessThanOrEqual(2);
}

test(
	'on a phone, the add sheet heads with its field while typing, the day on a chip',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-18T10:00:00'));
		await loginFresh(page);
		const t = uniqueToken();
		for (const n of ['one', 'two', 'three', 'four'])
			await createRecipe(page, { ...loadFixture(0), title: `Zq${t} ${n}` });
		// The narrowest phone: 390px takes no other branch.
		const width = 320;
		await page.setViewportSize({ width, height: 700 });
		await openOwn(page);
		const sheet = await openDialog(page, emptyWeekAdd(page), 'Plan a meal');
		await sheet.getByRole('radio', { name: 'Thursday, November 19' }).click();
		const field = sheet.getByRole('combobox', { name: 'Recipe or note' });
		// The title and the chips fold inside one clipping box (8px: its ring padding, in no flow).
		const folding = sheet.getByRole('heading', { name: 'Plan a meal' }).locator('..');
		const height = async () => (await folding.boundingBox())?.height ?? 0;
		await field.click();
		await keyboard(page, width, true);
		await field.fill(`Zq${t}`);
		await expect(sheet.getByRole('option')).toHaveCount(5);
		const chip = sheet.getByRole('button', { name: 'Change the day: Thu 19' });
		await expect(chip).toBeVisible();
		// Title and chips folded away; the field and three rows above the keyboard.
		await expect.poll(height).toBeLessThan(9);
		const inView = async (target: Locator) => {
			const box = await target.boundingBox();
			const view = await page.evaluate(() => window.visualViewport?.height ?? innerHeight);
			return !!box && box.y >= 0 && box.y + box.height <= view;
		};
		await expect.poll(() => inView(field)).toBe(true);
		for (const i of [0, 1, 2])
			await expect.poll(() => inView(sheet.getByRole('option').nth(i))).toBe(true);
		// The chip puts the keyboard away and brings the chips back, on the picked day.
		await chip.click();
		await keyboard(page, width, false);
		const thursday = sheet.getByRole('radio', { name: 'Thursday, November 19' });
		await expect(thursday).toBeFocused();
		await expect.poll(height).toBeGreaterThan(100);
		await expect(chip).toBeHidden();

		// The keyboard put away without a blur (Android's back): the sheet takes the focus, the top comes back.
		await field.click();
		await keyboard(page, width, true);
		await expect.poll(height).toBeLessThan(9);
		await keyboard(page, width, false);
		await expect(sheet).toBeFocused();
		await expect.poll(height).toBeGreaterThan(100);

		// Typing, neither the field nor the sheet's top moves, whatever the rows do.
		await field.click();
		await keyboard(page, width, true);
		await expect.poll(height).toBeLessThan(9);
		await field.fill('');
		await expect(sheet.getByRole('listbox')).toHaveAttribute('aria-busy', 'false');
		// Typed out to this test's own token, then one letter past it: other
		// tests' titles carry random tokens, so only that matches nothing.
		await typeStill(sheet, field, [
			['Z'],
			['q'],
			...[...t].map((key): [string] => [key]),
			['x', 1],
			['Backspace', 5]
		]);
		// A tap on a row while folded lands: nothing unfolds under the finger.
		const third = sheet.getByRole('option').nth(2);
		const title = (await third.locator('span').last().textContent())!.trim();
		const planned = day(page, 'Thursday, November 19').getByRole('link', { name: title });
		const before = await planned.count();
		await third.tap();
		await expect(sheet).toBeHidden();
		await keyboard(page, width, false);
		await expect(planned).toHaveCount(before + 1);
	}
);

test(
	'a narrow desktop window keeps the add sheet whole while typing',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await loginFresh(page);
		await page.setViewportSize({ width: 390, height: 700 });
		await openOwn(page);
		const sheet = await openDialog(page, emptyWeekAdd(page), 'Plan a meal');
		const field = sheet.getByRole('combobox', { name: 'Recipe or note' });
		await field.click();
		await field.fill('Pizza');
		await expect(sheet.getByRole('heading', { name: 'Plan a meal' })).toBeInViewport();
		await expect(sheet.getByRole('radio', { name: 'Someday' })).toBeInViewport();
		await expect(sheet.getByRole('button', { name: /^Change the day/ })).toHaveCount(0);
	}
);

test('creates and replaces the calendar link', async ({ page }) => {
	// The feed holds the last 365 days by the server's real date and every
	// day after: a meal the day after this far-off instant never drops out.
	const now = new Date('2099-11-18T10:00:00Z');
	await page.clock.setFixedTime(now);
	await loginFresh(page);
	const t = uniqueToken();
	const tomorrow = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
	await plan(page, { day: tomorrow, title: `Curry ${t}` });
	await page
		.context()
		.grantPermissions(['clipboard-read', 'clipboard-write'])
		.catch(() => {});
	await openOwn(page);

	const open = async () => {
		await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
		await page.getByRole('menuitem', { name: 'Subscribe in calendar' }).click();
		const dialog = page.getByRole('dialog', { name: 'Subscribe in calendar' });
		await expect(dialog).toBeVisible();
		return dialog;
	};
	let dialog = await open();
	await dialog.getByRole('button', { name: 'Create link' }).click();
	const field = dialog.getByRole('textbox', { name: 'Your calendar link' });
	const first = await field.inputValue();
	expect(first).toMatch(/^http:\/\/[^/]+\/calendar\/[\w-]+\.ics$/);
	// Focus lands on Copy, and the copy says so.
	const copy = dialog.getByRole('button', { name: 'Copy' });
	await expect(copy).toBeFocused();
	await copy.click();
	await expect(page.getByText('Calendar link copied')).toBeVisible();
	const feed = await page.request.get(first);
	expect(feed.status()).toBe(200);
	expect(feed.headers()['content-type']).toContain('text/calendar');
	expect(await feed.text()).toContain(`SUMMARY:Curry ${t}`);
	await dialog.getByRole('button', { name: 'Done' }).last().click();
	await expect(dialog).toBeHidden();

	// Opened again: the link is not shown again, the subscription is.
	dialog = await open();
	await expect(dialog.getByText(/^Link active since /)).toBeVisible();
	await expect(dialog.getByRole('textbox')).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Make a new link' }).click();
	const confirm = page.getByRole('dialog', { name: 'Make a new link?' });
	await expect(confirm).toBeVisible();
	// The confirmation's dim covers the dialog below it: its buttons take no
	// tap, the sheet's on the phone included.
	const covered = () =>
		dialog.getByRole('button', { name: 'End subscription' }).evaluate((button) => {
			const box = button.getBoundingClientRect();
			return !button.contains(
				document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
			);
		});
	await expect.poll(covered).toBe(true);
	await confirm.getByRole('button', { name: 'Make a new link' }).click();
	const second = await dialog.getByRole('textbox', { name: 'Your calendar link' }).inputValue();
	expect(second).not.toBe(first);
	expect((await page.request.get(first)).status()).toBe(404);
	expect((await page.request.get(second)).status()).toBe(200);

	// Ended: the link is gone and the dialog offers a new one.
	await dialog.getByRole('button', { name: 'End subscription' }).click();
	await page
		.getByRole('dialog', { name: 'End the subscription?' })
		.getByRole('button', { name: 'End subscription' })
		.click();
	await expect(page.getByText('Subscription ended')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Create link' })).toBeFocused();
	expect((await page.request.get(second)).status()).toBe(404);
});

// A recipe's plan date: the row in its facts card and the overview behind it.

/** The recipe page's plan row, named by what it opens. */
const planRow = (page: Page) => page.getByRole('button', { name: 'Show all plan dates' });

/** Opens a recipe page once its plan dates have been asked for. */
async function openWithDates(page: Page, slug: string) {
	const dates = page.waitForResponse((r) => r.url().includes('/api/v1/meal-plans/dates'));
	await page.goto(`/recipes/${slug}`);
	expect((await dates).ok()).toBe(true);
}

test(
	'a recipe shows its next plan date and opens all dates',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const title = `Dates ${uniqueToken()}`;
		const recipe = await createRecipe(page, { ...loadFixture(1), title });
		await plan(page, { day: '2026-11-18', recipeId: recipe.id });
		await plan(page, { day: '2026-11-10', recipeId: recipe.id });
		const planId = await personalPlanId(page);
		await openWithDates(page, recipe.slug);

		const row = planRow(page);
		await expect(row).toContainText('My plan');
		await expect(row).toContainText('Planned · in 2 days');
		await row.click();
		const overview = page.getByRole('dialog', { name: 'On the table' });
		await expect(overview.getByRole('heading', { name: 'On the table' })).toBeVisible();
		await expect(overview.getByRole('list')).toHaveCount(2);
		await expect(page.getByText('2× in your plans')).toBeVisible();
		await expect(page.getByText('Coming up', { exact: true })).toBeVisible();
		await expect(page.getByText('Before', { exact: true })).toBeVisible();
		await expect(page.getByRole('link', { name: 'Hide on recipes' })).toHaveAttribute(
			'href',
			'/settings?show=plan-dates'
		);

		// The jump names the meal; the plan page takes it out of the address once there.
		const jump = page.getByRole('link', { name: /Wed Nov 18/ });
		await expect(jump).toHaveAttribute(
			'href',
			new RegExp(`^/plans/${planId}\\?day=2026-11-18&entry=`)
		);
		await jump.click();
		await expect(page).toHaveURL(new RegExp(`/plans/${planId}`));
		await expect(
			day(page, 'Wednesday, November 18').locator('[data-entry-id]', { hasText: title })
		).toBeInViewport();
	}
);

// The plan row comes with the page, not after it: arriving late it grew the
// head, and the desktop photo stretching with it, under the glide from the
// card, which then snapped to the new size at its end.
test(
	'the cover glides in at its final size while plan dates are slow',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const token = uniqueToken();
		const recipe = await createRecipe(page, {
			...loadFixture(1),
			title: `Glide ${token}`,
			tags: [token]
		});
		await uploadImage(page, recipe.id, tinyPng([200, 120, 40], 400, 300));
		await plan(page, { day: '2026-11-18', recipeId: recipe.id });
		// The dates answer only once the test has seen the page wait for them.
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route('**/api/v1/meal-plans/dates**', async (route) => {
			await held;
			await route.continue();
		});

		await page.goto(`/?tags=${token}`);
		await expect(cards(page)).toHaveCount(1);
		// Whether the plan row was there when the detail cover came.
		await page.evaluate(() => {
			const seen = { cover: false, row: false };
			Object.assign(window, { seen });
			const look = () => {
				if (seen.cover) return;
				if (!document.querySelector('[data-recipe-cover] button[data-cover]')) return;
				seen.cover = true;
				seen.row = [...document.querySelectorAll('button')].some((b) =>
					b.textContent?.includes('Show all plan dates')
				);
			};
			new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
		});
		const asked = page.waitForRequest('**/api/v1/meal-plans/dates**');
		await cards(page).click();
		await asked;
		await frames(page);
		// Still on the overview: the recipe waits for its dates.
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { seen: object }).seen))
			.toEqual({
				cover: false,
				row: false
			});
		release();
		await expect(page).toHaveURL(/\/recipes\//);
		await expect(planRow(page)).toBeVisible();
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { seen: object }).seen))
			.toEqual({
				cover: true,
				row: true
			});
	}
);

// A weekly dish fills the overview past the screen: the popover (and the
// phone's sheet) scrolls inside the viewport, under the wheel and the keyboard.
test('a long overview scrolls to its last row', async ({ page }, testInfo) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	if (!isPhone(testInfo)) await page.setViewportSize({ width: 1280, height: 800 });
	await loginFresh(page);
	const recipe = await createRecipe(page, { ...loadFixture(1), title: `Weekly ${uniqueToken()}` });
	const planId = await personalPlanId(page);
	for (let i = 0; i < 40; i++) {
		const day = new Date(Date.UTC(2026, 10, 17 + i)).toISOString().slice(0, 10);
		const made = await page.request.post(`/api/v1/meal-plans/${planId}/entries`, {
			data: { day, recipeId: recipe.id }
		});
		expect(made.ok(), await made.text()).toBe(true);
	}
	await openWithDates(page, recipe.slug);
	const overview = page.getByRole('dialog', { name: 'On the table' });
	const rows = overview.getByRole('list').getByRole('link');
	const last = rows.last();
	const height = page.viewportSize()!.height;

	await planRow(page).click();
	await expect(rows).toHaveCount(40);
	// The sheet slides up first; wait for it to stand still on the screen.
	await expect
		.poll(async () => {
			const box = (await overview.boundingBox())!;
			return box.y + box.height;
		})
		.toBeLessThanOrEqual(height + 0.5);
	await expect(last).not.toBeInViewport();
	await rows.first().hover();
	await page.mouse.wheel(0, 4000);
	await expect(last).toBeInViewport();

	await page.keyboard.press('Escape');
	await expect(overview).toHaveCount(0);
	await planRow(page).click();
	await rows.first().focus();
	for (let i = 1; i < 40; i++) await page.keyboard.press('Tab');
	await expect(last).toBeFocused();
	await expect(last).toBeInViewport();
	await page.keyboard.press('Tab');
	await expect(overview.getByRole('link', { name: 'Hide on recipes' })).toBeInViewport();
});

// An open popover never holds the recipe still: a wheel over it scrolls the
// page once its own list has nothing left to scroll, or has nothing at all.
test('the recipe scrolls under an open overview', { tag: '@desktop-only' }, async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await page.setViewportSize({ width: 1280, height: 800 });
	await loginFresh(page);
	const recipe = await createRecipe(page, {
		...loadFixture(1),
		title: `Scroll ${uniqueToken()}`
	});
	await plan(page, { day: '2026-11-18', recipeId: recipe.id });
	await openWithDates(page, recipe.slug);
	await planRow(page).click();
	const overview = page.getByRole('dialog', { name: 'On the table' });
	await expect(overview).toBeVisible();
	await overview.hover();
	await page.mouse.wheel(0, 300);
	await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
});

// Every row of the overview says it leads somewhere: a highlight under the
// pointer and the keyboard. "Hide on recipes" lands on its switch, in view
// and focused, and leaves no parameter behind.
test('the overview rows read as links and the hide link lands on the setting', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
	await loginFresh(page);
	const recipe = await createRecipe(page, { ...loadFixture(1), title: `Cue ${uniqueToken()}` });
	await plan(page, { day: '2026-11-18', recipeId: recipe.id });
	await plan(page, { day: '2026-11-10', recipeId: recipe.id });
	await openWithDates(page, recipe.slug);
	await planRow(page).click();
	const overview = page.getByRole('dialog', { name: 'On the table' });
	const rows = overview.getByRole('listitem').getByRole('link');
	await expect(rows).toHaveCount(2);

	const row = rows.first();
	const ground = () => row.evaluate((el) => getComputedStyle(el).backgroundColor);
	const idle = await ground();
	if (!phone(page)) {
		await row.hover();
		await expect.poll(ground).not.toBe(idle);
		await page.mouse.move(0, 0);
		await expect.poll(ground).toBe(idle);
	}
	// The keyboard lights the row it is on.
	await rows.last().focus();
	await page.keyboard.press('Shift+Tab');
	await expect(row).toBeFocused();
	await expect.poll(ground).not.toBe(idle);

	await overview.getByRole('link', { name: 'Hide on recipes' }).click();
	await expect(page).toHaveURL('/settings');
	const toggle = page.getByRole('switch', { name: 'Plan dates on recipes' });
	await expect(toggle).toBeFocused();
	await expect(toggle).toBeInViewport();
});

// At 360px the row keeps a long name to one line inside the card, and the
// overview still fits a shorter one in full.
test(
	'a plan name fits the row and the overview at 360px',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 780 });
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const recipe = await createRecipe(page, { ...loadFixture(1), title: `Long ${uniqueToken()}` });
		const long = 'Holidays in Ticino with everyone and the neighbors';
		const name = 'Ferien im Tessin mit allen';
		const longId = await namedPlan(page, long);
		const id = await namedPlan(page, name);
		for (const [plan, day] of [
			[longId, '2026-12-04'],
			[id, '2026-12-18'],
			[id, '2026-09-26']
		]) {
			const made = await page.request.post(`/api/v1/meal-plans/${plan}/entries`, {
				data: { day, recipeId: recipe.id }
			});
			expect(made.ok(), await made.text()).toBe(true);
		}
		await openWithDates(page, recipe.slug);

		const label = planRow(page).getByText(long);
		await expect(label).toBeVisible();
		await expect
			.poll(() =>
				label.evaluate(
					(el) => el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight)
				)
			)
			.toBe(true);
		// The row stays inside the card.
		await expect
			.poll(async () => {
				const card = (await page.getByTestId('recipe-facts').boundingBox())!;
				const box = (await planRow(page).boundingBox())!;
				return box.x + box.width <= card.x + card.width + 0.5;
			})
			.toBe(true);

		await planRow(page).click();
		// The phone's sheet is named by its title, as the popover is.
		await expect(page.getByRole('dialog', { name: 'On the table' })).toBeVisible();
		const names = page.locator('[data-plan-name]', { hasText: name });
		await expect(names).toHaveCount(2);
		for (const label of await names.all())
			await expect.poll(() => label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	}
);

// Below 840px the head is one column: the facts card and its plan row take
// its width and stay on the page.
test(
	'the facts card and its plan row fit the page on a tablet',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const recipe = await createRecipe(page, {
			...loadFixture(1),
			title: `Tablet ${uniqueToken()}`
		});
		await plan(page, { day: '2026-11-18', recipeId: recipe.id });
		for (const width of [768, 820]) {
			await page.setViewportSize({ width, height: 900 });
			await openWithDates(page, recipe.slug);
			await expect(planRow(page)).toBeVisible();
			// Each part of the card spans the head column, and the page does not scroll sideways.
			await expect
				.poll(
					() =>
						page.getByTestId('recipe-facts').evaluate((card, width) => {
							const column = card.closest('[data-head-column]')!.getBoundingClientRect();
							const parts = [...card.children].map((c) => c.getBoundingClientRect());
							return (
								parts.length === 2 &&
								parts.every(
									(r) =>
										Math.abs(r.left - column.left) <= 0.5 && Math.abs(r.right - column.right) <= 0.5
								) &&
								document.documentElement.scrollWidth <= width
							);
						}, width),
					{ message: `${width}px` }
				)
				.toBe(true);
		}
	}
);

test(
	'a recipe page left open moves its plan date on at midnight',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.install({ time: new Date('2026-11-16T23:58:00') });
		await loginFresh(page);
		const t = uniqueToken();
		// A date gone by shows as the last one (which ones: `recipe-dates.test.ts`).
		const recent = await createRecipe(page, { ...loadFixture(2), title: `Recent ${t}` });
		await plan(page, { day: '2026-11-10', recipeId: recent.id });
		await openWithDates(page, recent.slug);
		await expect(planRow(page)).toContainText('Last · 6 days ago');
		const recipe = await createRecipe(page, { ...loadFixture(1), title: `Night ${t}` });
		await plan(page, { day: '2026-11-17', recipeId: recipe.id });
		await openWithDates(page, recipe.slug);
		await expect(planRow(page)).toContainText('Planned · tomorrow');
		const reload = page.waitForResponse((r) => r.url().includes('/api/v1/meal-plans/dates'));
		await page.clock.fastForward('05:00');
		expect((await reload).ok()).toBe(true);
		await expect(planRow(page)).toContainText('Today');
		await expect(planRow(page)).not.toContainText('Planned');
	}
);

test(
	'with plan dates off a recipe page asks for none',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const recipe = await createRecipe(page, { ...loadFixture(1), title: `Off ${uniqueToken()}` });
		await plan(page, { day: '2026-11-18', recipeId: recipe.id });
		const off = await page.request.patch('/api/v1/auth/me/profile', {
			data: { showPlanDates: false }
		});
		expect(off.ok(), await off.text()).toBe(true);

		const asked: string[] = [];
		page.on('request', (r) => {
			if (r.url().includes('/meal-plans/dates')) asked.push(r.url());
		});
		await page.goto(`/recipes/${recipe.slug}`);
		await expect(page.getByTestId('recipe-facts')).toBeVisible();
		await frames(page);
		expect(asked).toEqual([]);
		await expect(planRow(page)).toHaveCount(0);
	}
);

test(
	'planning from the recipe page shows the new date',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
		await loginFresh(page);
		const recipe = await createRecipe(page, { ...loadFixture(1), title: `New ${uniqueToken()}` });
		await openWithDates(page, recipe.slug);
		await expect(planRow(page)).toHaveCount(0);

		const dialog = await openDialog(
			page,
			page.getByRole('button', { name: 'Add to plan' }),
			'Add to plan'
		);
		await dialog.getByRole('radio', { name: 'Tuesday, November 17' }).check();
		await dialog.getByRole('button', { name: 'Add to plan' }).click();
		await expect(dialog).toBeHidden();
		await expect(planRow(page)).toContainText('Planned · tomorrow');
	}
);
