import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyInput } from '#lib/api/recipes.js';
import type { RefineAnswer, RefineResult } from '#lib/api/refine.js';
import type { Pick } from '#lib/refine/bulk.js';
import { fromRecipe, isDirty, keptRows, validate, type RecipeForm } from './form';
import { applyRefine, rescales, type Choices } from './refine-apply';

/** The `refine` event the Go service wrote for the e2e stub. */
const happy: RefineResult = JSON.parse(
	readFileSync(new URL('../../../e2e/fixtures/refine/happy.sse', import.meta.url), 'utf8')
		.split('event: refine\n')[1]
		.split('\n')[0]
		.slice('data: '.length)
);

const form = (): RecipeForm => fromRecipe(happy.recipe);

/** Choices that take nothing: every pick on its safe side. */
function none(answer: RefineAnswer): Choices {
	const safe = (op: string): Pick => (op === 'add' ? 'off' : op === 'change' ? 'old' : 'keep');
	return {
		fields: Object.fromEntries(Object.keys(answer.fields).map((k) => [k, 'old'])),
		ingredients: answer.ingredients.map((c) => safe(c.op)),
		steps: answer.steps.map((c) => safe(c.op)),
		tags: answer.tags.map((c) => safe(c.op)),
		edits: new Map(),
		rescale: false
	};
}

/** Choices that take everything. */
function all(answer: RefineAnswer): Choices {
	const take = (op: string): Pick => (op === 'add' ? 'on' : op === 'change' ? 'new' : 'remove');
	return {
		fields: Object.fromEntries(Object.keys(answer.fields).map((k) => [k, 'new'])),
		ingredients: answer.ingredients.map((c) => take(c.op)),
		steps: answer.steps.map((c) => take(c.op)),
		tags: answer.tags.map((c) => take(c.op)),
		edits: new Map(),
		rescale: false
	};
}

const answer = (over: Partial<RefineAnswer>): RefineAnswer => ({
	fields: {},
	ingredients: [],
	steps: [],
	tags: [],
	unreadable: 0,
	...over
});

describe('applyRefine', () => {
	it('a changed row keeps its id and links', () => {
		const f = form();
		const senf = f.ingredientGroups[0].ingredients[1];
		const a = answer({
			ingredients: [
				{
					op: 'change',
					group: 0,
					ingredient: 1,
					value: { quantity: 3, unit: 'EL', name: 'Senf', note: 'scharf' },
					check: false
				}
			]
		});
		const applied = applyRefine(f, a, all(a));
		expect(f.ingredientGroups[0].ingredients[1]).toBe(senf);
		expect(senf).toMatchObject({ quantity: '3', unit: 'EL', name: 'Senf', note: 'scharf' });
		expect(f.steps[0].references.find((r) => r.word === 'Senf')?.ingredientId).toBe(senf.id);
		expect(applied).toMatchObject({ changed: 1, places: [`name:${senf.id}`] });
	});

	it('a deleted ingredient drops its links, in every step', () => {
		const f = form();
		const a = answer({ ingredients: [{ op: 'delete', group: 0, ingredient: 2, check: false }] });
		const applied = applyRefine(f, a, all(a));
		expect(f.ingredientGroups[0].ingredients.map((r) => r.name)).not.toContain('Speck');
		expect(f.steps[0].references.map((r) => r.word)).toEqual(['Senf']);
		expect(applied).toMatchObject({ changed: 1, removedRows: ['Speck'], places: [] });
		expect(validate(f)).toEqual({});

		// A row linked from two steps loses both links.
		const g = form();
		const row = g.ingredientGroups[0].ingredients[2];
		g.steps[1].references.push({ ...g.steps[0].references[1] });
		g.steps[0].references[1].ingredientId = row.id;
		g.steps[1].references[1].ingredientId = row.id;
		applyRefine(g, a, all(a));
		expect(g.steps.flatMap((s) => s.references).filter((r) => r.ingredientId === row.id)).toEqual(
			[]
		);
		expect(g.steps[0].references).toHaveLength(1);
	});

	it('a changed step gets a new id and keeps links whose phrase remains', () => {
		const f = form();
		const old = f.steps[1];
		const a = answer({
			steps: [
				{ op: 'change', step: 1, text: 'Rundum anbraten, mit Rotwein ablöschen und schmoren.' }
			]
		});
		const applied = applyRefine(f, a, all(a));
		expect(f.steps[1].id).not.toBe(old.id);
		expect(f.steps[1].references.map((r) => r.word)).toEqual(['Rotwein']);
		expect(f.steps[1].times).toEqual([]);
		expect(applied.places).toEqual([`step:${f.steps[1].id}`]);
	});

	it('a lost time and photo link go, the photo stays in the gallery', () => {
		const f = form();
		f.steps[1].photos = [{ phrase: 'anbraten', imageKey: 'img1' }];
		f.steps[2].photos = [{ phrase: 'abbinden', imageKey: 'img1' }];
		const a = answer({ steps: [{ op: 'change', step: 1, text: 'Mit Rotwein schmoren.' }] });
		applyRefine(f, a, all(a));
		expect(f.steps[1].times).toEqual([]);
		expect(f.steps[1].photos).toEqual([]);
		// The photo itself is the gallery's: another link to it stays.
		expect(f.steps[2].photos).toEqual([{ phrase: 'abbinden', imageKey: 'img1' }]);
	});

	it('duplicate ingredient names map by index, not name', () => {
		const f = form();
		f.ingredientGroups[0].ingredients[0].name = 'Salz';
		const [first, , , , second] = f.ingredientGroups[0].ingredients;
		const a = answer({
			ingredients: [
				{
					op: 'change',
					group: 0,
					ingredient: 4,
					value: { quantity: 1, unit: 'Prise', name: 'Salz', note: null },
					check: false
				}
			]
		});
		applyRefine(f, a, all(a));
		expect(second).toMatchObject({ quantity: '1', unit: 'Prise' });
		expect(first).toMatchObject({ quantity: '4', unit: '' });
	});

	it('indices skip blank rows, blank steps and empty groups', () => {
		const f = form();
		f.ingredientGroups.unshift({ id: 'blank', name: '', ingredients: [] });
		f.ingredientGroups[1].ingredients.unshift({
			id: 'b1',
			quantity: '',
			unit: '',
			name: '',
			note: ''
		});
		f.steps.unshift({ id: 's0', text: ' ', references: [], times: [], photos: [] });
		const a = answer({
			ingredients: [{ op: 'delete', group: 0, ingredient: 0, check: false }],
			steps: [{ op: 'delete', step: 0 }]
		});
		applyRefine(f, a, all(a));
		expect(f.ingredientGroups[1].ingredients.map((r) => r.name)).toEqual([
			'',
			'Senf',
			'Speck',
			'Gewürzgurken',
			'Salz'
		]);
		expect(f.steps.map((s) => s.id)).toContain('s0');
		expect(f.steps).toHaveLength(3);
	});

	it('puts adds after their row, at a group start and into a new group', () => {
		const f = form();
		const applied = applyRefine(f, happy.answer, all(happy.answer));
		expect(f.ingredientGroups.map((g) => g.name)).toEqual(['', 'Für die Soße', 'Zum Servieren']);
		expect(f.ingredientGroups[2].ingredients.map((r) => r.name)).toEqual(['Petersilie']);
		expect(f.steps.map((s) => s.text)).toEqual([
			'Speck und Gurken in Streifen schneiden.',
			happy.recipe.steps[0].text,
			happy.recipe.steps[1].text,
			'Soße mit Tomatenmark abbinden, mit Salz abschmecken und mit Petersilie bestreuen.'
		]);
		expect(f.servings).toBe('6');
		expect(f.tags).toEqual(['deftig', 'Sonntag', 'schmorgericht']);
		expect(applied.changed).toBe(7);
		expect(applied.removedRows).toEqual(['Gewürzgurken']);
		// Document order: fields, tags, rows, steps.
		expect(applied.places[0]).toBe('servings');
		expect(applied.places[1]).toBe('tags');

		const g = fromRecipe({ ...happy.recipe, ingredientGroups: happy.recipe.ingredientGroups });
		const start = answer({
			ingredients: [
				{
					op: 'add',
					group: 1,
					ingredient: -1,
					value: { quantity: 1, unit: null, name: 'Zwiebel', note: null },
					check: false
				}
			]
		});
		applyRefine(g, start, all(start));
		expect(g.ingredientGroups[1].ingredients.map((r) => r.name)).toEqual([
			'Zwiebel',
			'Rotwein',
			'Tomatenmark'
		]);
	});

	it('an apply that fills an empty form drops its blank row and step', () => {
		const f = fromRecipe(emptyInput());
		const a = answer({
			ingredients: [
				{
					op: 'add',
					group: 0,
					ingredient: -1,
					value: { quantity: 2, unit: null, name: 'Eier', note: null },
					check: false
				}
			],
			steps: [{ op: 'add', step: -1, text: 'Eier kochen.' }]
		});
		applyRefine(f, a, all(a));
		expect(f.ingredientGroups.map((g) => g.ingredients.map((r) => r.name))).toEqual([['Eier']]);
		expect(f.steps.map((s) => s.text)).toEqual(['Eier kochen.']);
	});

	it('puts a new group at the section start before a named first group', () => {
		const f = form();
		// The service sends -1 only then: an unnamed first group keeps the new one after it.
		f.ingredientGroups[0].name = 'Für die Rouladen';
		const dip = { quantity: 200, unit: 'g', name: 'Joghurt', note: null };
		const a = answer({
			ingredients: [
				{ op: 'add', group: -1, ingredient: -1, newGroup: 'Dip', value: dip, check: false }
			]
		});
		applyRefine(f, a, all(a));
		expect(f.ingredientGroups.map((g) => g.name)).toEqual([
			'Dip',
			'Für die Rouladen',
			'Für die Soße'
		]);
		expect(f.ingredientGroups[0].ingredients.map((r) => r.name)).toEqual(['Joghurt']);
		expect(validate(f)).toEqual({});
	});

	// ponytail: each pick alone, each pair and their complements, not all 2^n subsets
	// (seconds under load); go exhaustive if a three-way interaction ever bites.
	it('every small subset and its complement validates', () => {
		const rich: RefineAnswer = {
			...happy.answer,
			ingredients: [
				...happy.answer.ingredients,
				{ op: 'delete', group: 0, ingredient: 2, check: false },
				{
					op: 'add',
					group: 0,
					ingredient: 3,
					value: { quantity: null, unit: null, name: 'Pfeffer', note: null },
					line: 'Pfeffer',
					check: true
				}
			],
			steps: [
				...happy.answer.steps,
				{ op: 'change', step: 1, text: 'Rundum anbraten und schmoren.' },
				{ op: 'delete', step: 0 }
			],
			tags: [...happy.answer.tags, { op: 'delete', tag: 'Sonntag' }]
		};
		const untitled = { ...happy.recipe, title: '' };
		const titled: RefineAnswer = { ...rich, fields: { ...rich.fields, title: 'Rouladen' } };
		for (const [recipe, a] of [
			[happy.recipe, rich],
			[untitled, titled]
		] as const) {
			const yes = all(a);
			const no = none(a);
			const slots: [keyof Choices, string | number][] = [
				...Object.keys(a.fields).map((k): [keyof Choices, string] => ['fields', k]),
				...a.ingredients.map((_, n): [keyof Choices, number] => ['ingredients', n]),
				...a.steps.map((_, n): [keyof Choices, number] => ['steps', n]),
				...a.tags.map((_, n): [keyof Choices, number] => ['tags', n])
			];
			const full = (1 << slots.length) - 1;
			const small: number[] = [0];
			for (let i = 0; i < slots.length; i++) {
				small.push(1 << i);
				for (let j = i + 1; j < slots.length; j++) small.push((1 << i) | (1 << j));
			}
			const masks = [...new Set([...small, ...small.map((mask) => full ^ mask)])];
			for (const rescale of [false, true])
				for (const mask of masks) {
					const choices: Choices = { ...none(a), rescale };
					choices.fields = { ...no.fields };
					choices.ingredients = [...no.ingredients];
					choices.steps = [...no.steps];
					choices.tags = [...no.tags];
					slots.forEach(([slot, key], bit) => {
						if (!(mask & (1 << bit))) return;
						const target = choices[slot] as Record<string | number, Pick>;
						target[key] = (yes[slot] as Record<string | number, Pick>)[key];
					});
					const f = fromRecipe(recipe);
					applyRefine(f, a, choices);
					const problems = Object.keys(validate(f));
					const titleRefused = recipe.title === '' && choices.fields.title !== 'new';
					expect(problems, `mask ${mask}, rescale ${rescale}`).toEqual(
						titleRefused ? ['title'] : []
					);
					// Every index addressed a row the form still had.
					expect(
						keptRows(f)
							.rows.flat()
							.every((r) => r.name !== '')
					).toBe(true);
				}
		}
	});

	it('proposed title fills an empty one', () => {
		const f = fromRecipe({ ...happy.recipe, title: '' });
		const a = answer({ fields: { title: 'Rinderrouladen' } });
		const choices = all(a);
		applyRefine(f, a, choices);
		expect(f.title).toBe('Rinderrouladen');
		expect(validate(f)).toEqual({});
	});

	it('an edit wins over the proposal', () => {
		const f = form();
		const a = answer({
			fields: { servings: 6 },
			ingredients: [
				{
					op: 'add',
					group: 0,
					ingredient: 4,
					value: { quantity: 1, unit: null, name: 'Pfeffer', note: null },
					line: '1 Pfeffer',
					check: true
				}
			]
		});
		const choices = all(a);
		choices.edits.set('field:servings', '5');
		choices.edits.set('ingredient:0', { quantity: 2, unit: 'Prisen', name: 'Pfeffer', note: null });
		applyRefine(f, a, choices);
		expect(f.servings).toBe('5');
		const row = f.ingredientGroups[0].ingredients[5];
		expect(row).toMatchObject({ quantity: '2', unit: 'Prisen', name: 'Pfeffer' });
		expect(row.source).toBeUndefined();
	});

	it('rescale scales the chosen amounts, never adds or removed rows', () => {
		const f = form();
		const choices = all(happy.answer);
		choices.rescale = true;
		const list = rescales(f, happy.answer, choices);
		// Senf's chosen "New" 3 EL scales too (the model never rescales);
		// Gewürzgurken goes, Salz has no amount, Petersilie is an add.
		expect(list.map((r) => [r.name, r.from, r.to])).toEqual([
			['Rinderrouladen', '4', '6'],
			['Senf', '3', '4.5'],
			['Speck', '4', '6'],
			['Rotwein', '250', '375'],
			['Tomatenmark', '1', '1.5']
		]);
		const applied = applyRefine(f, happy.answer, choices);
		expect(applied.rescaled).toBe(5);
		const rows = f.ingredientGroups.flatMap((g) => g.ingredients);
		expect(rows.map((r) => [r.name, r.quantity])).toEqual([
			['Rinderrouladen', '6'],
			['Senf', '4.5'],
			['Speck', '6'],
			['Salz', ''],
			['Rotwein', '375'],
			['Tomatenmark', '1.5'],
			['Petersilie', '1']
		]);

		// An edited "New" amount wins and is what scales: 2 EL for 4 is 3 EL for 6.
		const g = form();
		const edit = { ...choices, edits: new Map(choices.edits) };
		edit.edits.set('ingredient:0', { quantity: 2, unit: 'EL', name: 'Dijonsenf', note: null });
		expect(rescales(g, happy.answer, edit)[1]).toEqual({
			id: g.ingredientGroups[0].ingredients[1].id,
			name: 'Dijonsenf',
			unit: 'EL',
			from: '2',
			to: '3'
		});
		applyRefine(g, happy.answer, edit);
		expect(g.ingredientGroups[0].ingredients[1]).toMatchObject({
			name: 'Dijonsenf',
			quantity: '3'
		});

		// Senf kept on "Old" scales its own amount.
		const kept = { ...choices, ingredients: ['old', 'remove', 'on'] as Pick[] };
		expect(rescales(form(), happy.answer, kept)[1]).toMatchObject({ from: '2', to: '3' });

		// Kept on "old" servings, or switched off, nothing is rescaled.
		const old = { ...choices, fields: { servings: 'old' as const } };
		expect(rescales(form(), happy.answer, old)).toEqual([]);
		expect(rescales(form(), happy.answer, { ...choices, rescale: false })).toEqual([]);
		// An edited servings count is the target.
		const edited = { ...choices, edits: new Map([['field:servings', '8']]) };
		expect(rescales(form(), happy.answer, edited)[0]).toMatchObject({ from: '4', to: '8' });
	});

	it('keeps a whole count of pieces whole, rounds a fraction or a measure as the control does', () => {
		const f = fromRecipe({
			...happy.recipe,
			ingredientGroups: [
				{
					name: null,
					ingredients: [
						{ quantity: 1, unit: null, name: 'Ei', note: null },
						{ quantity: 1, unit: 'Stück', name: 'Zwiebel', note: null },
						{ quantity: 0.5, unit: null, name: 'Zitrone', note: null },
						{ quantity: 1, unit: 'EL', name: 'Öl', note: null }
					]
				}
			]
		});
		const a = answer({ fields: { servings: 6 } });
		const list = rescales(f, a, { ...all(a), rescale: true });
		expect(list.map((r) => [r.name, r.to])).toEqual([
			['Ei', '2'],
			['Zwiebel', '2'],
			['Zitrone', '0.75'],
			['Öl', '1.5']
		]);
	});

	it('rescales a changed row by the unit the change gives it', () => {
		const f = fromRecipe({
			...happy.recipe,
			servings: 4,
			ingredientGroups: [
				{ name: null, ingredients: [{ quantity: 200, unit: 'g', name: 'Butter', note: null }] }
			]
		});
		const stueck = { quantity: 1, unit: 'Stück', name: 'Butter', note: null };
		const a = answer({
			fields: { servings: 6 },
			ingredients: [{ op: 'change', group: 0, ingredient: 0, value: stueck, check: false }]
		});
		const choices = { ...all(a), rescale: true };
		expect(rescales(f, a, choices)).toMatchObject([{ unit: 'Stück', from: '1', to: '2' }]);
		applyRefine(f, a, choices);
		expect(f.ingredientGroups[0].ingredients[0]).toMatchObject({ quantity: '2', unit: 'Stück' });
	});

	it('an edited step text wins over the proposal', () => {
		const f = form();
		const a = answer({
			steps: [
				{ op: 'change', step: 0, text: 'Die KI sagt so.' },
				{ op: 'add', step: 0, text: 'Neu von der KI.' }
			]
		});
		const choices = all(a);
		choices.edits.set('step:0', 'Ich sage so.');
		choices.edits.set('step:1', 'Mein neuer Schritt.');
		applyRefine(f, a, choices);
		expect(f.steps.slice(0, 2).map((s) => s.text)).toEqual(['Ich sage so.', 'Mein neuer Schritt.']);
	});

	it('rescales a form that lost a group since sending without throwing', () => {
		const f = form();
		f.ingredientGroups = [f.ingredientGroups[0]];
		const rotwein = { quantity: 300, unit: 'ml', name: 'Rotwein', note: null };
		const a = answer({
			fields: { servings: 6 },
			ingredients: [{ op: 'change', group: 1, ingredient: 0, value: rotwein, check: false }]
		});
		expect(() => rescales(f, a, { ...all(a), rescale: true })).not.toThrow();
	});

	it('counts a tag add only when the form lacks the tag', () => {
		const f = form();
		const a = answer({ tags: [{ op: 'add', tag: 'DEFTIG' }] });
		const applied = applyRefine(f, a, all(a));
		expect(f.tags).toEqual(['deftig', 'Sonntag']);
		expect(applied).toMatchObject({ changed: 0, places: [] });
	});

	it('removes a form tag with stray spaces, as the sent recipe held it trimmed', () => {
		const f = form();
		f.tags = ['deftig', ' Sonntag '];
		const a = answer({ tags: [{ op: 'delete', tag: 'Sonntag' }] });
		const applied = applyRefine(f, a, all(a));
		expect(f.tags).toEqual(['deftig']);
		expect(applied).toMatchObject({
			changed: 1,
			places: ['tags'],
			tags: [{ tag: 'Sonntag', op: 'delete' }]
		});
	});

	it('undo restores exactly', () => {
		const f = form();
		const snapshot = structuredClone(f);
		applyRefine(f, happy.answer, { ...all(happy.answer), rescale: true });
		expect(isDirty(f, snapshot)).toBe(true);
		Object.assign(f, structuredClone(snapshot));
		expect(isDirty(f, snapshot)).toBe(false);
	});

	it('unsure line sets source', () => {
		const f = form();
		const a = answer({
			ingredients: [
				{
					op: 'change',
					group: 0,
					ingredient: 1,
					value: { quantity: 3, unit: null, name: 'EL Senf', note: null },
					line: '3 EL Senf',
					check: true
				}
			]
		});
		applyRefine(f, a, all(a));
		expect(f.ingredientGroups[0].ingredients[1].source).toBe('3 EL Senf');
	});

	it('takes nothing when nothing is chosen', () => {
		const f = form();
		const snapshot = structuredClone(f);
		const applied = applyRefine(f, happy.answer, none(happy.answer));
		expect(isDirty(f, snapshot)).toBe(false);
		expect(applied).toEqual({
			changed: 0,
			rescaled: 0,
			removedRows: [],
			removedSteps: [],
			places: [],
			added: [],
			tags: []
		});
	});
});
