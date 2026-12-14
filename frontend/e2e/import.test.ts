import { expect, test, type Page } from '@playwright/test';
// Type-only, like helpers.ts: the stubs below speak the app's own contract.
import type { RecipeDraft } from '../src/lib/api/drafts';
import {
	createFreshUser,
	createRecipe,
	devPassword,
	frames,
	isPhone,
	loadFixture,
	login,
	openImport,
	openLoginSheet,
	type Refusal,
	uniqueToken
} from './helpers';
import { stubAi } from './scan-helpers';

// Importing a recipe from a link or pasted text into an unsaved draft.
// Pasted text runs against the real service. A link cannot: the service
// refuses every address on its own network, the test server's included, and
// there is deliberately no switch - so link imports stub our own API answer.

test.beforeEach(async ({ page }) => {
	// Every test here imports without an AI model; ai-settings.test.ts sets
	// one on the shared instance while this file runs.
	await stubAi(page, { text: null, image: null });
	await login(page);
});

// The AI stub awaits `route.fetch()`; it must not outlive the page.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

function dialog(page: Page) {
	return page.getByRole('dialog', { name: 'Import recipe' });
}

function field(page: Page) {
	return dialog(page).getByLabel('Link or recipe text');
}

async function submit(page: Page) {
	await dialog(page).getByRole('button', { name: 'Import', exact: true }).click();
}

const linkedSoup: RecipeDraft = {
	recipe: {
		title: 'Linked soup',
		description: '',
		servings: 2,
		prepMinutes: null,
		cookMinutes: 30,
		sourceUrl: 'https://example.com/soup',
		sourceName: 'Example',
		tags: [],
		ingredientGroups: [
			{ name: null, ingredients: [{ quantity: 1, unit: 'l', name: 'broth', note: null }] }
		],
		steps: [{ text: 'Boil.', references: [], times: [] }]
	},
	review: [],
	suggestedTags: ['Soup', 'Quick'],
	photo: null,
	duplicate: {
		id: 'x',
		slug: 'linked-soup',
		title: 'Linked soup',
		createdBy: { id: 'u', username: 'mila', displayName: 'Mila', color: 'sage', avatarId: null }
	},
	truncated: false,
	cut: false
};

test(
	'pasted text becomes a recipe with a checked ingredient',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const title = `Imported ${uniqueToken()}`;
		await openImport(page);
		await field(page).fill(
			`${title}\nIngredients\n400 g flour\nsalt to taste\nMethod\nMix everything.`
		);
		await submit(page);

		await expect(page).toHaveURL('/recipes/new');
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title);
		// "salt to taste" has no amount the parser trusts, so it asks.
		await expect(page.getByText('1 ingredient to check')).toBeVisible();
		await page.getByRole('button', { name: 'Looks right' }).click();
		await expect(page.getByText('1 ingredient to check')).toHaveCount(0);

		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
		await expect(page.getByText('Mix everything.')).toBeVisible();
	}
);

test(
	'an import started on the new-recipe page fills its editor',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.goto('/recipes/new');
		const titleField = page.getByRole('textbox', { name: 'Title', exact: true });
		await expect(titleField).toHaveValue('');
		await page.keyboard.press('Control+k');
		await page
			.getByRole('dialog', { name: 'Command palette' })
			.getByRole('option', { name: 'Import recipe' })
			.click();
		const title = `Palette ${uniqueToken()}`;
		await field(page).fill(`${title}\nIngredients\n2 eggs\nMethod\nFry.`);
		await submit(page);

		await expect(dialog(page)).toHaveCount(0);
		await expect(page).toHaveURL('/recipes/new');
		await expect(titleField).toHaveValue(title);
		// The editor took the draft in place; no navigation, so no leave guard.
		await expect(page.getByRole('dialog')).toHaveCount(0);
	}
);

/** Imports pasted text through the palette, from whatever page is open. */
async function importFromPalette(page: Page, title: string) {
	await page.keyboard.press('Control+k');
	await page
		.getByRole('dialog', { name: 'Command palette' })
		.getByRole('option', { name: 'Import recipe' })
		.click();
	await field(page).fill(`${title}\nIngredients\n2 eggs\nMethod\nFry.`);
	await submit(page);
}

// An editor with unsaved changes asks before an import replaces it - on its
// own page as on /recipes/new - and the import waits for the answer.
for (const where of ['another recipe', 'the new-recipe page'] as const) {
	async function dirtyEditor(page: Page) {
		const titleField = page.getByRole('textbox', { name: 'Title', exact: true });
		if (where === 'another recipe') {
			const fixture = loadFixture(3);
			fixture.title = `Kept ${uniqueToken()}`;
			const recipe = await createRecipe(page, fixture);
			await page.goto(`/recipes/${recipe.slug}/edit`);
		} else {
			await page.goto('/recipes/new');
		}
		await expect(titleField).toBeVisible();
		const typed = `Typed ${uniqueToken()}`;
		await titleField.fill(typed);
		return { titleField, typed };
	}

	const discard = (page: Page) => page.getByRole('dialog', { name: 'Discard changes?' });

	test(
		`on ${where} with unsaved changes, Discard opens the import`,
		{ tag: '@desktop-only' },
		async ({ page }) => {
			const { titleField } = await dirtyEditor(page);
			const title = `Imported ${uniqueToken()}`;
			await importFromPalette(page, title);
			await discard(page).getByRole('button', { name: 'Discard' }).click();
			await expect(page).toHaveURL('/recipes/new');
			await expect(titleField).toHaveValue(title);
		}
	);

	test(
		`on ${where} with unsaved changes, Keep editing drops the import`,
		{ tag: '@desktop-only' },
		async ({ page }) => {
			const { titleField, typed } = await dirtyEditor(page);
			const url = page.url();
			await importFromPalette(page, `Imported ${uniqueToken()}`);
			await discard(page).getByRole('button', { name: 'Cancel' }).click();
			await expect(discard(page)).toHaveCount(0);
			await expect(page).toHaveURL(url);
			await expect(titleField).toHaveValue(typed);

			// Leave for real, then start a new recipe: the import is gone.
			await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
			await discard(page).getByRole('button', { name: 'Discard' }).click();
			await expect(page).not.toHaveURL(url);
			// The discard dialog still fading out swallows the shortcut.
			await expect(discard(page)).toHaveCount(0);
			// /recipes/new was loaded on its own, so leaving it steps back into the
			// document before it: the app starts over there, and a key pressed
			// before it is up goes nowhere.
			await page.getByRole('main').waitFor();
			await page.keyboard.press('Control+k');
			await page
				.getByRole('dialog', { name: 'Command palette' })
				.getByRole('option', { name: 'New recipe' })
				.click();
			await expect(page).toHaveURL('/recipes/new');
			await expect(titleField).toHaveValue('');
		}
	);
}

test('a link already in the collection says so and can be imported anyway', async ({ page }) => {
	await page.route('**/api/v1/recipe-drafts', (route) => route.fulfill({ json: linkedSoup }));
	await openImport(page);
	await field(page).fill('https://example.com/soup');
	await expect(dialog(page).getByText('to example.com')).toBeVisible();
	await submit(page);

	await expect(dialog(page).getByText('This recipe is already here:')).toBeVisible();
	// Only the notice speaks: the lead folds to screen readers while it shows
	// (the dialog's description stays) and returns with the field.
	const lead = dialog(page).getByText('From a website, a text or a photo.');
	await expect(lead).toHaveClass(/\bsr-only\b/);
	const leadId = await lead.getAttribute('id');
	await expect(dialog(page)).toHaveAttribute('aria-describedby', leadId!);
	await expect(dialog(page).getByRole('link', { name: 'View' })).toHaveAttribute(
		'href',
		'/recipes/linked-soup'
	);
	// Back returns to the field with the link still in it.
	await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
	await expect(field(page)).toHaveValue('https://example.com/soup');
	await expect(field(page)).toBeFocused();
	await expect(lead).not.toHaveClass(/\bsr-only\b/);
	await submit(page);
	await dialog(page).getByRole('button', { name: 'Import anyway' }).click();

	await expect(page).toHaveURL('/recipes/new');
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
		'Linked soup'
	);
	// New keywords are offered, never set: each one waits for a yes.
	await page.getByRole('button', { name: '2 suggestions' }).click();
	await page.getByRole('button', { name: 'Add Soup as a tag' }).click();
	await expect(page.getByRole('button', { name: '1 suggestion' })).toBeVisible();
	await expect(page.getByText('Soup', { exact: true })).toBeVisible();
});

// The top bar button reopens it within the fade-out, so desktop only; with
// motion on, as reduced motion has no fade to reopen into.
test(
	'the dialog reopened while it fades out still imports',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		const trigger = page.getByRole('banner').getByRole('button', { name: 'Import', exact: true });
		await openImport(page);
		await field(page).fill('kept');
		// Close, and reopen a frame into the 200 ms fade-out, before the dialog has
		// unmounted its form. In the page, since two Playwright calls take long
		// enough on a loaded machine for the fade to end in between.
		await trigger.evaluate(async (button) => {
			document.activeElement!.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
			);
			await new Promise(requestAnimationFrame);
			(button as HTMLElement).click();
		});
		// The same form came back, not a fresh one.
		await expect(field(page)).toHaveValue('kept');
		const title = `Reopened ${uniqueToken()}`;
		await field(page).fill(`${title}\nIngredients\n400 g flour\nMethod\nMix.`);
		await submit(page);
		await expect(page).toHaveURL('/recipes/new');
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title);
	}
);

test(
	'closing the dialog while it reads drops the draft',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		let release = () => {};
		const released = new Promise<void>((resolve) => (release = resolve));
		let answered = false;
		await page.route('**/api/v1/recipe-drafts', async (route) => {
			await released;
			await route.fulfill({ json: { ...linkedSoup, duplicate: null } }).catch(() => {});
			answered = true;
		});
		await openImport(page);
		await field(page).fill('https://example.com/soup');
		await submit(page);
		await expect(dialog(page).getByText('Reading example.com')).toBeVisible();
		await page.keyboard.press('Escape');
		// The answer arrives while the dialog is still fading out.
		release();
		await expect.poll(() => answered).toBe(true);
		await expect(dialog(page)).toHaveCount(0);
		await expect(page).toHaveURL('/');

		await page.keyboard.press('Control+k');
		await page
			.getByRole('dialog', { name: 'Command palette' })
			.getByRole('option', { name: 'New recipe' })
			.click();
		await expect(page).toHaveURL('/recipes/new');
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('');
	}
);

for (const [name, link, kept] of [
	['keeps the link', 'https://blog.example/spaetzle', true],
	// A source over 500 characters would fail the save; the editor gets none.
	['drops a link too long to keep', `https://blog.example/${'x'.repeat(500)}`, false]
] as const) {
	test(
		`a page without a recipe takes the text instead and ${name}`,
		{ tag: '@desktop-only' },
		async ({ page }) => {
			// Only the link is refused; the text that follows reaches the real service.
			await page.route('**/api/v1/recipe-drafts', async (route) => {
				if (!route.request().postDataJSON().url) return route.fallback();
				await route.fulfill({
					status: 422,
					json: {
						title: 'Unprocessable Entity',
						status: 422,
						detail: 'import failed',
						errors: [{ location: 'body.url', code: 'no_recipe' }] satisfies Refusal[]
					}
				});
			});
			await openImport(page);
			await field(page).fill(link);
			await submit(page);

			await expect(dialog(page).getByRole('alert')).toContainText(
				'blog.example has no recipe data to import'
			);
			// Nothing is lost: the calm notice every AI state shares, not the red of an error.
			await expect(dialog(page).getByRole('alert').locator('[data-notice]')).toBeVisible();
			await expect(field(page)).toHaveValue('');
			await expect(dialog(page).getByText('blog.example', { exact: true })).toBeVisible();

			const title = `Spaetzle ${uniqueToken()}`;
			await field(page).fill(`${title}\nIngredients\n500 g flour\n5 eggs\nMethod\nBeat the dough.`);
			await submit(page);
			await expect(page).toHaveURL('/recipes/new');
			await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title);
			await expect(page.getByRole('textbox', { name: 'Link', exact: true })).toHaveValue(
				kept ? link : ''
			);
		}
	);
}

// A phone's sheet never scrolls sideways: the source wraps under the
// toggle, and a long host is cut to one line. One phone width, so the
// desktop project checks it.
test(
	'the source of a page without a recipe fits a 360px phone',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 780 });
		await page.route('**/api/v1/recipe-drafts', async (route) => {
			if (!route.request().postDataJSON().url) return route.fallback();
			await route.fulfill({
				status: 422,
				json: {
					title: 'Unprocessable Entity',
					status: 422,
					detail: 'import failed',
					errors: [{ location: 'body.url', code: 'no_recipe' }] satisfies Refusal[]
				}
			});
		});
		for (const host of [
			'example.com',
			'essen-und-trinken.de',
			// Wider than the phone's row: only the cut keeps it on the screen.
			'die-besten-rezepte-aus-omas-schwaebischer-heimatkueche.example'
		]) {
			await test.step(host, async () => {
				await openImport(page);
				await field(page).fill(`https://${host}/spaetzle`);
				await submit(page);
				const source = dialog(page).getByText(host, { exact: true });
				await expect(source).toBeVisible();
				await expect(
					dialog(page).getByRole('button', { name: 'What should the text look like?' })
				).toBeVisible();
				const fits = () =>
					source.evaluate((chip) => {
						const body = chip.closest('[data-sheet-body]') ?? chip.closest('[role=dialog]')!;
						const row = chip.closest('div')!;
						const box = chip.getBoundingClientRect();
						const edge = row.getBoundingClientRect().right;
						return {
							overflow: body.scrollWidth - body.clientWidth,
							rowOverflow: row.scrollWidth - row.clientWidth,
							past: Math.max(0, Math.round(box.right - edge)),
							lines: Math.round(box.height / parseFloat(getComputedStyle(chip).lineHeight))
						};
					});
				await expect.poll(fits).toEqual({ overflow: 0, rowOverflow: 0, past: 0, lines: 1 });
				await expect(source).toHaveAttribute('title', host);
				await page.keyboard.press('Escape');
				await expect(dialog(page)).toHaveCount(0);
			});
		}
	}
);

test(
	'a link too long for the service says so on the field as it is typed',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openImport(page);
		const link = `https://blog.example/${'x'.repeat(2100)}`;
		await field(page).fill(link);
		const bubble = dialog(page).locator('#import-field-error');
		await expect(bubble).toContainText('121 characters too long');
		await expect(bubble).toContainText('at most 2,000 characters. Shorten the marked part.');
		// The part past the limit is marked behind the text.
		await expect(dialog(page).locator('mark.limit-excess')).toHaveText('x'.repeat(121));
		await expect(field(page)).toHaveAttribute('aria-invalid', 'true');
		await expect(field(page)).toHaveAttribute('aria-describedby', 'import-field-error');
		// Over the limit, Import sends nothing and the bubble stays.
		let sent = 0;
		page.on('request', (request) => {
			if (request.url().includes('/api/v1/recipe-drafts')) sent++;
		});
		await submit(page);
		await expect(bubble).toContainText('121 characters too long');
		await expect(field(page)).toHaveAttribute('aria-invalid', 'true');
		await frames(page);
		await expect(dialog(page).getByText('Reading')).toHaveCount(0);
		expect(sent).toBe(0);
		await field(page).fill('https://blog.example/short');
		await expect(bubble).toHaveCount(0);
		await expect(field(page)).not.toHaveAttribute('aria-invalid');
	}
);

test(
	'a length refusal from the service lands on the field',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.route('**/api/v1/recipe-drafts', (route) =>
			route.fulfill({
				status: 422,
				json: {
					status: 422,
					detail: 'validation failed',
					errors: [{ location: 'body.url', code: 'too_long', limit: 20 }] satisfies Refusal[]
				}
			})
		);
		await openImport(page);
		await field(page).fill('https://blog.example/a-long-recipe');
		await submit(page);
		const bubble = dialog(page).locator('#import-field-error');
		await expect(bubble).toContainText('At most 20 characters');
		await expect(bubble).toHaveCount(1);
		await expect(field(page)).toHaveAttribute('aria-invalid', 'true');
		await expect(field(page)).toHaveAttribute('aria-describedby', 'import-field-error');
		await field(page).fill('https://blog.example/b');
		await expect(bubble).toHaveCount(0);
	}
);

test('the example shows in the empty field, and behind the one help line', async ({ page }) => {
	await openImport(page);
	// A touch screen's keyboard would cover the sheet: the dialog takes the focus, a tap the field.
	if (!isPhone(test.info())) await expect(field(page)).toBeFocused();
	else {
		await expect(dialog(page)).toBeFocused();
		await expect(field(page)).not.toBeFocused();
	}
	await expect(field(page)).toHaveAttribute('placeholder', /Pancakes\nIngredients/);
	// Always there, so typing moves nothing; closed until asked.
	const toggle = dialog(page).getByRole('button', { name: 'What should the text look like?' });
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');

	await field(page).fill('Soup\nIngredients\n1 l water');
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await expect(dialog(page).locator('#import-example')).toContainText('200 g flour');

	// A link needs no example: toggle and example go.
	await field(page).fill('https://example.com/soup');
	await expect(toggle).toHaveCount(0);
	await expect(dialog(page).locator('#import-example')).toHaveCount(0);

	await test.step('an admin is offered the zip import in the dialog', async () => {
		await expect(dialog(page).getByRole('link', { name: 'Import a zip file' })).toHaveAttribute(
			'href',
			'/settings/transfer#import'
		);
	});
});

// The member half - no zip row - is in transfer.test.ts, beside the page it guards.
test(
	'the AI instruction copies from the dialog, with and without text',
	{ tag: '@desktop-only' },
	async ({ page, context }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await openImport(page);
		const copy = dialog(page).getByRole('button', { name: 'Copy AI instruction' });
		await copy.click();
		await expect(dialog(page).getByRole('button', { name: 'Copied' })).toBeVisible();
		await expect(dialog(page).getByRole('status').filter({ hasText: 'Copied' })).toBeAttached();
		const copied = await page.evaluate(() => navigator.clipboard.readText());
		expect(copied.startsWith('You write recipes for my recipe app')).toBe(true);
		expect(copied).toContain('Ingredients');
		await field(page).fill('Soup\nIngredients\n1 l broth');
		await expect(
			dialog(page).getByRole('button', { name: /Copy AI instruction|Copied/ })
		).toBeVisible();
	}
);

test(
	'an AI instruction that fails to load says so and loads again',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		let fail = true;
		await page.route('**/api/v1/ai/instructions/*', (route) =>
			fail ? route.abort() : route.fallback()
		);
		await openImport(page);
		const alert = dialog(page).getByRole('alert').filter({ hasText: 'could not be loaded' });
		await expect(alert).toBeVisible();
		await expect(dialog(page).getByRole('button', { name: 'Copy AI instruction' })).toHaveCount(0);
		fail = false;
		await alert.getByRole('button', { name: 'Try again' }).click();
		await expect(dialog(page).getByRole('button', { name: 'Copy AI instruction' })).toBeEnabled();
		await expect(alert).toHaveCount(0);
	}
);

// The "+" is the phone layout only.
test(
	'the phone "+" offers writing or importing a recipe',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.getByRole('button', { name: 'New', exact: true }).click();
		const sheet = page.getByRole('dialog', { name: 'New recipe' });
		await expect(sheet.getByRole('button', { name: /^Write it yourself/ })).toBeVisible();
		await sheet.getByRole('button', { name: /^Import/ }).click();
		await expect(field(page)).toBeVisible();
	}
);

// Share → Rezepte opens /import?url=…&text=…, which puts the link into the
// import dialog; reading waits for the member's press.
// The link import is stubbed for the reason given at the top of the file.
const sharedSoup = 'https://example.com/soup';

async function stubSoup(page: Page) {
	await page.route('**/api/v1/recipe-drafts', (route) =>
		route.fulfill({ json: { ...linkedSoup, duplicate: null } })
	);
}

// Chromium has its own launchQueue; the stub keeps the consumer for the test
// to call, as the OS would for a second share into the open window.
async function installLaunchQueue(page: Page) {
	await page.addInitScript(() => {
		const w = window as unknown as Record<string, unknown>;
		// Chromium has its own launchQueue; defineProperty beats the read-only one.
		Object.defineProperty(w, 'launchQueue', {
			value: { setConsumer: (consumer: unknown) => (w.__launch = consumer) }
		});
	});
}

async function launch(page: Page, path: string) {
	await page.evaluate(
		(href) =>
			(window as unknown as { __launch: (p: unknown) => void }).__launch({ targetURL: href }),
		new URL(path, page.url()).href
	);
}

test(
	'a shared link waits in the import dialog until Import',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		let drafts = 0;
		await page.route('**/api/v1/recipe-drafts', (route) => {
			drafts++;
			return route.fulfill({ json: { ...linkedSoup, duplicate: null } });
		});
		await page.goto(`/import?url=${encodeURIComponent(sharedSoup)}`);
		await expect(field(page)).toHaveValue(sharedSoup);
		await expect(page).toHaveURL('/');
		expect(drafts).toBe(0);
		await submit(page);
		await expect(page).toHaveURL('/recipes/new');
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
			'Linked soup'
		);
		// The /import entry was replaced: Back does not open the share again.
		// The imported draft is unsaved, so leaving it asks first.
		await page.goBack();
		await page
			.getByRole('dialog', { name: 'Discard changes?' })
			.getByRole('button', { name: 'Discard' })
			.click();
		await expect(page).toHaveURL('/');
		await expect(dialog(page)).toHaveCount(0);
	}
);

test(
	'a share while the import dialog is open replaces the field',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await installLaunchQueue(page);
		await stubSoup(page);
		await page.goto('/');
		await openImport(page);
		await field(page).fill('half typed');
		await launch(page, `/import?url=${encodeURIComponent(sharedSoup)}`);
		await expect(field(page)).toHaveValue(sharedSoup);
		await expect(page).toHaveURL('/');
	}
);

test(
	'a share while signed out waits in the dialog after sign-in',
	{ tag: '@desktop-only' },
	async ({ browser, page: own }) => {
		// A person of the test's own signs in through the form, never the shared admin.
		const username = await createFreshUser(own);
		const context = await browser.newContext();
		const page = await context.newPage();
		await stubSoup(page);
		await page.goto(`/import?text=${encodeURIComponent(`Look ${sharedSoup}`)}`);
		await expect(page).toHaveURL(/\/login/);
		// Not the login helper: it opens /login itself and would drop `next`.
		await openLoginSheet(page);
		await page.getByLabel('Username').fill(username);
		await page.getByLabel('Password').fill(devPassword(username));
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(field(page)).toHaveValue(sharedSoup);
		await context.close();
	}
);

test('a share into a dirty editor asks first', { tag: '@desktop-only' }, async ({ page }) => {
	await installLaunchQueue(page);
	await stubSoup(page);
	await page.goto('/recipes/new');
	const titleField = page.getByRole('textbox', { name: 'Title', exact: true });
	const typed = `Typed ${uniqueToken()}`;
	await titleField.fill(typed);
	await launch(page, `/import?url=${encodeURIComponent(sharedSoup)}`);
	const discard = page.getByRole('dialog', { name: 'Discard changes and import the link?' });
	await discard.getByRole('button', { name: 'Keep editing' }).click();
	await expect(discard).toHaveCount(0);
	await expect(page).toHaveURL('/recipes/new');
	await expect(titleField).toHaveValue(typed);
	await expect(dialog(page)).toHaveCount(0);
});
