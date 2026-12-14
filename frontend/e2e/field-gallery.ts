import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
	expect,
	test,
	type Browser,
	type Locator,
	type Page,
	type TestInfo
} from '@playwright/test';
import { limits } from '../src/lib/api/limits.gen';
import type { Recipe, RecipeInput } from '../src/lib/api/recipes';
import {
	createRecipe,
	createUser,
	frames,
	loadFixture,
	login,
	openDialog,
	personalPlanId,
	stubOidc,
	uniqueToken,
	type Refusal
} from './helpers';

// The owner's evidence that every validated field scales: each one near and
// over its limit, with its format, count, server and bar states, at seven
// widths from 320 to 1920, light and dark, in German (English for the
// editor's basics). Only the `gallery` project runs it, which GALLERY=1 adds
// (see docs/memory/content/howtos/add-a-validated-field.mdx); it writes
// $GALLERY_DIR/<area>/<field>-<state>-<viewport>-<theme>.png and an
// index.html, and checks each count and bubble while it is there.
test.describe('gallery', () => {
	type State = 'near' | 'over' | 'format' | 'count' | 'server' | 'bar' | 'cap';
	/** What a state shows: the field it is about and anything else the picture needs. */
	type Shot = { field: Locator; also?: Locator[] };
	type Ctx = {
		page: Page;
		phone: boolean;
		recipe: (extra?: Partial<RecipeInput>) => Promise<Recipe>;
		list: () => Promise<string>;
		plan: () => Promise<string>;
	};
	type Entry = {
		area: string;
		field: string;
		/** Reaches the field from wherever the page is. */
		open?: (c: Ctx) => Promise<Locator>;
		/** Its length limit: `near` and `over` type to 90% and past it. */
		max?: number;
		/** How text goes in: `fill`, or typed into a rich editor. */
		input?: 'fill' | 'insert';
		/** What the field really holds, repeated to length; recipe prose otherwise. */
		sample?: string;
		lines?: boolean;
		/** A length checked without a count (a password). */
		quiet?: boolean;
		/** One of the editor's basics, shot in English as well. */
		basics?: boolean;
		states?: Partial<Record<Exclude<State, 'near' | 'over'>, (c: Ctx) => Promise<Shot>>>;
	};

	const viewports = [
		{ name: '320', width: 320, height: 640, mobile: true },
		{ name: '360', width: 360, height: 780, mobile: true },
		{ name: '412', width: 412, height: 915, mobile: true },
		{ name: '768', width: 768, height: 1024, mobile: true },
		{ name: '1024', width: 1024, height: 768, mobile: true },
		{ name: '1280', width: 1280, height: 900, mobile: false },
		{ name: '1920', width: 1920, height: 1080, mobile: false }
	] as const;
	const themes = ['light', 'dark'] as const;
	const dir = process.env.GALLERY_DIR ?? 'test-results/gallery';
	const L = limits;

	/** German prose of `n` code points, in lines for a text area. */
	function prose(n: number, lines = false) {
		const sentence = 'Die Zwiebeln fein würfeln und in Butter glasig dünsten. ';
		const line = lines ? sentence.trimEnd() + '\n' : sentence;
		return [...line.repeat(Math.ceil(n / line.length) + 1)].slice(0, n).join('');
	}
	/** `sample` repeated to `n` code points: a long value of the field's own kind. */
	const repeated = (sample: string, n: number) =>
		[...sample.repeat(Math.ceil(n / [...sample].length) + 1)].slice(0, n).join('');
	const link = (n: number) =>
		[...('https://www.beispiel.de/rezepte/' + 'ofengemuese-mit-feta-'.repeat(n))]
			.slice(0, n)
			.join('');

	async function put(entry: Entry, field: Locator, text: string) {
		if (entry.input === 'insert') {
			await field.focus();
			await field.page().keyboard.press('ControlOrMeta+a');
			await field.page().keyboard.insertText(text);
		} else {
			await field.fill(text);
		}
	}

	/**
	 * The room a single-line field's box takes, its margin included: the same
	 * empty and near full, since a counted box keeps its count's room from the
	 * first render and nothing below it moves while someone types. Null for a
	 * field that grows with its text.
	 */
	const room = (field: Locator) =>
		field.evaluate((el) => {
			const box = el.closest<HTMLElement>('[data-limit-box]');
			if (el.tagName !== 'INPUT' || !box) return null;
			return box.getBoundingClientRect().height + parseFloat(getComputedStyle(box).marginBottom);
		});

	const goto = async (c: Ctx, path: string) => {
		await c.page.goto(path);
		await c.page.getByRole('main').waitFor();
	};
	const byId = (c: Ctx, id: string) => c.page.locator(`#${id}`);
	const first = (c: Ctx, css: string) => c.page.locator(css).first();
	const mainMenu = (c: Ctx) =>
		c.page.getByRole('main').getByRole('button', { name: 'Weitere Aktionen' });
	const blurred = async (field: Locator, value: string) => {
		await field.fill(value);
		await field.blur();
		return { field };
	};
	const refuse = (location: string, code: Refusal['code'], limit?: number) => ({
		status: 422,
		contentType: 'application/problem+json',
		json: {
			title: 'Unprocessable Entity',
			status: 422,
			detail: 'validation failed',
			errors: [{ location, code, limit }] satisfies Refusal[]
		}
	});
	const saveEditor = (c: Ctx) =>
		c.page
			.getByRole('button', { name: /^(Speichern|Save)$/ })
			.first()
			.click();

	const newRecipe = async (c: Ctx) => goto(c, '/recipes/new');
	const editRecipe = async (c: Ctx, extra: Partial<RecipeInput>) => {
		const recipe = await c.recipe(extra);
		await goto(c, `/recipes/${recipe.slug}/edit`);
	};
	const noteOf = async (c: Ctx) => {
		const note = first(c, 'input[id^="ingredient-note-"]');
		const toggle = first(c, 'button[aria-controls^="ingredient-note-"]');
		await expect(note.or(toggle).filter({ visible: true }).first()).toBeVisible();
		// eslint-disable-next-line no-restricted-syntax -- the assertion above settled which of the two shows
		if (!(await note.isVisible())) await toggle.click();
		return note;
	};
	const listPage = async (c: Ctx) => goto(c, `/lists/${await c.list()}`);
	const renameList = async (c: Ctx) => {
		await listPage(c);
		await mainMenu(c).click();
		await c.page.getByRole('menuitem', { name: 'Umbenennen' }).click();
		return byId(c, 'rename-list-name');
	};
	const pasteList = async (c: Ctx) => {
		await listPage(c);
		await c.page.getByRole('button', { name: /^Mehrere hinzufügen/ }).click();
		return c.page.getByRole('dialog').getByRole('textbox', { name: 'Einkaufsliste als Text' });
	};
	const importList = async (c: Ctx) => {
		await goto(c, '/lists');
		if (c.phone) {
			await c.page.getByRole('button', { name: 'Neue Liste', exact: true }).click();
			await c.page
				.getByRole('dialog', { name: 'Neue Liste' })
				.getByRole('button', { name: /^Importieren/ })
				.click();
		} else {
			await c.page
				.getByRole('banner')
				.getByRole('button', { name: 'Liste importieren', exact: true })
				.click();
		}
		const dialog = c.page.getByRole('dialog', { name: 'Liste importieren' });
		await dialog.getByRole('textbox', { name: 'Einkaufsliste als Text' }).fill('Milch\nEier');
		await dialog.getByRole('button', { name: 'Eigenen Namen vergeben' }).click();
		return byId(c, 'list-import-name');
	};
	const toList = async (c: Ctx) => {
		const recipe = await c.recipe();
		await goto(c, `/recipes/${recipe.slug}`);
		await c.page.getByRole('button', { name: 'Auf die Einkaufsliste' }).first().click();
		const dialog = c.page.getByRole('dialog');
		const name = dialog.getByLabel('Name', { exact: true });
		const another = dialog.getByRole('button', { name: 'Neue Liste' });
		await expect(name.or(another).filter({ visible: true }).first()).toBeVisible();
		// eslint-disable-next-line no-restricted-syntax -- the assertion above settled which of the two shows
		if (!(await name.isVisible())) await another.click();
		return name;
	};
	const planPage = async (c: Ctx) => goto(c, `/plans/${await c.plan()}`);
	const renamePlan = async (c: Ctx) => {
		// A shared plan: the personal one keeps its name.
		const made = await c.page.request.post('/api/v1/meal-plans', {
			data: { name: 'Familienwoche' }
		});
		expect(made.ok()).toBe(true);
		await goto(c, `/plans/${((await made.json()) as { id: string }).id}`);
		await mainMenu(c).click();
		await c.page.getByRole('menuitem', { name: 'Umbenennen' }).click();
		return byId(c, 'rename-plan-name');
	};
	const planEntry = async (c: Ctx) => {
		await planPage(c);
		await c.page
			.getByRole('button', { name: 'Eintragen', exact: true })
			.filter({ visible: true })
			.click();
		return byId(c, 'plan-add-field');
	};
	const staple = async (c: Ctx) => {
		await planPage(c);
		await mainMenu(c).click();
		await c.page.getByRole('menuitem', { name: 'Haben wir immer' }).click();
		await c.page
			.getByRole('dialog', { name: 'Haben wir immer' })
			.getByRole('button', { name: 'Zutat hinzufügen' })
			.click();
		return byId(c, 'staple-search');
	};
	const diary = async (c: Ctx) => {
		const recipe = await c.recipe();
		await goto(c, `/recipes/${recipe.slug}`);
		await c.page.getByRole('tab', { name: /^Kommentare/ }).click();
		return c.page.getByPlaceholder('Was ist dir aufgefallen?');
	};
	const importRecipe = async (c: Ctx) => {
		await goto(c, '/');
		if (c.phone) {
			await c.page.getByRole('button', { name: 'Neu', exact: true }).click();
			await c.page
				.getByRole('dialog')
				.getByRole('button', { name: /^Importieren/ })
				.click();
		} else {
			await c.page
				.getByRole('banner')
				.getByRole('button', { name: 'Importieren', exact: true })
				.click();
		}
		return byId(c, 'import-field');
	};
	const settingsDialog = async (c: Ctx, path: string, trigger: string | RegExp, field: string) => {
		await goto(c, path);
		await openDialog(c.page, c.page.getByRole('button', { name: trigger }).first());
		return c.page.getByRole('dialog').getByLabel(field, { exact: true });
	};
	const newUser = (c: Ctx, field: string) =>
		settingsDialog(c, '/settings/users', 'Benutzer anlegen', field);
	const password = (c: Ctx) => settingsDialog(c, '/settings', 'Passwort ändern', 'Neues Passwort');
	/**
	 * Mail and sign-in are the owner's pages alone, and `admin` is the one
	 * owner: it is switched to German for the rest of the run, which the
	 * gallery, run on its own, can afford (the helpers sign `admin` in through
	 * the API and read no text).
	 */
	const asOwner = async (c: Ctx) => {
		await c.page.context().clearCookies();
		await login(c.page);
		const de = await c.page.request.patch('/api/v1/auth/me/profile', { data: { locale: 'de' } });
		expect(de.ok(), await de.text()).toBe(true);
	};
	const mailDialog = async (c: Ctx, field: string, save?: 'refuse') => {
		await asOwner(c);
		await c.page.route('**/api/v1/settings/mail', (route) =>
			route.request().method() === 'GET'
				? route.fulfill({
						json: {
							source: 'settings',
							host: 'mail.beispiel.de',
							port: 587,
							security: 'starttls',
							username: 'rezepte',
							passwordSet: true,
							from: 'rezepte@beispiel.de',
							fromName: '',
							publicUrlMissing: false
						}
					})
				: save
					? route.fulfill(refuse('body.from', 'not_email'))
					: route.fallback()
		);
		await goto(c, '/settings/mail');
		await openDialog(
			c.page,
			c.page.getByRole('button', { name: /^(Bearbeiten|Mail-Versand einrichten)$/ }).first()
		);
		return byId(c, field);
	};
	const signIn = async (c: Ctx, field: string) => {
		await asOwner(c);
		await goto(c, '/settings/sign-in');
		await openDialog(
			c.page,
			c.page.getByRole('button', { name: /^(Anmeldung einrichten|Bearbeiten)$/ }).first()
		);
		return byId(c, field);
	};
	const dialogBar = async (c: Ctx, field: Locator, save: string) => {
		const dialog = c.page.getByRole('dialog');
		await dialog.getByRole('button', { name: save, exact: true }).click();
		const bar = dialog.locator('[data-problem-bar]');
		await expect(bar).toBeVisible();
		// The buttons under the bar belong in the picture, whole.
		const button = dialog.getByRole('button', { name: save, exact: true });
		return { field: bar, also: [field, button] };
	};

	const recipeLimit = L['create-recipe'];
	const entries: Entry[] = [
		// The recipe editor.
		{
			area: 'editor',
			field: 'title',
			basics: true,
			max: recipeLimit.title.maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-title'))
		},
		{
			area: 'editor',
			field: 'description',
			basics: true,
			max: recipeLimit.description.maxLength,
			lines: true,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-description')),
			states: {
				bar: async (c) => {
					await newRecipe(c);
					await byId(c, 'editor-title').fill('Ofengemüse');
					await first(c, 'input[id^="ingredient-name-"]').fill('Kürbis');
					const field = byId(c, 'editor-description');
					await field.fill(prose(recipeLimit.description.maxLength + 312, true));
					await saveEditor(c);
					const bar = c.page.locator('[data-problem-bar]');
					await expect(bar).toBeVisible();
					return { field: bar };
				}
			}
		},
		{
			area: 'editor',
			field: 'source-name',
			basics: true,
			max: recipeLimit.sourceName.maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-sourceName'))
		},
		{
			area: 'editor',
			field: 'source-url',
			basics: true,
			max: recipeLimit.sourceUrl.maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-sourceUrl')),
			states: {
				format: async (c) => (
					await newRecipe(c),
					blurred(byId(c, 'editor-sourceUrl'), 'www.beispiel.de/rezept')
				)
			}
		},
		{
			area: 'editor',
			field: 'servings',
			basics: true,
			states: {
				format: async (c) => (await newRecipe(c), blurred(byId(c, 'editor-servings'), '120'))
			}
		},
		{
			area: 'editor',
			field: 'prep-minutes',
			basics: true,
			states: {
				format: async (c) => (await newRecipe(c), blurred(byId(c, 'editor-prepMinutes'), '2000'))
			}
		},
		{
			area: 'editor',
			field: 'cook-minutes',
			basics: true,
			states: {
				format: async (c) => (await newRecipe(c), blurred(byId(c, 'editor-cookMinutes'), '2000'))
			}
		},
		{
			area: 'editor',
			field: 'tag',
			basics: true,
			max: recipeLimit['tags[]'].maxLength,
			open: async (c) => (await newRecipe(c), byId(c, 'editor-tags')),
			states: {
				count: async (c) => {
					await editRecipe(c, { tags: Array.from({ length: 20 }, (_, i) => `schlagwort${i}`) });
					return { field: byId(c, 'editor-tags') };
				}
			}
		},
		{
			area: 'editor',
			field: 'group-name',
			sample: 'Für den Mürbeteig ',
			max: recipeLimit['ingredientGroups[].name'].maxLength,
			open: async (c) => (await newRecipe(c), first(c, 'input[id^="ingredient-group-name-"]')),
			states: {
				count: async (c) => {
					await editRecipe(c, {
						ingredientGroups: Array.from({ length: 20 }, (_, i) => ({
							name: `Gruppe ${i + 1}`,
							ingredients: [{ quantity: 1, unit: 'g', name: 'Salz', note: null }]
						}))
					});
					return { field: byId(c, 'ingredient-group-add') };
				}
			}
		},
		{
			area: 'editor',
			field: 'ingredient-quantity',
			states: {
				format: async (c) => (
					await newRecipe(c),
					blurred(first(c, 'input[id^="ingredient-quantity-"]'), '-2')
				)
			}
		},
		{
			area: 'editor',
			field: 'ingredient-unit',
			sample: 'gehäufte Esslöffel ',
			max: recipeLimit['ingredientGroups[].ingredients[].unit'].maxLength,
			open: async (c) => (await newRecipe(c), first(c, 'input[id^="ingredient-unit-"]')),
			states: {
				server: async (c) => {
					const recipe = await c.recipe({
						ingredientGroups: [
							{
								name: 'Teig',
								ingredients: [{ quantity: 200, unit: 'g', name: 'Mehl', note: null }]
							},
							{
								name: 'Guss',
								ingredients: [{ quantity: 1, unit: 'Becher', name: 'Sahne', note: null }]
							}
						]
					});
					await c.page.route(`**/api/v1/recipes/${recipe.id}`, (route) =>
						route.request().method() === 'PUT'
							? route.fulfill(
									refuse('body.ingredientGroups[1].ingredients[0].unit', 'too_long', 30)
								)
							: route.fallback()
					);
					await goto(c, `/recipes/${recipe.slug}/edit`);
					await saveEditor(c);
					const field = c.page.locator('input[id^="ingredient-unit-"]').nth(1);
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				}
			}
		},
		{
			area: 'editor',
			field: 'ingredient-name',
			max: recipeLimit['ingredientGroups[].ingredients[].name'].maxLength,
			open: async (c) => (await newRecipe(c), first(c, 'input[id^="ingredient-name-"]')),
			states: {
				count: async (c) => {
					await editRecipe(c, {
						ingredientGroups: [
							{
								name: 'Alles',
								ingredients: Array.from({ length: 100 }, (_, i) => ({
									quantity: i + 1,
									unit: 'g',
									name: `Zutat ${i + 1}`,
									note: null
								}))
							}
						]
					});
					return { field: first(c, 'button[id^="ingredient-add-"]') };
				}
			}
		},
		{
			area: 'editor',
			field: 'ingredient-note',
			max: recipeLimit['ingredientGroups[].ingredients[].note'].maxLength,
			open: async (c) => (await newRecipe(c), noteOf(c))
		},
		{
			area: 'editor',
			field: 'step',
			max: recipeLimit['steps[].text'].maxLength,
			input: 'insert',
			open: async (c) => (
				await newRecipe(c),
				c.page.getByRole('textbox', { name: 'Schritt 1', exact: true })
			),
			states: {
				count: async (c) => {
					await editRecipe(c, {
						steps: Array.from({ length: 50 }, (_, i) => ({
							text: `Schritt Nummer ${i + 1}.`,
							references: [],
							times: []
						}))
					});
					return { field: byId(c, 'step-add') };
				}
			}
		},

		// Shopping.
		{
			area: 'shopping',
			field: 'item-quantity',
			states: {
				format: async (c) => (await listPage(c), blurred(byId(c, 'list-add-quantity'), '200000'))
			}
		},
		{
			area: 'shopping',
			field: 'item-unit',
			sample: 'gehäufte Esslöffel ',
			max: L['add-shopping-item'].unit.maxLength,
			open: async (c) => (await listPage(c), byId(c, 'list-add-unit'))
		},
		{
			area: 'shopping',
			field: 'item-text',
			max: L['add-shopping-item'].text.maxLength,
			open: async (c) => (await listPage(c), byId(c, 'list-add-name'))
		},
		{
			area: 'shopping',
			field: 'rename-list',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['rename-shopping-list'].name.maxLength,
			open: renameList,
			states: {
				server: async (c) => {
					await c.page.route('**/api/v1/shopping-lists/*', (route) =>
						route.request().method() === 'PATCH'
							? route.fulfill(refuse('body.name', 'too_long', 80))
							: route.fallback()
					);
					const field = await renameList(c);
					await field.fill('Wocheneinkauf');
					await c.page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				}
			}
		},
		{
			area: 'shopping',
			field: 'new-list-page',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['create-shopping-list'].name.maxLength,
			open: async (c) => (await goto(c, '/lists/new'), byId(c, 'list-new-name'))
		},
		{
			area: 'shopping',
			field: 'new-list-picker',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['create-shopping-list'].name.maxLength,
			open: toList
		},
		{
			area: 'shopping',
			field: 'pasted-list',
			max: L['import-shopping-list'].text.maxLength,
			lines: true,
			open: pasteList,
			states: {
				count: async (c) => {
					const field = await pasteList(c);
					await field.fill(Array.from({ length: 201 }, (_, i) => `Artikel ${i + 1}`).join('\n'));
					await c.page
						.getByRole('dialog')
						.getByRole('button', { name: 'Hinzufügen', exact: true })
						.click();
					return { field };
				}
			}
		},
		{
			area: 'shopping',
			field: 'import-list-name',
			sample: 'Wocheneinkauf fürs Sommerfest ',
			max: L['import-shopping-list'].name.maxLength,
			open: importList
		},

		// The meal plan.
		{
			area: 'plan',
			field: 'new-plan',
			sample: 'Familienwoche im Ferienhaus am See ',
			max: L['create-meal-plan'].name.maxLength,
			open: async (c) => (await goto(c, '/plans/new'), byId(c, 'plan-new-name'))
		},
		{
			area: 'plan',
			field: 'rename-plan',
			sample: 'Familienwoche im Ferienhaus am See ',
			max: L['rename-meal-plan'].name.maxLength,
			open: renamePlan
		},
		{
			area: 'plan',
			field: 'entry-note',
			max: L['add-meal-plan-entry'].title.maxLength,
			open: planEntry
		},
		{
			area: 'plan',
			field: 'staple',
			max: L['set-meal-plan-staple'].name.maxLength,
			open: staple
		},

		// The kitchen diary and the imports.
		{
			area: 'diary-import',
			field: 'diary-entry',
			max: L['add-comment'].body.maxLength,
			lines: true,
			open: diary,
			states: {
				server: async (c) => {
					await c.page.route('**/api/v1/recipes/*/comments', (route) =>
						route.request().method() === 'POST'
							? route.fulfill(refuse('body.body', 'invalid_characters'))
							: route.fallback()
					);
					const field = await diary(c);
					await field.fill('Mit weniger Zucker war es besser.');
					await c.page.getByRole('button', { name: 'Senden' }).click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				}
			}
		},
		{
			area: 'diary-import',
			field: 'import-link',
			max: L['create-recipe-draft'].url.maxLength,
			open: importRecipe
		},
		{
			area: 'diary-import',
			field: 'import-text',
			max: L['create-recipe-draft'].text.maxLength,
			lines: true,
			open: importRecipe
		},
		{
			area: 'diary-import',
			field: 'zip-import',
			states: {
				format: async (c) => {
					await goto(c, '/settings/transfer');
					await c.page.locator('#import input[type="file"]').setInputFiles({
						name: 'rezepte.zip',
						mimeType: 'application/zip',
						buffer: Buffer.from('kein zip')
					});
					const bubble = byId(c, 'import-file-error');
					await expect(bubble).toBeVisible();
					return {
						field: c.page.locator('#import-drop'),
						also: [bubble]
					};
				}
			}
		},

		// Settings, accounts, tokens and sign-in.
		{
			area: 'settings',
			field: 'display-name',
			sample: 'Johanna Müller-Lüdenscheid ',
			max: L['update-own-profile'].displayName.maxLength,
			open: async (c) => {
				await goto(c, '/settings');
				await c.page.getByRole('button', { name: 'Namen ändern' }).click();
				return c.page.getByLabel('Anzeigename');
			}
		},
		{
			area: 'settings',
			field: 'own-email',
			sample: 'johanna.mueller-luedenscheid@kochclub-',
			max: L['update-own-profile'].email.maxLength,
			open: (c) => settingsDialog(c, '/settings', 'E-Mail ändern', 'E-Mail')
		},
		{
			area: 'settings',
			field: 'new-password',
			sample: 'korrekt-Pferd-Batterie-Heftklammer-',
			max: L['change-own-password'].password.maxLength,
			open: password,
			states: {
				format: async (c) => blurred(await password(c), 'kurz'),
				bar: async (c) => dialogBar(c, await password(c), 'Speichern')
			}
		},
		{
			area: 'settings',
			field: 'username',
			sample: 'johanna.mueller-luedenscheid.',
			max: L['create-user'].username.maxLength,
			open: (c) => newUser(c, 'Benutzername'),
			states: {
				server: async (c) => {
					const field = await newUser(c, 'Benutzername');
					await field.fill('admin');
					await c.page
						.getByRole('dialog')
						.getByRole('button', { name: 'Anlegen', exact: true })
						.click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				},
				bar: async (c) => dialogBar(c, await newUser(c, 'Benutzername'), 'Anlegen')
			}
		},
		{
			area: 'settings',
			field: 'user-display-name',
			sample: 'Johanna Müller-Lüdenscheid ',
			max: L['create-user'].displayName.maxLength,
			open: (c) => newUser(c, 'Anzeigename')
		},
		{
			area: 'settings',
			field: 'user-email',
			sample: 'johanna.mueller-luedenscheid@kochclub-',
			max: L['create-user'].email.maxLength,
			open: async (c) => (await newUser(c, 'Benutzername'), c.page.locator('#new-user-email'))
		},
		{
			area: 'settings',
			field: 'token-name',
			sample: 'Kalender auf dem Küchentablet ',
			max: L['create-api-token'].name.maxLength,
			open: (c) => settingsDialog(c, '/settings/api', 'Token erstellen', 'Name')
		},
		{
			area: 'settings',
			field: 'mail-from',
			states: {
				format: async (c) =>
					blurred(await mailDialog(c, 'mail-from'), 'Rezepte <rezepte@beispiel.de>'),
				server: async (c) => {
					const field = await mailDialog(c, 'mail-from', 'refuse');
					await c.page
						.getByRole('dialog')
						.getByRole('button', { name: 'Speichern', exact: true })
						.click();
					await expect(field).toHaveAttribute('aria-invalid', 'true');
					return { field };
				},
				bar: async (c) => {
					const field = await mailDialog(c, 'mail-from');
					await field.fill('');
					const host = c.page.locator('#mail-host');
					await host.fill('');
					// On a phone only the open field nearest the bar fits with it.
					return dialogBar(c, host, 'Speichern');
				}
			}
		},
		{
			area: 'settings',
			field: 'mail-port',
			states: { format: async (c) => blurred(await mailDialog(c, 'mail-port'), '70000') }
		},
		{
			area: 'settings',
			field: 'sign-in',
			states: {
				bar: async (c) => {
					const field = await signIn(c, 'sign-in-issuer');
					await field.fill('');
					const client = c.page.locator('#sign-in-client-id');
					await client.fill('');
					return dialogBar(c, client, 'Speichern');
				}
			}
		},
		{
			area: 'settings',
			field: 'login',
			states: {
				server: async (c) => {
					await c.page.context().clearCookies();
					await c.page.route('**/api/v1/auth/login', (route) =>
						route.fulfill(refuse('body.username', 'too_long', 64))
					);
					// CI's Dex adds a button under the form; the gallery shows the form alone.
					await stubOidc(c.page);
					await c.page.goto('/login');
					// The phone's cover holds the form behind its own button.
					const cover = c.page.locator('[data-auth-cover]');
					await expect(
						cover.or(c.page.getByLabel('Benutzername')).filter({ visible: true })
					).toHaveCount(1);
					// eslint-disable-next-line no-restricted-syntax -- the assertion above settled which of the two shows
					if (await cover.isVisible())
						await cover.getByRole('button', { name: 'Anmelden' }).click();
					await c.page.getByLabel('Benutzername').fill('koch');
					await c.page.getByLabel('Passwort').fill('koch1234');
					await c.page.getByRole('button', { name: 'Anmelden' }).last().click();
					const bubble = byId(c, 'login-error');
					await expect(bubble).toBeVisible();
					return { field: c.page.getByLabel('Passwort'), also: [bubble] };
				}
			}
		},

		// Searches cap quietly at the server's limit: no count, no bubble.
		{
			area: 'search',
			field: 'overview',
			states: {
				cap: async (c) => {
					await goto(c, '/');
					const field = c.page.getByRole('combobox', { name: 'Rezepte durchsuchen' });
					await field.fill(prose(150));
					await expect.poll(async () => [...(await field.inputValue())].length).toBe(100);
					return { field, also: [field.locator('xpath=../..')] };
				}
			}
		},
		{
			area: 'search',
			field: 'palette',
			states: {
				cap: async (c) => {
					await goto(c, '/');
					await c.page.keyboard.press('ControlOrMeta+k');
					const field = c.page.getByRole('dialog').getByRole('combobox');
					await field.fill(prose(150));
					return { field, also: [field.locator('xpath=../..')] };
				}
			}
		}
	];

	const states = (entry: Entry): State[] => [
		...(entry.max !== undefined ? (['near', 'over'] as const) : []),
		...(Object.keys(entry.states ?? {}) as State[])
	];

	/**
	 * Scrolls the shot into view, checks it, and returns the rectangle to
	 * photograph: the field's box, its label, count, bubbles and `also`.
	 */
	async function inspect(page: Page, shot: Shot, counted: boolean) {
		const field = (await shot.field.elementHandle())!;
		const also = await Promise.all((shot.also ?? []).map(async (l) => (await l.elementHandle())!));
		return page.evaluate(
			([el, also, counted]) => {
				const box = el.closest('[data-limit-box]') ?? el;
				box.scrollIntoView({ block: 'center' });
				const pill = box.querySelector<HTMLElement>('[data-limit-pill]');
				if (pill && pill.dataset.state !== 'idle') {
					// With the room under it, as someone scrolled to the end sees it.
					pill.style.scrollMarginBlock = '12px';
					pill.scrollIntoView({ block: 'nearest' });
				}
				const ids = [...(el.getAttribute('aria-describedby') ?? '').split(/\s+/), `${el.id}-error`];
				const bubbles = [
					...new Set(
						ids
							.map((id) => (id ? document.getElementById(id) : null))
							.filter((b): b is HTMLElement => !!b?.matches('[data-field-bubble]'))
					)
				];
				// A box taller than the screen (a growing step, a full tag list):
				// its foot, where the count and the bubble are, is what shows.
				for (const b of bubbles) {
					b.style.scrollMarginBlock = '24px';
					b.scrollIntoView({ block: 'nearest' });
				}
				// Whether an element lies whole inside the view and its scrollers.
				const fits = (e: Element) => {
					let [top, bottom] = [0, innerHeight];
					for (let p = e.parentElement; p; p = p.parentElement)
						if (/auto|scroll/.test(getComputedStyle(p).overflowY)) {
							const r = p.getBoundingClientRect();
							[top, bottom] = [Math.max(top, r.top), Math.min(bottom, r.bottom)];
						}
					const r = e.getBoundingClientRect();
					return r.top >= top - 0.5 && r.bottom <= bottom + 0.5;
				};
				// A bar's shot shows its field, with label and bubble, above the
				// bar where both fit; a field or buttons that do not fit whole
				// stay out of the picture, not half in.
				const first = el.matches('[data-problem-bar]') ? also[0] : undefined;
				const firstParts: Element[] = [];
				if (first?.id) {
					also.at(-1)?.scrollIntoView({ block: 'nearest' });
					const firstBox = (first.closest('[data-limit-box]') ?? first) as HTMLElement;
					const firstLabel = document.querySelector(`label[for="${first.id}"]`);
					const firstBubble = document.getElementById(`${first.id}-error`);
					firstBox.style.scrollMarginTop = '48px';
					firstBox.scrollIntoView({ block: 'nearest' });
					if (firstBubble) {
						firstBubble.style.scrollMarginBottom = '16px';
						firstBubble.scrollIntoView({ block: 'nearest' });
					}
					if (fits(el) && (!firstLabel || fits(firstLabel)))
						firstParts.push(...[firstLabel, firstBubble].filter((e) => e !== null));
					else also.at(-1)?.scrollIntoView({ block: 'nearest' });
				}
				const shown = first ? also.filter(fits) : also;
				const last = also.at(-1);
				const cut = first && last && !fits(last) ? last.getBoundingClientRect().top : innerHeight;
				const label = el.id ? document.querySelector(`label[for="${el.id}"]`) : null;
				const vw = innerWidth;
				const vh = innerHeight;
				const failures: string[] = [];
				const fmt = (r: DOMRect) =>
					`${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}`;
				const meets = (
					a: DOMRect,
					b: { left: number; right: number; top: number; bottom: number }
				) =>
					a.left < b.right - 0.5 &&
					a.right > b.left + 0.5 &&
					a.top < b.bottom - 0.5 &&
					a.bottom > b.top + 0.5;

				if (document.documentElement.scrollWidth > vw)
					failures.push(
						`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`
					);

				const pillShown = !!pill && pill.dataset.state !== 'idle';
				if (counted && pillShown) {
					const p = pill!.getBoundingClientRect();
					// 1px for the whole pixels Chromium scrolls to.
					if (p.left < -1 || p.right > vw + 1 || p.top < -1 || p.bottom > vh + 1)
						failures.push(`the count leaves the viewport: ${fmt(p)}`);
					const scope = el.closest('[role="dialog"]') ?? document;
					const controls = scope.querySelectorAll<HTMLElement>(
						'button, a[href], input, textarea, select, [role="button"], [role="combobox"], [role="checkbox"], [contenteditable="true"]'
					);
					for (const c of controls) {
						if (c === el || c.contains(el) || el.contains(c)) continue;
						const style = getComputedStyle(c);
						// A bare icon button (a chevron at the box's end) shows only its
						// glyph; the count, which takes no taps, may hang under the rest
						// of its hit area.
						const glyph =
							style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
							style.borderTopWidth === '0px' &&
							style.boxShadow === 'none'
								? c.querySelector('svg')
								: null;
						const r = (glyph ?? c).getBoundingClientRect();
						if (
							r.width <= 2 ||
							r.height <= 2 ||
							style.visibility === 'hidden' ||
							style.opacity === '0'
						)
							continue;
						if (meets(p, r))
							failures.push(
								`the count ${fmt(p)} covers ${c.tagName.toLowerCase()} "${c.getAttribute('aria-label') ?? c.textContent?.trim().slice(0, 30) ?? c.id}" ${fmt(r)}`
							);
					}
					if (el.tagName === 'TEXTAREA') {
						const t = el.getBoundingClientRect();
						if (meets(p, { left: t.right - 14, right: t.right, top: t.top, bottom: t.bottom }))
							failures.push(`the count ${fmt(p)} sits in the scrollbar lane of ${fmt(t)}`);
					}
				}

				const target = box.getBoundingClientRect();
				for (const b of bubbles) {
					const r = b.getBoundingClientRect();
					if (r.left < -0.5 || r.right > vw + 0.5)
						failures.push(`the bubble ${b.id} leaves the viewport: ${fmt(r)}`);
					// Nothing lies over it (a suggestion list, a bar).
					const [cx, cy] = [r.left + r.width / 2, r.top + Math.min(r.height / 2, 20)];
					const hit = cy >= 0 && cy <= vh ? document.elementFromPoint(cx, cy) : null;
					if (hit && !b.contains(hit))
						failures.push(
							`the bubble ${b.id} lies under ${hit.tagName.toLowerCase()}#${hit.id} ${hit.className}`.slice(
								0,
								160
							)
						);
					const arrow = getComputedStyle(b, '::before');
					if (arrow.display !== 'none' && b.dataset.arrow !== 'none') {
						const x = r.left + parseFloat(arrow.left) + parseFloat(arrow.width) / 2;
						if (x < target.left || x > target.right)
							failures.push(
								`the arrow of ${b.id} at x=${Math.round(x)} misses its field ${fmt(target)}`
							);
					}
				}

				// A button in the bubble or the bar (a fix, "Next") keeps its label on one line inside it.
				// Not the field's own text actions: a drop zone's "choose a file"
				// grows its target past its line on purpose.
				const holders = [el.matches('[data-problem-bar]') ? el : null, ...bubbles, ...also];
				for (const holder of holders.filter((h) => h !== null))
					for (const button of holder.querySelectorAll('button'))
						if (
							button.scrollHeight > button.clientHeight + 1 ||
							button.scrollWidth > button.clientWidth + 1
						)
							failures.push(
								`the label of "${button.textContent?.trim()}" spills out of its button`
							);

				// An open suggestion list is part of what the field shows.
				const list = document.getElementById(el.getAttribute('aria-controls') ?? '');
				const parts = [
					box,
					label,
					pillShown ? pill : null,
					...bubbles,
					list,
					...shown,
					...firstParts
				].filter((e): e is Element => !!e && e.getBoundingClientRect().width > 0);
				const rects = parts.map((e) => e.getBoundingClientRect());
				const pad = 16;
				const left = Math.max(0, Math.min(...rects.map((r) => r.left)) - pad);
				const top = Math.max(0, Math.min(...rects.map((r) => r.top)) - pad);
				const right = Math.min(vw, Math.max(...rects.map((r) => r.right)) + pad);
				const bottom = Math.min(vh, cut, Math.max(...rects.map((r) => r.bottom)) + pad);
				return {
					failures,
					pill: pill?.dataset.state ?? null,
					bubbles: bubbles.length,
					clip: { x: left, y: top, width: right - left, height: bottom - top }
				};
			},
			[field, also, counted] as const
		);
	}

	async function gallery(
		browser: Browser,
		testInfo: TestInfo,
		area: string,
		vp: (typeof viewports)[number],
		theme: (typeof themes)[number],
		locale: 'de' | 'en'
	) {
		// eslint-disable-next-line no-restricted-syntax -- a photo tool, not a test: one area walks every field's states for minutes
		test.setTimeout(15 * 60_000);
		const context = await browser.newContext({
			baseURL: testInfo.project.use.baseURL,
			viewport: { width: vp.width, height: vp.height },
			deviceScaleFactor: 2,
			isMobile: vp.mobile,
			hasTouch: vp.mobile,
			colorScheme: theme,
			locale: locale === 'de' ? 'de-DE' : 'en-US'
		});
		await context.addInitScript((t) => localStorage.setItem('rezepte-theme', t), theme);
		const page = await context.newPage();
		// A state that cannot be reached fails on its own and the next one goes on.
		page.setDefaultTimeout(10_000);
		const username = `gal${uniqueToken()}`.slice(0, 20);
		await login(page);
		await createUser(page, { username, role: 'admin', locale });
		await page.context().clearCookies();
		await login(page, username);

		const fixture = loadFixture(0, 'de');
		let listId: string | undefined;
		const c: Ctx = {
			page,
			// Below `md` the bottom nav and its sheets take the top bar's place.
			phone: vp.width < 768,
			recipe: (extra = {}) =>
				createRecipe(page, {
					...fixture,
					title: `${fixture.title} ${uniqueToken()}`,
					steps: [{ text: 'Alles verrühren.', references: [], times: [] }],
					...extra
				}),
			list: async () => {
				if (listId) return listId;
				const made = await page.request.post('/api/v1/shopping-lists', {
					data: { name: 'Wochenmarkt' }
				});
				expect(made.ok()).toBe(true);
				return (listId = ((await made.json()) as { id: string }).id);
			},
			plan: async () => {
				return personalPlanId(page);
			}
		};

		const problems: string[] = [];
		const chosen = entries.filter(
			(e) =>
				e.area === area.replace(/-en$/, '') &&
				(locale === 'de' || e.basics) &&
				// GALLERY_ONLY=<field>,<field> photographs just those, while fixing one.
				(!process.env.GALLERY_ONLY || process.env.GALLERY_ONLY.split(',').includes(e.field))
		);
		for (const entry of chosen) {
			for (const state of states(entry)) {
				const name = `${entry.field}-${state}-${vp.name}-${theme}`;
				await test.step(name, async () => {
					try {
						await page.unrouteAll({ behavior: 'ignoreErrors' });
						let shot: Shot;
						if (state === 'near' || state === 'over') {
							const field = await entry.open!(c);
							await expect(field).toBeVisible();
							const empty = await room(field);
							const max = entry.max!;
							const n =
								state === 'near' ? Math.ceil(max * 0.9) : max + Math.max(12, Math.ceil(max * 0.05));
							const text = entry.sample
								? repeated(entry.sample, n)
								: /url|link/.test(entry.field)
									? link(n)
									: prose(n, entry.lines);
							await put(entry, field, text);
							if (state === 'near')
								expect
									.soft(await room(field), `${name}: nothing moves while typing`)
									.toEqual(empty);
							shot = { field };
						} else {
							shot = await entry.states![state]!(c);
						}
						// A text area shows its end, where the excess is; nothing is
						// selected (a refused sign-in selects its password) or hovered,
						// and every transition settled.
						await shot.field.evaluate((el) => {
							if (el instanceof HTMLTextAreaElement) el.scrollTop = el.scrollHeight;
							const at = document.activeElement;
							// An email field has no selection API and throws on it.
							if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement)
								try {
									at.setSelectionRange(at.value.length, at.value.length);
								} catch {
									/* nothing to clear */
								}
							getSelection()?.removeAllRanges();
						});
						await page.mouse.move(0, 0);
						// Every transition the state and the mouse-out started, run to its
						// end; an endless one (a spinner) and a scroll-driven one (a sheet's
						// dim) never finish.
						await frames(page);
						await page.evaluate(() =>
							Promise.all(
								document
									.getAnimations()
									.filter(
										(a) =>
											a.timeline === document.timeline &&
											a.effect?.getComputedTiming().iterations !== Infinity
									)
									.map((a) => a.finished.catch(() => {}))
							)
						);
						const seen = await inspect(page, shot, state === 'near' || state === 'over');
						if (state === 'near' && !entry.quiet)
							expect.soft(seen.pill, `${name}: the count shows`).toMatch(/neutral|warn/);
						if (state === 'over') {
							if (!entry.quiet) expect.soft(seen.pill, `${name}: the count is over`).toBe('over');
							expect.soft(seen.bubbles, `${name}: a bubble says why`).toBeGreaterThan(0);
						}
						expect.soft(seen.failures, name).toEqual([]);
						const png = await page.screenshot({ clip: seen.clip, animations: 'disabled' });
						const file = join(dir, area, `${name}.png`);
						mkdirSync(dirname(file), { recursive: true });
						writeFileSync(file, png);
						await testInfo.attach(name, { body: png, contentType: 'image/png' });
					} catch (error) {
						problems.push(`${name}: ${(error as Error).message.split('\n')[0]}`);
						// What the page showed instead, beside the shots, to see why.
						const file = join(dir, '_unreached', area, `${name}.png`);
						mkdirSync(dirname(file), { recursive: true });
						writeFileSync(file, await page.screenshot().catch(() => Buffer.alloc(0)));
					}
				});
			}
		}
		await context.close();
		expect(problems, 'states that could not be reached').toEqual([]);
	}

	const areas = [...new Set(entries.map((e) => e.area))];
	for (const area of [...areas, 'editor-en'])
		for (const vp of viewports)
			for (const theme of themes)
				test(`${area} at ${vp.name} in ${theme}`, async ({ browser }, testInfo) =>
					gallery(browser, testInfo, area, vp, theme, area.endsWith('-en') ? 'en' : 'de'));

	// Every worker writes it when done; the last one to finish has every shot.
	test.afterAll(() => {
		const sections = [...areas, 'editor-en'].map((area) => {
			const rows = entries
				.filter((e) => e.area === area.replace(/-en$/, '') && (!area.endsWith('-en') || e.basics))
				.map((e) => {
					const cells = states(e).map((state) => {
						const lines = themes.map((theme) => {
							const imgs = viewports.map((vp) => {
								const name = `${e.field}-${state}-${vp.name}-${theme}.png`;
								return existsSync(join(dir, area, name))
									? `<figure><img src="${area}/${name}"><figcaption>${name}</figcaption></figure>`
									: `<figure class="missing"><figcaption>${name} missing</figcaption></figure>`;
							});
							return `<div class="line">${imgs.join('')}</div>`;
						});
						return `<h4>${state}</h4>${lines.join('')}`;
					});
					return `<section class="field"><h3>${e.field}</h3>${cells.join('')}</section>`;
				});
			return `<section><h2>${area}</h2>${rows.join('')}</section>`;
		});
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, 'index.html'),
			`<!doctype html><meta charset="utf-8"><title>Field gallery</title><style>
body{font:14px system-ui;margin:24px;background:#f4f1ec;color:#222}
h2{margin-top:48px;border-bottom:2px solid #222}h3{margin:24px 0 4px}h4{margin:12px 0 4px;color:#666}
.line{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;margin-bottom:8px}
figure{margin:0}img{display:block;zoom:.5;border:2px solid #ccc;background:#fff}
figcaption{font:11px ui-monospace,monospace;color:#555;margin-top:2px}.missing figcaption{color:#b00}
</style><h1>Field gallery</h1>${sections.join('')}`
		);
	});
});
