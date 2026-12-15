import { devices, expect, test, type Locator, type Page } from '@playwright/test';
import {
	cards,
	columnCount,
	createRecipe,
	createUser,
	frames,
	fixtureCount,
	loadFixture,
	login,
	loginFresh,
	near,
	openImport,
	personalPlanId,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';

// Motion on (the `motion` project): the paths most people run, and the
// motion the product promises. A test here asserts the animation the page
// declares - it starts where the element was and runs for a while - then
// awaits its `finished` and checks where things came to rest. Never painted
// frames, never a paused clock (a Svelte transition would wait on it).

// A Pixel's context; the browser stays the project's (a describe cannot change it).
const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
const phone = { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch };

/** A rectangle in the viewport. */
type Rect = { x: number; y: number; width: number; height: number };
/** One animation of a view transition, as `ready` found it. */
type Picture = { pseudo: string; first: Rect | null; duration: number; zIndex: string };
/** One view transition: what was named as it started, and its animations once ready. */
type Glide = {
	named: { name: string; rect: Rect }[];
	ready: boolean;
	aborted: boolean;
	pictures: Picture[];
	/** Each named element's old and new picture: shown or not, and the strip it leaves out. */
	sides: Record<
		string,
		{ old: { display: string; lip: number }; new: { display: string; lip: number } }
	>;
};

/**
 * Records every view transition the page starts, the document's and an
 * element's: the named elements and their places as it starts, and at
 * `ready` each animation's first keyframe and duration. `ready` is where the
 * browser declares the glide, so nothing here depends on how fast frames
 * come.
 */
async function watchGlides(page: Page) {
	await page.addInitScript(() => {
		type W = { glides: unknown[]; glideDone: Promise<unknown>[] };
		const w = window as unknown as W;
		w.glides = [];
		w.glideDone = [];
		const rect = (box: DOMRect) => ({ x: box.x, y: box.y, width: box.width, height: box.height });
		/** A group's first keyframe: where its picture starts, in the viewport. */
		const start = (keyframe: Keyframe | undefined) => {
			const m = String(keyframe?.transform ?? '')
				.match(/^matrix\((.+)\)$/)?.[1]
				.split(',')
				.map(Number);
			return m
				? {
						x: m[4],
						y: m[5],
						width: parseFloat(String(keyframe!.width)),
						height: parseFloat(String(keyframe!.height))
					}
				: null;
		};
		const wrap = (proto: { startViewTransition?: (...args: never[]) => ViewTransition }) => {
			const original = proto.startViewTransition;
			if (!original) return;
			proto.startViewTransition = function (this: unknown, ...args: never[]) {
				// An element's transition pictures inside it, placed from its corner.
				const scope = this instanceof Element ? this : null;
				let corner = { x: 0, y: 0 };
				const glide = {
					named: [] as unknown[],
					ready: false,
					aborted: false,
					pictures: [] as unknown[],
					sides: {}
				};
				w.glides.push(glide);
				// Read as the update starts, right after the browser took its
				// picture of the old page: where each named element was.
				const capture = () => {
					corner = scope?.getBoundingClientRect() ?? corner;
					glide.named = [...document.querySelectorAll<HTMLElement | SVGElement>('*')]
						.filter((el) => el.style.viewTransitionName)
						.map((el) => ({
							name: el.style.viewTransitionName,
							rect: rect(el.getBoundingClientRect())
						}));
				};
				const [arg] = args as unknown[];
				const update =
					typeof arg === 'function' ? arg : (arg as { update?: () => unknown } | undefined)?.update;
				const wrapped = () => {
					capture();
					return update?.();
				};
				const transition = original.call(
					this,
					(typeof arg === 'function' || !arg ? wrapped : { ...arg, update: wrapped }) as never
				);
				const root = scope ?? document.documentElement;
				const side = (pseudo: string) => {
					const style = getComputedStyle(root, pseudo);
					return { display: style.display, lip: parseFloat(style.getPropertyValue('--lip')) || 0 };
				};
				const animations = transition.ready.then(
					() => {
						const all = (
							scope ? scope.getAnimations({ subtree: true }) : document.getAnimations()
						).filter((a) =>
							(a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith('::view-transition')
						);
						glide.pictures = all.map((a) => {
							const effect = a.effect as KeyframeEffect;
							const first = start(effect.getKeyframes()[0]);
							return {
								pseudo: effect.pseudoElement,
								first: first && { ...first, x: first.x + corner.x, y: first.y + corner.y },
								duration: Number(effect.getComputedTiming().duration),
								zIndex: getComputedStyle(root, effect.pseudoElement!).zIndex
							};
						});
						const names = new Set(
							all
								.map((a) => (a.effect as KeyframeEffect).pseudoElement!)
								.filter((p) => p.startsWith('::view-transition-group('))
								.map((p) => p.slice('::view-transition-group('.length, -1))
						);
						glide.sides = Object.fromEntries(
							[...names].map((name) => [
								name,
								{
									old: side(`::view-transition-old(${name})`),
									new: side(`::view-transition-new(${name})`)
								}
							])
						);
						glide.ready = true;
						return all;
					},
					() => {
						glide.aborted = true;
						return [];
					}
				);
				// Each animation's own end, then the transition's.
				w.glideDone.push(
					animations
						.then((all) => Promise.all(all.map((a) => a.finished.catch(() => {}))))
						.then(() => transition.finished.catch(() => {}))
				);
				return transition;
			} as typeof original;
		};
		wrap(Document.prototype as never);
		wrap(Element.prototype as never);
	});
}

const glideCount = (page: Page) =>
	page.evaluate(() => (window as unknown as { glides: unknown[] }).glides.length);

/** The `i`th glide once its animations are declared (the browser's `ready`). */
async function readyGlide(page: Page, i: number): Promise<Glide> {
	await expect.poll(() => glideCount(page)).toBeGreaterThan(i);
	await expect
		.poll(() =>
			page.evaluate((i) => {
				const g = (window as unknown as { glides: Glide[] }).glides[i];
				return g.ready || g.aborted;
			}, i)
		)
		.toBe(true);
	return page.evaluate((i) => (window as unknown as { glides: Glide[] }).glides[i], i);
}

/** Waits inside the page until every animation of glides `from`.. has finished. */
const glidesFinished = (page: Page, from = 0) =>
	page.evaluate(async (from) => {
		const w = window as unknown as { glideDone: Promise<unknown>[] };
		await Promise.all(w.glideDone.slice(from));
	}, from);

const group = (name: string) => `::view-transition-group(${name})`;

/** The glide's picture of `name`: declared, running for a while, starting at `from`. */
function expectGlidesFrom(glide: Glide, name: string, from: Rect) {
	const picture = glide.pictures.find((p) => p.pseudo === group(name));
	expect(picture, `${name} glides`).toBeDefined();
	expect(picture!.duration, `${name} runs for a while`).toBeGreaterThan(0);
	near(picture!.first!.x, from.x, `${name} starts at x`);
	near(picture!.first!.y, from.y, `${name} starts at y`);
}

async function recipes(page: Page, count: number, label: string) {
	const token = uniqueToken();
	for (let i = 0; i < count; i++) {
		await createRecipe(page, {
			...loadFixture((i % 5) + 1),
			title: `${label} ${String(i).padStart(2, '0')} ${token}`,
			tags: [token]
		});
	}
	return token;
}

test.describe('smoke', () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test('opens a recipe from the overview and comes back to the same card', async ({ page }) => {
		const token = await recipes(page, 16, 'Return');
		await page.goto(`/?tags=${token}`);
		await expect(cards(page)).toHaveCount(16);
		const target = page.getByRole('main').getByRole('article', { name: `Return 12 ${token}` });
		await target.scrollIntoViewIfNeeded();
		await target.click();
		await expect(page.getByRole('heading', { level: 1, name: `Return 12 ${token}` })).toBeVisible();

		await page.goBack();
		await expect(cards(page)).toHaveCount(16);
		await expect(target).toBeInViewport();
	});

	test('opens and closes a dialog', async ({ page }) => {
		await page.goto('/');
		await openImport(page);
		const dialog = page.getByRole('dialog', { name: 'Import recipe' });
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await expect(
			page.getByRole('banner').getByRole('button', { name: 'Import', exact: true })
		).toBeFocused();
	});

	test.describe('on a phone', () => {
		test.use(phone);

		test("opens and closes the phone's bottom sheet", async ({ page }) => {
			await page.goto('/');
			const trigger = page.getByRole('button', { name: 'New', exact: true });
			await trigger.click();
			const sheet = page.getByRole('dialog');
			await expect(sheet.getByRole('button', { name: /^Write it yourself/ })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(sheet).toBeHidden();
			await expect(trigger).toBeFocused();
		});
	});

	test('drops a step in a new place', async ({ page }) => {
		const recipe = await createRecipe(page, {
			...loadFixture(0),
			title: `Steps ${uniqueToken()}`,
			steps: [
				{ text: 'Chop the onions.', references: [], times: [] },
				{ text: 'Warm the pan.', references: [], times: [] }
			]
		});
		await page.goto(`/recipes/${recipe.slug}/edit`);
		const first = page.getByRole('listitem', { name: 'Step 1' });
		const second = page.getByRole('listitem', { name: 'Step 2' });
		await expect(second.getByRole('textbox')).toHaveText('Warm the pan.');

		// A keyboard drag: Enter lifts, the arrow moves, Enter drops.
		await second.getByRole('button', { name: 'Move step', exact: true }).focus();
		await page.keyboard.press('Enter');
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('Enter');
		await expect(first.getByRole('textbox')).toHaveText('Warm the pan.');
		await expect(second.getByRole('textbox')).toHaveText('Chop the onions.');

		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
		const steps = page.getByRole('main').getByText(/^(Warm the pan|Chop the onions)\.$/);
		await expect(steps).toHaveText(['Warm the pan.', 'Chop the onions.']);
	});

	test('changes the card size', async ({ page }) => {
		const token = await recipes(page, 6, 'Size');
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/?tags=${token}`);
		await expect(cards(page)).toHaveCount(6);
		await expect(page.getByRole('radio', { name: 'Medium cards' })).toBeChecked();
		await expect.poll(() => columnCount(page)).toBe(4);

		await page.getByRole('radio', { name: 'Small cards' }).click();
		await expect(page.getByRole('radio', { name: 'Small cards' })).toBeChecked();
		await expect.poll(() => columnCount(page)).toBe(5);
	});
});

test.describe('the overview', () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
		await watchGlides(page);
	});

	// A new column count sends every card to another place in the masonry. A
	// card that comes into view slides in from where it was, rather than
	// showing at its new place while the others still glide over it, and where
	// two cross, the one going the shorter way stays on top.
	test('a card size change glides every card in view from its old place', async ({ page }) => {
		const token = await recipes(page, 12, 'Way');
		await page.setViewportSize({ width: 1280, height: 700 });
		await expectSizeGlide(page, token, ['Large cards', 'Small cards'], [3, 5]);
	});

	// A running view transition took every click on the page for its length:
	// the next size, clicked during the glide, did nothing. Clicked by the
	// mouse at the spot, since Playwright's own click waits until the radio
	// would receive it. Each glide is paused once ready, so every click lands
	// in the one before however slow the run.
	test('the card size takes clicks in quick succession', async ({ page }) => {
		const token = await recipes(page, 6, 'Quick');
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/?tags=${token}`);
		await expect(cards(page)).toHaveCount(6);
		await expect.poll(() => columnCount(page)).toBe(4);

		const n = await glideCount(page);
		const sizes = ['Small cards', 'Large cards', 'Medium cards', 'Large cards'];
		for (const [i, size] of sizes.entries()) {
			const radio = page.getByRole('radio', { name: size });
			const box = (await radio.boundingBox())!;
			await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
			// Taken while the one before still glides, and glides on its own.
			await expect(radio, size).toBeChecked();
			const glide = await readyGlide(page, n + i);
			const cardGroups = glide.pictures.filter((p) =>
				p.pseudo.startsWith('::view-transition-group(card-')
			);
			expect(cardGroups.length, `${size}: ${glide.pictures.map((p) => p.pseudo)}`).toBeGreaterThan(
				0
			);
			await page.evaluate(() => document.getAnimations().forEach((a) => a.pause()));
		}
		await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
		await glidesFinished(page, n);
		await expect(page.locator('[data-card-transition]')).toHaveCount(0);
		await expect.poll(() => columnCount(page)).toBe(3);
	});

	// A cover without a photo is drawn: a cloth and a drawing on it, each
	// gliding as itself, so the drawing never stretches with the cloth.
	test('a drawn cover glides as its cloth and its drawing', async ({ page }) => {
		const token = uniqueToken();
		await createRecipe(page, { ...loadFixture(0), title: `Drawn ${token}`, tags: [token] });
		await page.goto(`/?tags=${token}`);
		await expect(cards(page)).toHaveCount(1);

		// By keyboard: a pointer over the card tilts it, and its tilted box is
		// not the place its picture starts from.
		const n = await glideCount(page);
		await cards(page).getByRole('link').focus();
		await page.keyboard.press('Enter');
		const there = await readyGlide(page, n);
		expect(
			new Set(
				there.pictures
					.map((p) => p.pseudo)
					.filter((p) => p.startsWith('::view-transition-group(recipe-'))
			),
			`${there.pictures.map((p) => p.pseudo)}`
		).toEqual(new Set([group('recipe-cloth'), group('recipe-art')]));
		for (const name of ['recipe-cloth', 'recipe-art']) {
			expectGlidesFrom(there, name, there.named.find((el) => el.name === name)!.rect);
		}
		// The card's band has no ground of its own: only the recipe's cloth is pictured.
		expect([
			there.sides['recipe-cloth'].old.display,
			there.sides['recipe-cloth'].new.display
		]).toEqual(['none', 'block']);
		await glidesFinished(page, n);
		await expect(page).toHaveURL(/\/recipes\//);
		await expectNoNames(page);

		await page.goBack();
		const home = await readyGlide(page, n + 1);
		expectGlidesFrom(
			home,
			'recipe-cloth',
			home.named.find((el) => el.name === 'recipe-cloth')!.rect
		);
		expect([
			home.sides['recipe-cloth'].old.display,
			home.sides['recipe-cloth'].new.display
		]).toEqual(['block', 'none']);
		await glidesFinished(page, n + 1);
		await expect(cards(page)).toHaveCount(1);
		await expectNoNames(page);
	});

	test.describe('on a phone', () => {
		test.use(phone);

		// The phone's own size switch (one or two per row) glides the same way.
		test('a card size change glides every card in view from its old place on a phone', async ({
			page
		}) => {
			const token = await recipes(page, 12, 'Way');
			await expectSizeGlide(page, token, ['One per row', 'Two per row'], [1, 2]);
		});

		// A back on a touch screen gets no glide, as its swipe draws its own
		// slide; the app's back button draws none, so it keeps the glide.
		test('the back button glides the cover home on a touch screen too', async ({ page }) => {
			const token = uniqueToken();
			await createRecipe(page, { ...loadFixture(0), title: `Glide ${token}`, tags: [token] });
			await page.goto(`/?tags=${token}`);
			await expect(cards(page)).toHaveCount(1);

			const n = await glideCount(page);
			await cards(page).click();
			await readyGlide(page, n);
			await glidesFinished(page, n);
			await expect(page).toHaveURL(/\/recipes\//);
			await page.getByRole('button', { name: 'Back', exact: true }).click();
			const home = await readyGlide(page, n + 1);
			expectGlidesFrom(
				home,
				'recipe-cloth',
				home.named.find((el) => el.name === 'recipe-cloth')!.rect
			);
			await glidesFinished(page, n + 1);
			await expect(page).toHaveURL(new RegExp(`tags=${token}`));
			await expect(cards(page)).toBeInViewport();

			await cards(page).click();
			await readyGlide(page, n + 2);
			await glidesFinished(page, n + 2);
			await expect(page).toHaveURL(/\/recipes\//);
			await page.goBack();
			// The URL changes before the overview has replaced the recipe; its heading has.
			await expect(page.getByRole('heading', { name: 'What are we cooking today?' })).toBeVisible();
			await expect(page).toHaveURL(new RegExp(`tags=${token}`));
			await expect(cards(page)).toBeInViewport();
			await frames(page);
			expect(await glideCount(page)).toBe(n + 3);
		});

		// The phone's photo is sticky, so it never scrolls out of view: once the
		// page has slid over it, the way back has no photo to glide home. While
		// it glides, either way, the photo leaves out the strip the sheet covers.
		test('the back button glides only a photo still in view', async ({ page }) => {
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
				await expect(cards(page)).toHaveCount(1);
				const n = await glideCount(page);
				await cards(page).click();
				// The photo glides in leaving out the 24px the sheet's edge covers.
				const into = await readyGlide(page, n);
				expect(into.named.filter((el) => el.name === 'recipe-cover')).toHaveLength(1);
				expect(into.pictures.map((p) => p.pseudo)).toContain(group('recipe-cover'));
				near(into.sides['recipe-cover'].new.lip, 24, 'arriving strip');
				expect(into.sides['recipe-cover'].old.lip).toBe(0);
				await glidesFinished(page, n);
				await expect(page.locator('[data-recipe-band] img')).toBeVisible();

				await page.evaluate((y) => window.scrollTo(0, y), y);
				await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
				const overlap = await page.evaluate(() => {
					const band = document.querySelector('[data-recipe-band]')!.getBoundingClientRect();
					const sheet = document.querySelector('[data-recipe-sheet]')!.getBoundingClientRect();
					return Math.max(0, band.bottom - sheet.top);
				});
				await back.click();
				const home = await readyGlide(page, n + 1);
				const named = home.named.filter((el) => el.name === 'recipe-cover');
				if (y < 600) {
					expect(named, `scrolled ${y}`).toHaveLength(1);
					near(overlap, 24 + y, `scrolled ${y} overlap`);
					expectGlidesFrom(home, 'recipe-cover', named[0].rect);
					near(home.sides['recipe-cover'].old.lip, overlap, `scrolled ${y} leaving strip`);
					expect(home.sides['recipe-cover'].new.lip).toBe(0);
				} else {
					// Under the sheet there is no photo to glide.
					expect(named, `scrolled ${y}`).toHaveLength(0);
					expect(home.pictures.map((p) => p.pseudo)).not.toContain(
						'::view-transition-old(recipe-cover)'
					);
				}
				await glidesFinished(page, n + 1);
				await expect(page).toHaveURL(new RegExp(`tags=${token}`));
				await expect(cards(page)).toBeInViewport();
			}
		});
	});
});

/** No element keeps a view-transition name once its glide is over. */
async function expectNoNames(page: Page) {
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					[...document.querySelectorAll<HTMLElement | SVGElement>('*')].filter(
						(el) => el.style.viewTransitionName
					).length
			)
		)
		.toBe(0);
}

test.describe('ingredient search', () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
		await watchGlides(page);
	});

	// Every German sample recipe, the demo's own, behind a tag of the
	// test's own, read by an account that reads German. Returns the tag.
	async function kitchen(page: Page): Promise<string> {
		const token = uniqueToken();
		for (let i = 0; i < fixtureCount('de'); i++) {
			const recipe = loadFixture(i, 'de');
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
	// How far the page runs on under its last card.
	const tail = (page: Page) =>
		page.evaluate(() => {
			const all = [...document.querySelectorAll('main [data-card]')];
			const last = Math.max(...all.map((el) => el.getBoundingClientRect().bottom));
			return Math.round(document.documentElement.scrollHeight - scrollY - last);
		});
	// Scrolls to the page's end and names the card lowest on it.
	const lastCard = (page: Page) =>
		page.evaluate(() => {
			window.scrollTo(0, document.documentElement.scrollHeight);
			const all = [...document.querySelectorAll('main [data-card]')];
			const bottom = (el: Element) => el.getBoundingClientRect().bottom;
			const last = all.reduce((a, b) => (bottom(b) > bottom(a) ? b : a));
			return last.querySelector('h3')!.textContent!.trim();
		});
	/** Focuses `name`'s card and ticks its first missing ingredient. */
	async function tick(page: Page, name: string) {
		await card(page, name).getByRole('button', { name: /fehl/ }).click();
		await page
			.getByRole('group', { name: `Fehlt bei ${name}` })
			.getByRole('button')
			.first()
			.click();
	}
	/**
	 * "Done", and the glide it lets the card go in, declared from where the
	 * card stood; returns once the re-sort it starts has answered, with
	 * where the card stood.
	 */
	async function done(page: Page, box: Locator) {
		const id = (await box.getAttribute('data-card'))!;
		// Off the card, whose hover lift would move its box.
		await page.mouse.move(0, 0);
		await expect(page.locator('[data-card-transition]')).toHaveCount(0);
		await glidesFinished(page);
		const from = (await box.boundingBox())!;
		const n = await glideCount(page);
		const resorted = page.waitForResponse(
			(r) => new URL(r.url()).pathname === '/api/v1/recipes' && r.url().includes('have=')
		);
		await page.getByRole('button', { name: 'Fertig' }).click();
		// The first glide that pictures the card lets it go.
		let i = n;
		for (; ; i++) {
			const glide = await readyGlide(page, i);
			if (glide.pictures.some((p) => p.pseudo === group(`card-${id}`))) {
				expectGlidesFrom(glide, `card-${id}`, from);
				break;
			}
		}
		await expect(page.locator('main [data-card][style*="min-height"]')).toHaveCount(0);
		await resorted;
		return from;
	}
	/** Every glide over, the re-sort's too, which follows its answer. */
	async function atRest(page: Page) {
		await glidesFinished(page);
		await expect(page.locator('[data-card-transition]')).toHaveCount(0);
	}

	// A re-sort that fails brings no list to let go in, so the held layout
	// and the room go in a glide of their own: at once, the card let go of
	// at the page's end jumped down with it.
	test('a card let go of with Done glides down even when its re-sort fails', async ({ page }) => {
		const token = await kitchen(page);
		await page.goto(`/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(14);
		const margin = await tail(page);
		const name = await lastCard(page);
		await tick(page, name);
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await page.route(
			(url) => url.pathname === '/api/v1/recipes' && url.searchParams.has('have'),
			(route) => route.fulfill({ status: 500, body: '{}' })
		);
		// Looked for from the start: the 4 s toast may be gone once Done's glides end.
		const told = expect(page.getByText('Rezepte konnten nicht geladen werden.')).toBeVisible();
		await done(page, card(page, name));
		await told;
		await expect(async () => {
			await atRest(page);
			expect(await tail(page)).toBeLessThanOrEqual(margin + 1);
		}).toPass();
		await expect(card(page, name)).toBeInViewport();
	});

	// "Done" keeps the card it lets go of where it is on screen, unless that
	// takes room below the last card: the room goes in the re-sort's glide,
	// and the card glides down with the page's end.
	test('a card let go of with Done holds its place, or glides down with the end', async ({
		page
	}) => {
		const token = await kitchen(page);
		const url = `/?tags=${token}&ingredients=Kartoffel&ingredients=Zwiebel`;
		await page.goto(url);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(14);
		const margin = await tail(page);
		for (const title of ['Sauerbraten', 'Maultaschen in der Brühe', '']) {
			await page.goto(url);
			await expect(page.getByRole('main').getByRole('article')).toHaveCount(14);
			const atEnd = title === '';
			const name = atEnd ? await lastCard(page) : title;
			const box = card(page, name);
			await box.scrollIntoViewIfNeeded();
			if (!atEnd) await page.evaluate(() => window.scrollBy(0, 150));
			await tick(page, name);
			if (atEnd) {
				await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
			}
			const from = await done(page, box);
			await expect(async () => {
				await atRest(page);
				expect(await tail(page), name).toBeLessThanOrEqual(margin + 1);
				const to = (await box.boundingBox())!;
				const end = await page.evaluate(
					() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
				);
				// "Done" corrects twice (the row's new height, then the re-sort).
				if (!(end && to.y > from.y)) near(to.y, from.y, `${name} holds its place`);
			}).toPass();
		}
	});
});

test.describe('the diary composer', () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	const diary = (page: Page) => page.getByRole('tabpanel', { name: /^Comments/ });
	const photos = (page: Page) =>
		diary(page)
			.locator('form', { has: page.getByRole('button', { name: 'Send' }) })
			.getByRole('list', { name: 'Photos in this comment' });

	/**
	 * Holds every slide a photo starts at its first frame, recorded: its key,
	 * where it lands and the offset it starts from. Held, a neighbor stays
	 * where it was for as long as the pointer moves, the hardest case for a
	 * drag that must not take a sliding neighbor for the slot under it.
	 */
	async function holdSlides(page: Page) {
		await page.addInitScript(() => {
			type Slide = { key: string; x: number; y: number; dx: number; dy: number; duration: number };
			const w = window as unknown as { slides: Slide[]; held: Animation[] };
			w.slides = [];
			w.held = [];
			const animate = Element.prototype.animate;
			Element.prototype.animate = function (this: Element, keyframes, options) {
				// Where it lands: read before the slide's first frame moves it.
				const box = this.getBoundingClientRect();
				const animation = animate.call(this, keyframes, options);
				const key = (this as HTMLElement).dataset?.sortableKey;
				const from = Array.isArray(keyframes)
					? String(keyframes[0]?.transform ?? '').match(/^translate\((.+?)px, (.+?)px\)/)
					: null;
				if (key && from) {
					w.slides.push({
						key,
						x: box.x,
						y: box.y,
						dx: Number(from[1]),
						dy: Number(from[2]),
						duration: Number(animation.effect?.getComputedTiming().duration)
					});
					animation.pause();
					w.held.push(animation);
				}
				return animation;
			};
		});
	}

	/** Lets every held slide run, and waits for its end. */
	const playSlides = (page: Page) =>
		page.evaluate(async () => {
			const w = window as unknown as { held: Animation[] };
			w.held.forEach((animation) => animation.play());
			await Promise.all(w.held.map((animation) => animation.finished.catch(() => {})));
		});

	// Neighbors sliding through the pointer are not where it is: the order
	// changes once, when the photo enters the slot it goes to.
	for (const [from, to, order] of [
		[4, 1, '4123'],
		[2, 4, '1342']
	] as const) {
		test(`dragging photo ${from} of 4 onto ${to} moves it once`, async ({ page }) => {
			await holdSlides(page);
			const recipe = await createRecipe(page, {
				...loadFixture(1),
				title: `Drag 4 ${uniqueToken()}`
			});
			await page.goto(`/recipes/${recipe.slug}`);
			await page.getByRole('tab', { name: /^Comments/ }).click();
			await diary(page)
				.getByLabel('Add photos')
				.setInputFiles(
					[1, 2, 3, 4].map((n) => ({
						name: `${n}.png`,
						mimeType: 'image/png',
						buffer: tinyPng([n * 50, 90, 90])
					}))
				);
			const cells = photos(page).getByRole('listitem');
			await expect(cells).toHaveCount(4);
			await photos(page).scrollIntoViewIfNeeded();
			const keys = await cells.evaluateAll((all) =>
				all.map((li) => (li as HTMLElement).dataset.sortableKey!)
			);
			const before = new Map(
				await Promise.all(
					keys.map(async (key, i) => [key, (await cells.nth(i).boundingBox())!] as const)
				)
			);
			// Every new order, as the photos' places before the drag.
			await photos(page).evaluate((ul, keys) => {
				const order = () =>
					[...ul.children]
						.map((li) => keys.indexOf((li as HTMLElement).dataset.sortableKey!) + 1)
						.join('');
				const orders = [order()];
				(window as unknown as { orders: string[] }).orders = orders;
				new MutationObserver(() => {
					if (order() !== orders.at(-1)) orders.push(order());
				}).observe(ul, { childList: true });
			}, keys);

			const [a, b] = [before.get(keys[from - 1])!, before.get(keys[to - 1])!];
			const at = (i: number) => ({
				x: a.x + a.width / 2 + ((b.x - a.x) * i) / 20,
				y: a.y + a.height / 2 + ((b.y - a.y) * i) / 20
			});
			await page.mouse.move(at(0).x, at(0).y);
			await page.mouse.down();
			for (let i = 1; i <= 20; i++) await page.mouse.move(at(i).x, at(i).y);

			// The neighbors slid from where they were, and only once.
			const slides = await page.evaluate(
				() =>
					(
						window as unknown as {
							slides: {
								key: string;
								x: number;
								y: number;
								dx: number;
								dy: number;
								duration: number;
							}[];
						}
					).slides
			);
			expect(slides.length).toBeGreaterThan(0);
			for (const slide of slides) {
				expect(slide.duration, slide.key).toBeGreaterThan(0);
				near(slide.x + slide.dx, before.get(slide.key)!.x, `${slide.key} starts at x`);
				near(slide.y + slide.dy, before.get(slide.key)!.y, `${slide.key} starts at y`);
			}
			expect(new Set(slides.map((s) => s.key)).size).toBe(slides.length);
			await playSlides(page);
			// The drop's own slide into place, held too.
			await page.mouse.up();
			await playSlides(page);

			await expect
				.poll(() => page.evaluate(() => (window as unknown as { orders: string[] }).orders))
				.toEqual(['1234', order]);
		});
	}
});

// The search keeps its box still while someone types: names changing under
// the keys move nothing; once an answer rests, the box follows it in a glide.
test('the staples search holds its height while the names change under the typing', async ({
	page
}) => {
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
	await page.goto(`/plans/${await personalPlanId(page)}`);
	await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'We always have it' }).click();
	const sheet = page.getByRole('dialog', { name: 'We always have it' });
	await sheet.getByRole('button', { name: 'Add ingredient' }).click();
	const field = sheet.getByRole('combobox', { name: 'Search ingredients' });
	await field.fill(`zq${t}`);
	const options = sheet.getByRole('option');
	await expect(options).toHaveCount(7);
	const list = sheet.locator('#staple-options');
	const box = list.locator('..');
	await expect(list).toHaveAttribute('aria-busy', 'false');
	await expect.poll(async () => (await box.boundingBox())?.height).toBeGreaterThan(300);
	await atRest(box);
	const full = (await box.boundingBox())!.height;

	// Every height the box is given, and every glide it starts.
	await box.evaluate((el) => {
		const w = window as unknown as { heights: number[] };
		w.heights = [];
		new MutationObserver(() => w.heights.push(parseFloat(el.style.height))).observe(el, {
			attributeFilter: ['style']
		});
	});
	// The keys are typed inside the page, on its own timers: Playwright's key
	// presses travel through the test runner, and on a loaded runner one can
	// arrive later than the search's 150ms debounce or the box's 180ms settle.
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				const input = document.querySelector<HTMLInputElement>('[role=dialog] [role=combobox]')!;
				const typed = input.value;
				const set = (value: string) => {
					input.value = value;
					input.dispatchEvent(new InputEvent('input', { bubbles: true }));
				};
				const list = document.querySelector('#staple-options')!;
				const count = () => list.querySelectorAll('[role=option]').length;
				// Typed fast, 60ms apart: no answer comes between the keys, the last names stay.
				const keys = [`${typed}x`, typed, `${typed}x`, typed];
				const next = () => {
					const key = keys.shift();
					if (key !== undefined) {
						set(key);
						// eslint-disable-next-line no-restricted-syntax -- a typist's pace inside the page, on its own timers, not a test wait
						setTimeout(next, 60);
						return;
					}
					// 6, then 0 once "x" answers, and a key 60ms later: the box waits for the next answer.
					set(`${typed}x`);
					new MutationObserver((_, observer) => {
						if (count() !== 1) return;
						observer.disconnect();
						// eslint-disable-next-line no-restricted-syntax -- a typist's pace inside the page, on its own timers, not a test wait
						setTimeout(() => {
							set(typed);
							resolve();
						}, 60);
					}).observe(list, { childList: true, subtree: true });
				};
				// eslint-disable-next-line no-restricted-syntax -- a typist's pace inside the page, on its own timers, not a test wait
				setTimeout(next, 60);
			})
	);
	// Answered and at rest: the box never let go of its height.
	await expect(options).toHaveCount(7);
	await expect(list).toHaveAttribute('aria-busy', 'false');
	await frames(page);
	const heights = await page.evaluate(() => (window as unknown as { heights: number[] }).heights);
	expect(Math.min(full, ...heights)).toBeGreaterThanOrEqual(full - 1);

	// Once one answer rests, the box glides to it from its full height.
	await watchHeight(box);
	await field.press('x');
	await expect(options).toHaveCount(1);
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { shrinks: unknown[] }).shrinks.length))
		.toBe(1);
	const shrink = await page.evaluate(async () => {
		const w = window as unknown as {
			shrinks: { from: number; duration: number }[];
			shrinkDone: Promise<unknown>[];
		};
		await w.shrinkDone[0];
		return w.shrinks[0];
	});
	near(shrink.from, full, 'the glide starts at the full height');
	expect(shrink.duration).toBeGreaterThan(0);
	expect((await box.boundingBox())!.height).toBeLessThan(full / 2);
});

/** Records each height transition `box` starts: its first keyframe and duration. */
const watchHeight = (box: Locator) =>
	box.evaluate((el) => {
		const w = window as unknown as {
			shrinks: { from: number; duration: number }[];
			shrinkDone: Promise<unknown>[];
		};
		w.shrinks = [];
		w.shrinkDone = [];
		(el as HTMLElement).addEventListener('transitionrun', (event) => {
			if (event.target !== el || event.propertyName !== 'height') return;
			const glide = el
				.getAnimations()
				.find((a) => (a as CSSTransition).transitionProperty === 'height');
			if (!glide) return;
			const effect = glide.effect as KeyframeEffect;
			w.shrinks.push({
				from: parseFloat(String(effect.getKeyframes()[0]?.height)),
				duration: Number(effect.getComputedTiming().duration)
			});
			w.shrinkDone.push(glide.finished.catch(() => {}));
		});
	});

/** No transition or animation runs on `box`. */
const atRest = (box: Locator) =>
	expect.poll(() => box.evaluate((el) => el.getAnimations().length)).toBe(0);

// Quick day steps add up while the strip still glides, also on a device
// too slow to paint the glide on time: a step ends where the scroll rests,
// never after a pause between its scroll events.
test('quick day steps on the strip add up, a day each', async ({ page }) => {
	await page.clock.install({ time: new Date('2026-11-20T10:00:00') });
	await loginFresh(page);
	const id = await personalPlanId(page);
	await page.goto(`/plans/${id}`);
	const where = page.locator('[data-week-from-now]');
	await expect(where).toHaveText('Around today');
	const next = page.getByRole('button', { name: 'One day ahead' });
	for (let i = 0; i < 3; i++) {
		await next.click();
		// The page's timers run on while the glide has not painted a frame.
		await page.clock.runFor(200);
	}
	await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-20$`));
	await expect(where).toHaveText('From today');
	await expect(page.getByRole('heading', { level: 2 }).first()).toContainText('November 20–26');
});

// The next weeks load once the strip rests near the end of the loaded days,
// and a slow server answers while the next step still glides: the days the
// load brings re-anchor the strip under that glide, which ends on its day,
// never carried past it.
test('a load that lands during a day step keeps the step on its day', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
	await loginFresh(page);
	const id = await personalPlanId(page);
	// A meal in the loaded weeks, so the days show as the strip.
	const meal = await page.request.post(`/api/v1/meal-plans/${id}/entries`, {
		data: { day: '2026-12-08', title: 'Pizza bestellen' }
	});
	expect(meal.ok(), await meal.text()).toBe(true);
	await page.goto(`/plans/${id}`);
	const days = page.getByRole('region', { name: 'Days', exact: true });
	await expect(days).toBeVisible();
	await expect(page.locator('[data-week-from-now]')).toHaveText('Around today');
	const next = page.getByRole('button', { name: 'One day ahead' });
	await next.click({ modifiers: ['Shift'] });
	await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-11-24$`));
	// From here every load waits until the test lets it answer.
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	let asked = 0;
	await page.route(
		(url) => url.pathname === `/api/v1/meal-plans/${id}`,
		async (route) => {
			asked++;
			await held;
			await route.continue();
		}
	);
	// A week on rests near the end of the loaded days: its load goes out.
	await next.click({ modifiers: ['Shift'] });
	await expect.poll(() => asked).toBeGreaterThan(0);
	await expect.poll(() => firstDay(days)).toBe('2026-12-01');
	// The page records the furthest day the strip shows, every frame.
	await days.evaluate((el) => {
		const w = window as unknown as { furthest: string };
		w.furthest = '';
		const look = () => {
			const left = el.getBoundingClientRect().left;
			const first = [...el.querySelectorAll<HTMLElement>('[data-day]')]
				.find((d) => d.getBoundingClientRect().left >= left - 2)
				?.getAttribute('data-day');
			if (first && first > w.furthest) w.furthest = first;
			requestAnimationFrame(look);
		};
		look();
	});
	const start = await days.evaluate((el) => el.scrollLeft);
	await next.click();
	// The load answers once the step's glide is under way.
	await page.waitForFunction(
		([el, from]) => (el as HTMLElement).scrollLeft !== from,
		[await days.elementHandle(), start] as const,
		{ polling: 'raf' }
	);
	release();
	await expect(page).toHaveURL(new RegExp(`/plans/${id}\\?from=2026-12-02$`));
	await expect.poll(() => firstDay(days)).toBe('2026-12-02');
	await frames(page);
	// eslint-disable-next-line no-restricted-syntax -- read once at rest: the furthest day any frame showed
	expect(await page.evaluate(() => (window as unknown as { furthest: string }).furthest)).toBe(
		'2026-12-02'
	);
});

/** The first day whose left edge is inside the strip. */
const firstDay = (days: Locator) =>
	days.evaluate((el) => {
		const left = el.getBoundingClientRect().left;
		return [...el.querySelectorAll<HTMLElement>('[data-day]')]
			.find((d) => d.getBoundingClientRect().left >= left - 2)
			?.getAttribute('data-day');
	});

/** A size change sends every card in view from its old place, the shorter way on top. */
async function expectSizeGlide(
	page: Page,
	token: string,
	[from, to]: [string, string],
	[fromColumns, toColumns]: [number, number]
) {
	await page.goto(`/?tags=${token}`);
	await expect(cards(page)).toHaveCount(12);
	await page.getByRole('radio', { name: from }).click();
	await expect(page.getByRole('radio', { name: from })).toBeChecked();
	// That size's own glide has ended, or the next would cut it short.
	await glidesFinished(page);
	await expect.poll(() => columnCount(page)).toBe(fromColumns);

	const n = await glideCount(page);
	await page.getByRole('radio', { name: to }).click();
	const glide = await readyGlide(page, n);
	const was = new Map(glide.named.map(({ name, rect }) => [name, rect]));
	await glidesFinished(page, n);
	await expect.poll(() => columnCount(page)).toBe(toColumns);

	// Every card in view now: pictured on its way, from where it was.
	const inView = await page
		.getByRole('main')
		.locator('[data-card]')
		.evaluateAll((all) =>
			all
				.filter((card) => {
					const box = card.getBoundingClientRect();
					return box.bottom > 0 && box.top < window.innerHeight;
				})
				.map((card) => {
					const box = card.getBoundingClientRect();
					return {
						name: `card-${(card as HTMLElement).dataset.card}`,
						x: box.x,
						y: box.y + window.scrollY
					};
				})
		);
	expect(inView.length).toBeGreaterThan(0);
	const pictured = new Set(glide.pictures.map((p) => p.pseudo));
	const order: { z: number; way: number }[] = [];
	for (const card of inView) {
		expect(pictured, `${card.name} slides in`).toContain(`::view-transition-old(${card.name})`);
		const start = was.get(card.name);
		if (!start) continue;
		expectGlidesFrom(glide, card.name, start);
		const picture = glide.pictures.find((p) => p.pseudo === group(card.name))!;
		order.push({ z: Number(picture.zIndex), way: Math.hypot(card.x - start.x, card.y - start.y) });
	}
	// Cards in view before and after: the crossing order is checked on them.
	expect(order.length).toBeGreaterThan(0);
	expect(order.map(({ z }) => Number.isInteger(z))).not.toContain(false);
	const byZ = order.toSorted((a, b) => b.z - a.z);
	for (let i = 1; i < byZ.length; i++) {
		expect(byZ[i].way).toBeGreaterThanOrEqual(byZ[i - 1].way - 0.5);
	}
}
