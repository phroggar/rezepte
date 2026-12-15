import { expect, test, type Locator, type Page } from '@playwright/test';
import { coverMotifs } from '../src/lib/recipe/motif';
import {
	cards,
	columnCount,
	createRecipe,
	createUser,
	frames,
	loadFixture,
	login,
	near,
	search,
	starRecipe,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';

test.beforeEach(async ({ page }) => {
	await login(page);
});

// Several stubs below await `route.fetch()`: one still running at the end
// would fail the teardown.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

// From `md` up a card carries its corner marks over its photo, and the
// grid, not the card, owns the room they need: four fixed columns squeezed
// a card to 160px at 768px, where two marks in the top corners hid the
// dish. So at every card size and every width of the desktop layout a
// column stays at 220px or more, which the widest content fits five of.
test(
	'overview columns leave a card room for its corner marks',
	{ tag: ['@desktop-only', '@webkit-desktop'] },
	async ({ page }) => {
		const token = uniqueToken();
		await createRecipe(page, { ...loadFixture(2), title: `Columns ${token}` });
		await page.goto(`/?q=${token}`);
		await expect(cards(page)).toHaveText([`Columns ${token}`]);

		const grid = page.getByRole('main').locator('[data-size]');
		for (const [size, value] of [
			['Small cards', 'small'],
			['Medium cards', 'medium'],
			['Large cards', 'large']
		] as const) {
			await page.setViewportSize({ width: 1280, height: 900 });
			await page.getByRole('radio', { name: size }).click();
			await expect(page.getByRole('radio', { name: size })).toBeChecked();
			await expect(grid).toHaveAttribute('data-size', value);
			for (const width of [768, 820, 900, 1000, 1023, 1024, 1100, 1280, 1440, 1920]) {
				await page.setViewportSize({ width, height: 900 });
				await expect
					.poll(
						() =>
							grid.evaluate((el) => {
								const tracks = getComputedStyle(el).gridTemplateColumns.split(' ').map(parseFloat);
								return {
									fits: tracks.length >= 2 && tracks.length <= 5 && Math.min(...tracks) >= 220,
									tracks
								};
							}),
						{ message: `${size} at ${width}px: two to five columns of 220px or more` }
					)
					.toMatchObject({ fits: true });
			}
		}
	}
);

test(
	'the card size sets how many cards share a row, and stays',
	{ tag: ['@desktop-only', '@webkit-desktop'] },
	async ({ page }) => {
		const token = uniqueToken();
		await Promise.all(
			[1, 2, 3, 4, 5, 6].map((i) =>
				createRecipe(page, { ...loadFixture(i), title: `Size ${i} ${token}` })
			)
		);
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
	}
);

// On a phone, one card per row makes the list about twice as tall, so a
// reader at the bottom has to be scrolled past where the page used to end:
// a transition scoped to the results held them at its old height, and the
// card landed far down the screen.
test(
	'switching the card size keeps the card at the top in place',
	{ tag: '@webkit-desktop' },
	async ({ page, isMobile, browserName }) => {
		// The size change glides only with motion on, and the glide is what held
		// the results at their old height.
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		const token = uniqueToken();
		// Twelve cards fill over a screen in every size, yet keep a desktop's
		// list under the height where the page glides the whole document
		// anyway: only there would a glide scoped to the results show.
		await Promise.all(
			Array.from({ length: 12 }, (_, i) =>
				createRecipe(page, { ...loadFixture((i % 5) + 1), title: `Anchor ${i} ${token}` })
			)
		);
		if (!isMobile) await page.setViewportSize({ width: 1280, height: 700 });
		await page.goto(`/?q=${token}`);
		await expect(cards(page)).toHaveCount(12);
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
				.getByRole('article')
				.evaluateAll((all) => {
					const tops = all.map((card) => card.getBoundingClientRect().top);
					const top = Math.min(...tops.filter((y) => y >= 0));
					return { index: tops.indexOf(top), top };
				});
		const before = await first();
		const article = page.getByRole('main').getByRole('article').nth(before.index);
		// Clicked in place: Playwright's click would scroll the control into view first.
		// The glide marks the page for its length, from the click on, and is
		// kept to be ended once its change is in: only where the card lands
		// counts here. Chromium pictures the old cards first, the step that
		// held the results at their old height. A Linux WebKit paints those
		// pictures on the CPU, 3 to over 20 s, so there the glide ends before
		// it takes them; its change and the scroll that keeps the place run all
		// the same.
		const glides = await page
			.getByRole('radio', { name: isMobile ? 'One per row' : 'Small cards' })
			.evaluate((radio: HTMLElement, now) => {
				// A glide that keeps a place runs over the whole document.
				const start = document.startViewTransition.bind(document);
				document.startViewTransition = (update) => {
					const transition = start(update);
					if (now) transition.skipTransition();
					(window as unknown as { glide: ViewTransition }).glide = transition;
					return transition;
				};
				radio.click();
				return 'cardTransition' in document.documentElement.dataset;
			}, browserName === 'webkit');
		expect(glides, 'the size change glides').toBe(true);
		// Ended as a click during the glide ends it (`takeClick` on the page),
		// after the change and the scroll that keeps the place.
		await page.evaluate(async () => {
			const transition = (window as unknown as { glide: ViewTransition }).glide;
			await transition.updateCallbackDone;
			transition.skipTransition();
			await transition.finished.catch(() => {});
		});
		await expect(page.locator('html[data-card-transition]')).toHaveCount(0);
		expect(await columnCount(page)).not.toBe(was);
		await expect
			.poll(async () => Math.abs((await article.boundingBox())!.y - before.top))
			.toBeLessThanOrEqual(1);
	}
);

test(
	'one card per row on a phone shows the desktop card, and stays',
	{ tag: ['@webkit-phone', '@mobile-only'] },
	async ({ page, browser }) => {
		const token = uniqueToken();
		// Somebody else's recipe, which a member could mark tasty.
		const ola = `ola${token}`.slice(0, 20);
		await createUser(page, { username: ola, role: 'user' });
		const other = await browser.newContext();
		const olaPage = await other.newPage();
		await login(olaPage, ola);
		const recipe = await createRecipe(olaPage, { ...loadFixture(3), title: `Wide ${token}` });
		await uploadImage(olaPage, recipe.id, tinyPng([200, 120, 40], 400, 300));
		await other.close();
		const plain = await createRecipe(page, { ...loadFixture(2), title: `Wide plain ${token}` });
		await starRecipe(page, recipe.id);
		await starRecipe(page, plain.id);
		await page.goto(`/?q=${token}`);
		await expect(cards(page)).toHaveCount(2);
		await expect.poll(() => columnCount(page)).toBe(2);

		await page.getByRole('radio', { name: 'One per row' }).click();
		await expect.poll(() => columnCount(page)).toBe(1);
		// The desktop card in its large step: the 36px star and 36px initials of
		// the 34px corner.
		for (const title of [`Wide ${token}`, `Wide plain ${token}`]) {
			const article = card(page, title);
			const star = await article.locator('[data-card-star]').boundingBox();
			near(star!.width, 36, `${title}: star`);
			const initials = await article.getByRole('button', { name: /^Added by/ }).boundingBox();
			near(initials!.height, 36, `${title}: initials`);
		}
		// Nothing on the card writes: the star is a picture, and the tasty mark
		// is set on the recipe page; somebody else's recipe nobody marked yet
		// shows none.
		const photoCard = card(page, `Wide ${token}`);
		await expect(photoCard.getByRole('button', { name: /tasty/i })).toHaveCount(0);
		await expect(page.getByRole('main').getByRole('button', { name: 'Favorite' })).toHaveCount(0);

		await page.reload();
		await expect(page.getByRole('radio', { name: 'One per row' })).toBeChecked();
		await expect.poll(() => columnCount(page)).toBe(1);
	}
);

// A running view transition took every click on the page for its length: the
// next size, clicked during the glide, did nothing. Here the last of quick
// clicks wins; the click during a glide is the `motion` project's.
test(
	'the card size takes clicks in quick succession',
	{ tag: ['@desktop-only', '@webkit-desktop'] },
	async ({ page }) => {
		const token = uniqueToken();
		await Promise.all(
			[1, 2, 3, 4, 5, 6].map((i) =>
				createRecipe(page, { ...loadFixture(i), title: `Quick ${i} ${token}` })
			)
		);
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/?q=${token}`);
		await expect(cards(page)).toHaveCount(6);
		await columnCount(page);

		for (const size of ['Small cards', 'Large cards', 'Medium cards', 'Large cards']) {
			const radio = page.getByRole('radio', { name: size });
			const box = (await radio.boundingBox())!;
			await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
			await expect(radio, size).toBeChecked();
		}
		await expect.poll(() => columnCount(page)).toBe(3);
	}
);

test('the card size answers to the arrow keys', { tag: '@desktop-only' }, async ({ page }) => {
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
// The tooltip opens 300ms after focus (CardSizeControl's `delayDuration`);
// the paused page clock runs past that without real time passing.
test('a tap on the card size shows no tooltip', { tag: '@mobile-only' }, async ({ page }) => {
	const token = uniqueToken();
	await createRecipe(page, { ...loadFixture(1), title: `Tap ${token}` });
	const now = new Date('2026-06-01T12:00:00Z');
	await page.clock.install({ time: now });
	await page.goto(`/?q=${token}`);
	await expect(cards(page)).toHaveCount(1);
	await page.clock.pauseAt(new Date(now.getTime() + 60_000));

	await page.getByRole('radio', { name: 'One per row' }).tap();
	await expect(page.getByRole('radio', { name: 'One per row' })).toBeChecked();
	await page.clock.runFor(400);
	await expect(page.getByText('One per row', { exact: true })).toHaveCount(0);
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
async function settledBoxes(page: Page): Promise<Box[]> {
	let last = '';
	await expect
		.poll(async () => {
			const now = JSON.stringify(await cardBoxes(page));
			const same = now === last;
			last = now;
			return same;
		})
		.toBe(true);
	return JSON.parse(last) as Box[];
}

function card(page: Page, title: string): Locator {
	return page.getByRole('article', { name: title, exact: true });
}

test(
	'a recipe without a photo is a text card',
	{ tag: '@webkit-phone' },
	async ({ page, isMobile }) => {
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
		await page.evaluate(() => document.fonts.ready);
		await expect.poll(() => title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		const text = card(page, `Pesto ${token}`);
		await expect(text).toBeVisible();
		await expect(text.locator('img[src*="/images/"]')).toHaveCount(0);
		// On a two-column phone the drawing keeps to a fixed height, so it never
		// makes the cover the tallest card.
		if (isMobile) {
			const drawing = text.locator('svg[data-motif]');
			await expect.poll(async () => (await drawing.boundingBox())?.height).toBeLessThanOrEqual(64);
		}
		await expect(text.getByText(`${token}t`)).toBeVisible();
		// The summary stands under a text card's title (its two-line cut is
		// "a title too long for its card…"'s), but not on a phone's small
		// tile, where it made the card twice as tall as its neighbors; a photo
		// card leaves it out.
		const summary = text.locator('p.italic:not([aria-hidden])');
		if (isMobile) await expect(summary).toBeHidden();
		else await expect(summary).toBeVisible();

		const pictured = card(page, `Photo ${token}`);
		await expect(pictured.locator('img[src*="/images/"]')).toBeVisible();
		await expect(pictured.locator('p.italic')).toHaveCount(0);
	}
);

// A title that needs more than three lines is cut by hand (RecipeCard's
// `watchCut`): the cut fills all three lines, ends in "…" never right after
// a hyphen, and the whole title stays the link's name. The subtitle is cut
// the same way at two lines.
test(
	'a title too long for its card is cut and fills its lines',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const words =
			'Sauerkrautauflauf mit Kartoffelpüree, Speckwürfeln, Röstzwiebeln, Bergkäse und Schnittlauch';
		const word = 'Grundstücksverkehrsgenehmigungszuständigkeitsübertragung';
		await Promise.all(
			[words, word].map((title) =>
				createRecipe(page, {
					...loadFixture(2),
					title,
					tags: [token],
					description:
						'Ein langer erster Satz über das Gericht, der beschreibt, wie es schmeckt und wann man es kocht, und noch weiter geht.'
				})
			)
		);
		await page.setViewportSize({ width: 320, height: 900 });
		await page.goto(`/?tags=${token}`);
		await expect(cards(page)).toHaveCount(2);
		await page.evaluate(() => document.fonts.ready);

		for (const title of [words, word]) {
			const article = page.getByRole('article', { name: title, exact: true });
			await expect(article.getByRole('link', { name: title, exact: true })).toBeVisible();
			await expect(article.locator('p[data-cut]').first()).toHaveText(/…$/);
			await expect
				.poll(
					() =>
						article.evaluate((card) => {
							const lines = (el: Element) => {
								const style = getComputedStyle(el);
								return (
									(el.clientHeight - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight)
								);
							};
							const title = lines(card.querySelector('h3')!);
							const cuts = [...card.querySelectorAll('p[data-cut]')].filter((el) =>
								el.checkVisibility()
							);
							return {
								title: title <= 3.05,
								// A phone's small tile leaves the subtitle out.
								subtitle: !card.querySelector('p.italic:not([aria-hidden])')!.checkVisibility(),
								// The title's cut, filling every line.
								layers: cuts.map((el) => Math.round(lines(el))),
								// The "…" never follows a hyphen.
								afterHyphen: /[-‐‑]\s*…$/.test(cuts[0].textContent!),
								measured: { title, cut: cuts[0].textContent }
							};
						}),
					{ message: title }
				)
				.toMatchObject({ title: true, subtitle: true, layers: [3], afterHyphen: false });
		}

		// One card per row has the desktop look, which shows the subtitle: cut
		// at two lines, filling both.
		await page.evaluate(() => localStorage.setItem('rezepte-phone-columns', '1'));
		await page.reload();
		const subtitle = page
			.getByRole('article', { name: words, exact: true })
			.locator('p[data-cut]')
			.filter({ visible: true })
			.last();
		await expect(subtitle).toHaveText(/…$/);
		await expect
			.poll(() =>
				subtitle.evaluate((el) => {
					const style = getComputedStyle(el);
					const lines =
						(el.clientHeight - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight);
					return Math.round(lines);
				})
			)
			.toBe(2);
	}
);

test('photo cards keep their photo’s shape', async ({ page }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(2), title: `Tall ${token}` });
	await uploadImage(page, recipe.id, tinyPng([40, 120, 200], 1200, 1600));

	await page.goto(`/?q=${token}`);
	const img = card(page, `Tall ${token}`).locator('img[src*="/images/"]');
	await expect(img).toBeVisible();
	// 3:4 is taller than the 4:5 a card allows, so the tile stops at 4:5, on
	// a phone as on a desktop.
	await expect
		.poll(() =>
			img.evaluate((el) => {
				const { width, height } = el.getBoundingClientRect();
				return Math.abs(height - width * 1.25);
			})
		)
		.toBeLessThan(2);
});

test(
	'cards never overlap and keep their place when more load',
	{ tag: '@webkit-phone' },
	async ({ page }) => {
		const token = uniqueToken();
		const sizes = [
			[400, 300],
			[300, 400],
			[640, 360]
		] as const;
		await Promise.all(
			Array.from({ length: 30 }, async (_, i) => {
				const recipe = await createRecipe(page, {
					...loadFixture(i % 10),
					title: `Masonry ${i} ${token}`,
					tags: i % 4 === 0 ? [] : [`${token}${i}`]
				});
				if (i % 3 === 0) {
					const [w, h] = sizes[(i / 3) % 3];
					await uploadImage(page, recipe.id, tinyPng([200, 120, 40], w, h));
				}
			})
		);

		await page.goto(`/?q=${token}`);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(24);
		const before = await settledBoxes(page);
		expectNoOverlap(before);

		// Read at the very bottom, where a page that got shorter would have to
		// pull everything down: the last page takes the button away, but not its
		// row, so the reader stays exactly where they were.
		const scrolled = await page.evaluate(() => {
			window.scrollTo(0, document.documentElement.scrollHeight);
			return scrollY;
		});
		await page.getByRole('button', { name: 'Load more' }).click();
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(30);
		await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
		await frames(page);
		// eslint-disable-next-line no-restricted-syntax -- read once after the new page has laid out: a jump would have happened
		expect(await page.evaluate(() => scrollY)).toBe(scrolled);
		const after = await settledBoxes(page);
		expect(after.slice(0, 24)).toEqual(before);
		expectNoOverlap(after);
		await expect
			.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			.toBe(true);

		// The URL now names page 2; a reload brings back both pages, not page 2 alone.
		await expect(page).toHaveURL(/[?&]page=2/);
		await page.reload();
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(30);
	}
);

// The Firefox fallback once used 1px grid rows, which Gecko caps at 10 000
// lines; the list is mocked tall enough to cross that, and nothing may stack.
test(
	'cards never overlap in a list taller than 10 000px',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		await Promise.all(
			[1, 2, 3].map((i) =>
				createRecipe(page, { ...loadFixture(i), title: `Tall list ${i} ${token}` })
			)
		);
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

		await page.goto(`/?q=${token}`);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(300);
		const boxes = await settledBoxes(page);
		expect(Math.max(...boxes.map((box) => box.y + box.height))).toBeGreaterThan(10_000);
		expectNoOverlap(boxes);
	}
);

test(
	'a broken cover becomes a text card',
	{ tag: ['@desktop-only', '@webkit-phone'] },
	async ({ page }) => {
		const token = uniqueToken();
		const broken = await createRecipe(page, { ...loadFixture(4), title: `Broken ${token}` });
		await uploadImage(page, broken.id, tinyPng([200, 120, 40], 400, 300));
		await Promise.all(
			[1, 2, 3].map((i) => createRecipe(page, { ...loadFixture(i), title: `Beside ${i} ${token}` }))
		);
		await page.route(`**/images/${broken.id}/**`, (route) => route.fulfill({ status: 404 }));

		await page.goto(`/?q=${token}`);
		const text = card(page, `Broken ${token}`);
		await expect(text.locator('svg[data-motif]')).toBeVisible();
		await expect(text.locator('img[src*="/images/"]')).toHaveCount(0);
		expectNoOverlap(await settledBoxes(page));
	}
);

test(
	'cards re-flow when the window crosses md',
	{ tag: ['@desktop-only', '@webkit-desktop'] },
	async ({ page }) => {
		const token = uniqueToken();
		await Promise.all(
			[1, 2, 3, 4, 5].map((i) =>
				createRecipe(page, { ...loadFixture(i), title: `Reflow ${i} ${token}` })
			)
		);

		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`/?q=${token}`);
		await expect(page.getByRole('main').getByRole('article')).toHaveCount(5);
		expectNoOverlap(await settledBoxes(page));

		await page.setViewportSize({ width: 360, height: 780 });
		const boxes = await settledBoxes(page);
		expectNoOverlap(boxes);
		expect(new Set(boxes.map((box) => box.x)).size).toBe(2);
	}
);

test(
	'cards re-flow when a filter shortens the list',
	// Phones have no row of every tag; see the suggestion tests.
	{ tag: ['@desktop-only', '@webkit-desktop'] },
	async ({ page }) => {
		const token = uniqueToken();
		const tag = `${token}a`;
		await Promise.all(
			[1, 2, 3, 4, 5, 6].map((i) =>
				createRecipe(page, {
					...loadFixture(i),
					title: `Shorten ${i} ${token}`,
					// Every other one keeps the tag, so the survivors start low in
					// their columns and must move up.
					tags: i % 2 === 0 ? [tag] : [`${token}b`]
				})
			)
		);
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
	}
);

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
	await page.evaluate(() => document.fonts.ready);

	for (const title of [`Gap ${token}`, `Gap plain ${token}`]) {
		const article = card(page, title);
		await expect(article.locator('[data-time]'), title).toBeVisible();
		// A phone's photo card leaves the tags out.
		const withTags = !(isMobile && title === `Gap ${token}`);
		await expect
			.poll(
				() =>
					article.evaluate(
						(el, { withTags, count }) => {
							const time = el.querySelector<HTMLElement>('[data-time]')!;
							const timeBox = time.getBoundingClientRect();
							const initials = el
								.querySelector('button[aria-label^="Added by"]')!
								.getBoundingClientRect();
							const facts = {
								timeWhole: time.scrollWidth <= time.clientWidth,
								marksAfterTime: initials.x >= timeBox.x + timeBox.width,
								marksInside: initials.right <= el.getBoundingClientRect().right
							};
							if (!withTags) return facts;
							const p = el.querySelector('p:has([data-tag])')!;
							const visible = [...p.querySelectorAll<HTMLElement>('[data-tag]')].filter(
								(tag) => getComputedStyle(tag).visibility === 'visible'
							);
							const right = p.getBoundingClientRect().right;
							const plus = p.querySelector<HTMLElement>('[data-more]')!;
							const more =
								getComputedStyle(plus).visibility === 'visible' ? plus.textContent : null;
							const shown = visible.length;
							return {
								...facts,
								tagsWhole: visible.every((tag) => tag.getBoundingClientRect().right <= right + 0.5),
								someTag: shown > 0,
								// The rest counted as "+n", or no count when all show.
								moreCounts: more === (shown < count ? `+${count - shown}` : null)
							};
						},
						{ withTags, count: tags.length }
					),
				{ message: title }
			)
			.toEqual({
				timeWhole: true,
				marksAfterTime: true,
				marksInside: true,
				...(withTags ? { tagsWhole: true, someTag: true, moreCounts: true } : {})
			});
	}
});

// Without time and tags the marks have no facts line: they end the last
// line - the subtitle's, or the title's without one - or stand below it,
// inside the card and never over the text; the subtitle keeps its width.
// Centered on a subtitle's last line, the marks are taller than it and may
// reach a few pixels into the line above's descender room, never further.
test(
	'a card without facts sets its marks after its last line',
	{ tag: '@webkit-phone' },
	async ({ page }) => {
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
		await page.evaluate(() => document.fonts.ready);

		for (const [title, text] of [
			[long, 'h3'],
			[sub, 'p.italic']
		]) {
			const article = card(page, title);
			await expect(article.locator('h3')).toBeVisible();
			await expect(article.locator('[data-time]')).toHaveCount(0);
			// Polled: right after mount the card can still be unmeasured (no cut,
			// no room for the marks yet). The observer measures it before that
			// frame paints, so the reader never sees it; a read in between does.
			const result = () =>
				article.evaluate((el, selector) => {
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
			await expect
				.poll(result, { message: title })
				.toEqual({ inside: true, below: true, overlaps: false, fullWidth: true });
		}
	}
);

// A title that fills its line leaves the marks no room on it: it breaks
// earlier instead, so they end its new last line, both of its layers break
// alike, and the card grows no taller than with the marks on a line below.
test(
	'a card without facts wraps its title early to keep its marks',
	// Sets its own width; the mobile project would run the same steps again.
	{ tag: ['@desktop-only', '@webkit-phone'] },
	async ({ page }) => {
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
	}
);

// On a 320px phone a word breaks to keep the marks on the last line, and a
// title cut at its third line leaves them room after its "…": they never
// stand on a line alone, never over the text, and the cut keeps the clamp.
test(
	'a card without facts keeps its marks on a broken or cut last line',
	// Sets its own width; the mobile project would run the same steps again.
	{ tag: ['@desktop-only', '@webkit-phone'] },
	async ({ page }) => {
		const token = uniqueToken();
		// One word, and 60 letters with no place to hyphenate.
		const titles = ['Linsensuppe', 'Qwrtzplkxv'.repeat(6)];
		await Promise.all(
			titles.map((_, i) =>
				createRecipe(page, {
					...loadFixture(2),
					prepMinutes: null,
					cookMinutes: null,
					tags: [],
					title: `Word${i} ${token}`,
					description: ''
				})
			)
		);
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
	}
);

// The cards measure themselves in ResizeObserver callbacks; none of them
// may change an observed size in the same pass, which the browser reports
// as a "ResizeObserver loop" error and delivers a frame late. Bare cards
// (titles that pad, wrap and cut), subtitled ones, ones with facts and
// photo cards.
test(
	'the cards settle without a ResizeObserver loop',
	// Sets its own widths; the mobile project would run the same steps again.
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const bare = { ...loadFixture(2), prepMinutes: null, cookMinutes: null, tags: [] };
		const titles = [
			'Kartoffelsalat nach Oma',
			'Linsensuppe',
			'Qwrtzplkxv'.repeat(6),
			"Grandmother's slow Sunday roast with dumplings and red cabbage and gravy"
		];
		await Promise.all(
			titles.flatMap((title, i) => [
				createRecipe(page, { ...bare, title: `Loop${i} ${token}`, description: '' }),
				createRecipe(page, { ...bare, title: `Sub${i} ${token}`, description: title }),
				createRecipe(page, {
					...loadFixture(2),
					title: `Facts${i} ${token}`,
					tags: [`${token}t`, `${title.slice(0, 8)}${token.slice(-3)}`]
				}),
				// A photo card's room above its title grows the card and its
				// photo's box: portrait and landscape, short and long titles.
				createRecipe(page, { ...loadFixture(3), title: `${title} ${token}` }).then((recipe) =>
					uploadImage(
						page,
						recipe.id,
						tinyPng([200, 120, 40], ...(i % 2 ? [300, 400] : [400, 300]))
					)
				)
			])
		);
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
		const errors = () =>
			page.evaluate(() => (window as unknown as { roErrors: string[] }).roErrors);
		await page.setViewportSize({ width: 390, height: 900 });
		await page.goto(`/?q=${token}`);
		await expect(page.getByRole('article')).toHaveCount(titles.length * 4);
		await page.evaluate(() => document.fonts.ready);
		for (const width of [390, 380, 360, 340, 320, 1440, 1280, 390]) {
			await page.setViewportSize({ width, height: 900 });
			// The page has the width, then the observers get their frames: a loop
			// error comes with the frame after the one that measured.
			await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
			await frames(page, 3);
			expect(await errors(), `${width}px`).toEqual([]);
		}
	}
);

// On a 320px phone the drawing is centered on the card and still stays 12px
// clear of the star's disc: every shape's outline is sampled against it.
test(
	'a text card’s drawing clears the star on a 320px phone',
	{ tag: ['@webkit-phone', '@mobile-only'] },
	async ({ page }) => {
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
					title: `${title} ${token}`,
					favorite: true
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
		await expect
			.poll(async () => {
				const drawn = await page
					.locator('svg[data-motif]')
					.evaluateAll((svgs) => svgs.map((svg) => (svg as SVGElement).dataset.motif));
				return new Set(drawn).size;
			})
			.toBe(11);
		await page.evaluate(() => document.fonts.ready);
		// Every drawing that comes closer than 12px to its star, once they rest.
		const tooClose = () =>
			page.evaluate(() =>
				[...document.querySelectorAll<HTMLElement>('article[data-card]')]
					.map((card) => {
						const svg = card.querySelector<SVGSVGElement>('svg[data-motif]')!;
						const star = card.querySelector('[data-card-star]')!.getBoundingClientRect();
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
					.filter(({ gap }) => !(gap >= 12))
			);
		await expect.poll(tooClose).toEqual([]);
	}
);

// A round mark in a rounded corner shares the corner's center (RecipeCard):
// the star sits as far from the card's right edge as from its top, the
// corner's radius.
test('the star is a disc on the card corner’s center', async ({ page, isMobile }) => {
	const token = uniqueToken();
	const recipe = await createRecipe(page, { ...loadFixture(3), title: `Corner ${token}` });
	await uploadImage(page, recipe.id, tinyPng([200, 120, 40], 400, 300));
	const plain = await createRecipe(page, { ...loadFixture(2), title: `Corner plain ${token}` });
	await starRecipe(page, recipe.id);
	await starRecipe(page, plain.id);
	await page.goto(`/?q=${token}`);

	for (const title of [`Corner ${token}`, `Corner plain ${token}`]) {
		const article = card(page, title);
		await expect(article.locator('[data-card-star]')).toBeVisible();
		// 24px in a phone's 24px corner, 30px in the 30px one from md up.
		const size = isMobile ? 24 : 30;
		await expect
			.poll(
				() =>
					article.evaluate((el) => {
						const box = el.getBoundingClientRect();
						const star = el.querySelector('[data-card-star]')!.getBoundingClientRect();
						const radius = parseFloat(getComputedStyle(el).borderTopRightRadius);
						const right = box.right - (star.x + star.width / 2) - radius;
						const top = star.y + star.height / 2 - box.y - radius;
						return {
							width: star.width,
							radius,
							centered: Math.abs(right) <= 0.5 && Math.abs(top) <= 0.5,
							off: { right, top }
						};
					}),
				{ message: title }
			)
			.toMatchObject({ width: size, radius: size, centered: true });
	}
});

test('back from a recipe returns to the same place in the list', async ({ page, isMobile }) => {
	const token = uniqueToken();
	// More than a page of 24, so the list needs "Load more" and the recipe
	// opened sits far down it.
	await Promise.all(
		Array.from({ length: 30 }, (_, i) =>
			createRecipe(page, {
				...loadFixture(i % 3),
				title: `Return ${String(i).padStart(2, '0')} ${token}`,
				tags: [token]
			})
		)
	);

	await page.goto(`/?tags=${token}`);
	await page.getByRole('button', { name: 'Load more' }).click();
	await expect(cards(page)).toHaveCount(30);
	await expect(page).toHaveURL(/page=2/);

	// Created at once, so in no set order: the third to last card on the list.
	const target = cards(page).filter({ hasText: (await cards(page).nth(27).textContent())! });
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

test.describe('with motion on', () => {
	// Only a page transition opens the gap below, and reduced motion runs none.
	test.use({ reducedMotion: 'no-preference' });

	test(
		'back while the recipe still opens shows the list',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			// The browser takes its picture of the old page before a view transition
			// updates it; under load that took long enough for a back to arrive in
			// between, and the recipe was drawn over the list the back had shown.
			// The recipe's update is held until the back is in, on any machine.
			await page.addInitScript(() => {
				const start = document.startViewTransition?.bind(document);
				if (!start) return;
				let release = () => {};
				const held = new Promise<void>((done) => (release = done));
				Object.assign(window, { releaseUpdate: () => release() });
				let first = true;
				document.startViewTransition = ((update: () => unknown) =>
					start(async () => {
						// The first client navigation is the card's.
						if (first) {
							first = false;
							await held;
						}
						await update();
					})) as typeof document.startViewTransition;
			});
			const token = uniqueToken();
			for (let i = 0; i < 3; i++) {
				await createRecipe(page, {
					...loadFixture(i),
					title: `Hasty ${i} ${token}`,
					tags: [token]
				});
			}
			await page.goto(`/?tags=${token}`);
			await expect(cards(page)).toHaveCount(3);

			await cards(page)
				.filter({ hasText: `Hasty 1 ${token}` })
				.click();
			await expect(page).toHaveURL(/\/recipes\//);
			await page.goBack();
			await expect(page).toHaveURL(new RegExp(`tags=${token}`));
			await page.evaluate(() =>
				(window as unknown as { releaseUpdate: () => void }).releaseUpdate()
			);

			// The list is still on screen at once; the recipe came only once the held
			// update ran, so the check waits for the transition to be over.
			await expect(page.locator('html[data-page-transition]')).toHaveCount(0);
			await expect(cards(page)).toHaveCount(3);
			await expect(page.getByRole('heading', { level: 1, name: `Hasty 1 ${token}` })).toHaveCount(
				0
			);
		}
	);
});

// The glides home (the app's back button, a drawn cover's two parts, a photo
// only while in view) are the `motion` project's; here, where each way back
// comes to rest.
test(
	'the back button on a touch screen leads home to the card',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		const token = uniqueToken();
		await createRecipe(page, { ...loadFixture(0), title: `Glide ${token}`, tags: [token] });
		await page.goto(`/?tags=${token}`);
		await expect(cards(page)).toHaveCount(1);

		await cards(page).click();
		await expect(page.getByRole('heading', { level: 1, name: `Glide ${token}` })).toBeVisible();
		await page.getByRole('button', { name: 'Back', exact: true }).click();
		// The URL changes before the overview has replaced the recipe; its heading has.
		await expect(page.getByRole('heading', { name: 'What are we cooking today?' })).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`tags=${token}`));
		await expect(cards(page)).toBeInViewport();
	}
);

// One width shows the drawing.
test(
	'a drawn cover shows on the recipe and back on its card',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		await createRecipe(page, { ...loadFixture(0), title: `Drawn ${token}`, tags: [token] });
		const card = page.getByRole('main').getByRole('article', { name: `Drawn ${token}` });

		await page.goto(`/?tags=${token}`);
		await expect(card.locator('[data-motif]')).toBeVisible();
		await card.click();
		await expect(page.getByRole('heading', { level: 1, name: `Drawn ${token}` })).toBeVisible();
		// The desktop's photo column draws it; the phone's band is hidden here.
		await expect(
			page.getByRole('main').locator('[data-motif]').filter({ visible: true }).first()
		).toBeVisible();

		await page.goBack();
		await expect(card.locator('[data-motif]')).toBeVisible();
	}
);

test(
	'the back button leads home from a recipe scrolled any way',
	{ tag: '@mobile-only' },
	async ({ page }) => {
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
			await expect(page.locator('[data-recipe-band] img')).toBeVisible();
			await page.evaluate((y) => window.scrollTo(0, y), y);
			await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
			await back.click();
			// The URL changes before the overview has replaced the recipe; its heading has.
			await expect(page.getByRole('heading', { name: 'What are we cooking today?' })).toBeVisible();
			await expect(page).toHaveURL(new RegExp(`tags=${token}`));
			await expect(cards(page), `scrolled ${y}`).toBeInViewport();
		}
	}
);
