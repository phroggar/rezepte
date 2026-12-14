import { expect, test } from '@playwright/test';
import {
	createRecipe,
	frames,
	loadFixture,
	login,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';

// The list stub awaits route.fetch(), which may still run when the test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

// What one overview load costs, in counts, never in time: a wall-clock
// budget measures the machine. Every card measures its title, subtitle,
// facts, tags and photo; all of that runs from one ResizeObserver, which
// reads every card before it writes any, so a delivery lays the overview
// out at most twice however many cards there are (`#lib/layout-pass`).

type Cost = {
	/** ResizeObservers that watch something inside a card. */
	observers: number;
	/** Per task that delivered resizes: the card observer's deliveries, and the forced layouts of `main`. */
	windows: { deliveries: number; forced: number }[];
	/** Callbacks waiting on `document.fonts.ready`. */
	fontWaits: number;
	/** Set while the test reads the page itself, which is no layout of the app's. */
	quiet: boolean;
};

// Runs in the page before the app. A forced layout is a layout read
// (`offset*`, `client*`, `scroll*`, a rect, a computed style) after a write
// inside `main` since the browser's own layout, which it does right before
// it delivers resizes. Writes to the off-flow measurer lay out only it.
function instrument() {
	const cost: Cost = { observers: 0, windows: [], fontWaits: 0, quiet: false };
	(window as unknown as { cost: Cost }).cost = cost;
	let dirty = false;
	let open: { deliveries: number; forced: number } | null = null;
	const inMain = (node: Node | null) =>
		!!node?.isConnected && !!document.querySelector('main')?.contains(node);
	const read = () => {
		if (dirty && open && !framed && !cost.quiet) open.forced++;
		dirty = false;
	};
	// A frame callback is not a delivery: the JS masonry places the cards in
	// one, once per frame (`RecipeGrid`), and a slow frame can fall inside
	// a delivery's window.
	let framed = false;
	const frame = window.requestAnimationFrame;
	window.requestAnimationFrame = (callback) =>
		frame((time) => {
			framed = true;
			try {
				callback(time);
			} finally {
				framed = false;
			}
		});
	const owners = new WeakMap<object, Element>();
	const wrap = (
		proto: object,
		name: string,
		kind: 'get' | 'set' | 'call',
		target?: (self: never) => Node | null
	) => {
		const desc = Object.getOwnPropertyDescriptor(proto, name);
		if (!desc) return;
		const touched = (self: unknown) => {
			const node = target ? target(self as never) : (self as Node);
			if (inMain(node)) dirty = true;
		};
		if (kind === 'get' && desc.get) {
			const get = desc.get;
			Object.defineProperty(proto, name, {
				...desc,
				get() {
					read();
					return get.call(this);
				}
			});
		} else if (kind === 'set' && desc.set) {
			const set = desc.set;
			Object.defineProperty(proto, name, {
				...desc,
				set(v: unknown) {
					touched(this);
					set.call(this, v);
				}
			});
		} else if (kind === 'call' && typeof desc.value === 'function') {
			const fn = desc.value;
			Object.defineProperty(proto, name, {
				...desc,
				value(this: unknown, ...args: unknown[]) {
					touched(this);
					return fn.apply(this, args);
				}
			});
		}
	};
	for (const n of ['offsetWidth', 'offsetHeight', 'offsetParent', 'offsetTop', 'offsetLeft'])
		wrap(HTMLElement.prototype, n, 'get');
	for (const n of ['scrollHeight', 'scrollWidth', 'clientHeight', 'clientWidth'])
		wrap(Element.prototype, n, 'get');
	for (const proto of [Element.prototype, Range.prototype]) {
		for (const n of ['getBoundingClientRect', 'getClientRects']) {
			const fn = (proto as unknown as Record<string, () => unknown>)[n];
			(proto as unknown as Record<string, unknown>)[n] = function (this: unknown) {
				read();
				return fn.call(this);
			};
		}
	}
	const computed = window.getComputedStyle;
	window.getComputedStyle = function (element: Element, pseudo?: string | null) {
		const style = computed.call(window, element, pseudo);
		return new Proxy(style, {
			get(target, prop) {
				const value = Reflect.get(target, prop);
				if (prop === 'getPropertyValue')
					return (name: string) => {
						read();
						return target.getPropertyValue(name);
					};
				if (typeof value === 'function') return value.bind(target);
				read();
				return value;
			}
		});
	};
	// Inline style: remember whose declaration it is.
	for (const proto of [HTMLElement.prototype, SVGElement.prototype]) {
		const desc = Object.getOwnPropertyDescriptor(proto, 'style')!;
		const get = desc.get!;
		Object.defineProperty(proto, 'style', {
			...desc,
			get() {
				const style = get.call(this) as CSSStyleDeclaration;
				owners.set(style, this as Element);
				return style;
			}
		});
	}
	const owner = (self: object) => owners.get(self) ?? null;
	const probe = document.createElement('div').style;
	for (
		let p = Object.getPrototypeOf(probe);
		p && p !== Object.prototype;
		p = Object.getPrototypeOf(p)
	) {
		for (const n of Object.getOwnPropertyNames(p)) wrap(p, n, 'set', owner);
		for (const n of ['setProperty', 'removeProperty']) wrap(p, n, 'call', owner);
	}
	const parent = (self: Node) => self.parentNode;
	for (const n of ['appendChild', 'insertBefore', 'removeChild', 'replaceChild'])
		wrap(Node.prototype, n, 'call');
	for (const n of ['textContent', 'nodeValue']) wrap(Node.prototype, n, 'set');
	wrap(CharacterData.prototype, 'data', 'set');
	for (const proto of [Element.prototype, CharacterData.prototype])
		for (const n of ['after', 'before', 'remove', 'replaceWith']) wrap(proto, n, 'call', parent);
	for (const n of [
		'replaceChildren',
		'append',
		'prepend',
		'setAttribute',
		'removeAttribute',
		'toggleAttribute'
	])
		wrap(Element.prototype, n, 'call');
	for (const n of ['className', 'innerHTML']) wrap(Element.prototype, n, 'set');
	const classes = Object.getOwnPropertyDescriptor(Element.prototype, 'classList')!;
	Object.defineProperty(Element.prototype, 'classList', {
		...classes,
		get() {
			const list = classes.get!.call(this) as DOMTokenList;
			owners.set(list, this as Element);
			return list;
		}
	});
	for (const n of ['add', 'remove', 'toggle', 'replace'])
		wrap(DOMTokenList.prototype, n, 'call', owner);

	const fonts = Object.getOwnPropertyDescriptor(FontFaceSet.prototype, 'ready')!;
	const counted = new WeakSet<Promise<FontFaceSet>>();
	Object.defineProperty(FontFaceSet.prototype, 'ready', {
		...fonts,
		get() {
			const ready = fonts.get!.call(this) as Promise<FontFaceSet>;
			if (counted.has(ready)) return ready;
			counted.add(ready);
			const then = ready.then;
			ready.then = function (this: Promise<FontFaceSet>, ...args) {
				cost.fontWaits++;
				return then.apply(this, args) as never;
			} as typeof ready.then;
			return ready;
		}
	});

	const close = () => {
		if (open) cost.windows.push(open);
		open = null;
	};
	// A task queued before the window's timeout runs inside the window: an
	// image's load or error (the stubbed cards' covers 404) and a font's
	// arrival lay the cards out again, but are no delivery's cost. Each one
	// ends the window; these listeners come before the app's.
	for (const type of ['load', 'error']) window.addEventListener(type, close, true);
	document.fonts.addEventListener('loadingdone', close);

	const Observer = window.ResizeObserver;
	window.ResizeObserver = class extends Observer {
		counted = false;
		constructor(callback: ResizeObserverCallback) {
			super((entries, observer) => {
				if (!open) {
					// The browser laid out right before it delivered. The window
					// ends with the task, after the writes it set off and the
					// deliveries those caused.
					dirty = false;
					const window_ = (open = { deliveries: 0, forced: 0 });
					setTimeout(() => {
						if (open === window_) close();
					});
				}
				if ((observer as unknown as { counted: boolean }).counted) open.deliveries++;
				callback(entries, observer);
			});
		}
		observe(target: Element, options?: ResizeObserverOptions) {
			if (!this.counted && target.parentElement?.closest('main article')) {
				this.counted = true;
				cost.observers++;
			}
			super.observe(target, options);
		}
	};
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

test(
	'60 cards lay out from one observer, twice at most per delivery',
	{ tag: ['@webkit-phone', '@desktop-only'] },
	async ({ page }) => {
		const token = uniqueToken();
		const made = [];
		for (const i of [1, 2, 3]) {
			made.push(await createRecipe(page, { ...loadFixture(i), title: `Cost ${i} ${token}` }));
		}
		await uploadImage(page, made[0].id, tinyPng([200, 120, 40], 400, 300));
		// One observer makes the counts independent of the list's length, so a
		// short list proves them: per-card observers made 290 to 364 here.
		const n = 60;
		await page.route(
			(url) => url.pathname === '/api/v1/recipes',
			async (route) => {
				const body = await (await route.fetch()).json();
				const items = Array.from({ length: n }, (_, i) => {
					const source = body.items[i % body.items.length];
					return {
						...source,
						id: `${source.id.slice(0, -4)}${String(i).padStart(4, '0')}`,
						slug: `${source.slug}-${i}`,
						title: `${source.title} ${i}`
					};
				});
				await route.fulfill({ json: { ...body, items, total: n, limit: n } });
			}
		);
		// The web fonts arrive only once the cards are in, as on a slow line:
		// that costs one more pass, not one per measured element.
		let release = () => {};
		const fontsIn = new Promise<void>((done) => (release = done));
		await page.route('**/*.woff2', async (route) => {
			await fontsIn;
			await route.continue();
		});
		await page.addInitScript(instrument);
		// Not the load event: it waits for the held fonts.
		await page.goto(`/?q=${token}`, { waitUntil: 'commit' });
		const cost = () => page.evaluate(() => (window as unknown as { cost: Cost }).cost);
		await expect(page.getByRole('main').locator('article')).toHaveCount(n);
		await expect.poll(async () => (await cost()).windows.length).toBeGreaterThan(0);
		release();
		await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe('loaded');
		// Settled: the fonts' pass has run (its ResizeObserver reports a frame later).
		await frames(page);

		const { observers, windows, fontWaits } = await cost();
		expect(observers, 'observers watching inside a card').toBe(1);
		// The measurer keeps no copy between fits: no card's title outside the list.
		const copies = await page.evaluate(
			(title) =>
				[...document.querySelectorAll('h3, a, p')].filter(
					(el) => !el.closest('main') && el.textContent?.includes(title)
				).length,
			`Cost 1 ${token}`
		);
		expect(copies, 'card titles outside the list').toBe(0);
		// Each delivery reads every card before it writes: one layout for the
		// writes it leaves, one for a measure attached again after them.
		for (const { deliveries, forced } of windows) {
			expect(forced, 'layouts of the overview per delivery').toBeLessThanOrEqual(
				2 * Math.max(1, deliveries)
			);
		}
		// The search bar waits for the fonts too; the cards add one pass, where
		// each measured element used to wait on its own (about 1,400).
		expect(fontWaits, 'callbacks waiting on the web fonts').toBeLessThan(5);
	}
);
