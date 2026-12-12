import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyInput, type Person, type Recipe, type RecipeInput } from '#lib/api/recipes.js';
import {
	anchorId,
	applyReview,
	applyServerErrors,
	errorAnchors,
	fieldsOf,
	fromRecipe,
	isBlank,
	isDirty,
	keptRows,
	newGroup,
	newId,
	newIngredient,
	newStep,
	normalizeTag,
	parseNumber,
	photoErrors,
	presentReferences,
	sectionOfError,
	sectionsWithErrors,
	serverFieldKey,
	toInput,
	validate,
	type RecipeForm
} from './form';
import { describe as describeProblem } from '#lib/validation/messages.js';
import { rules } from '#lib/validation/fields.js';

// Most of this file doesn't care about the locale, so it stays at the
// default 'en' throughout (reset before every test below); only the
// quantity-formatting tests further down switch it, the same mock shape as
// format.test.ts uses.
let locale: 'en' | 'de' = 'en';
vi.mock('#lib/paraglide/runtime.js', () => ({
	getLocale: () => locale,
	experimentalStaticLocale: undefined
}));

beforeEach(() => {
	locale = 'en';
});

function baseInput(overrides: Partial<RecipeInput> = {}): RecipeInput {
	return {
		title: 'Zitronen-Tarte',
		description: 'Frisch und sauer.',
		servings: 8,
		prepMinutes: 30,
		cookMinutes: 45,
		sourceUrl: 'https://example.test/tarte',
		sourceName: 'Omas Kochbuch, S. 42',
		tags: ['dessert', 'backen'],
		ingredientGroups: [
			{
				name: 'Teig',
				ingredients: [
					{ quantity: 250, unit: 'g', name: 'Mehl', note: 'gesiebt' },
					{ quantity: 1.5, unit: 'TL', name: 'Salz', note: null }
				]
			}
		],
		steps: [
			{ text: 'Mehl mischen.', references: [], times: [] },
			{ text: 'Backen.', references: [], times: [] }
		],
		editPolicy: 'default',
		...overrides
	};
}

/** A recipe whose one step links the word "Mehl" to the row in "Teig". */
function linkedInput(): RecipeInput {
	return baseInput({
		steps: [
			{
				text: 'Mehl mischen.',
				references: [{ word: 'Mehl', groupName: 'Teig', ingredientName: 'Mehl' }],
				times: []
			}
		]
	});
}

/**
 * Rote Grütze: one ingredient name in two groups, the recipe the whole feature
 * was designed around. Its step links the word to the 50 g row in the custard.
 */
function ambiguousInput(): RecipeInput {
	return baseInput({
		ingredientGroups: [
			{ name: 'Grütze', ingredients: [{ quantity: 100, unit: 'g', name: 'Zucker', note: null }] },
			{
				name: 'Vanillesoße',
				ingredients: [{ quantity: 50, unit: 'g', name: 'Zucker', note: null }]
			}
		],
		steps: [
			{
				text: 'Zucker unterrühren.',
				references: [{ word: 'Zucker', groupName: 'Vanillesoße', ingredientName: 'Zucker' }],
				times: []
			}
		]
	});
}

/** A valid form, so a test only has to state the one thing it changes. */
function validForm(overrides: Partial<RecipeForm> = {}): RecipeForm {
	return { ...fromRecipe(baseInput()), ...overrides };
}

describe('newId', () => {
	it('never repeats an id', () => {
		const ids = [newId(), newId(), newGroup().id, newIngredient().id, newStep().id];
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe('isBlank', () => {
	it('treats empty and whitespace-only strings as blank', () => {
		expect(isBlank('')).toBe(true);
		expect(isBlank('   ')).toBe(true);
		expect(isBlank('\t\n')).toBe(true);
	});

	it('treats any other content as filled', () => {
		expect(isBlank('0')).toBe(false);
		expect(isBlank(' a ')).toBe(false);
	});
});

describe('parseNumber', () => {
	it('parses a decimal point', () => {
		expect(parseNumber('1.5')).toBe(1.5);
	});

	it('reads a comma as grouping or as a decimal by locale', () => {
		expect(parseNumber('1,000')).toBe(1000);
		expect(parseNumber('1,5')).toBe(1.5);
		locale = 'de';
		expect(parseNumber('1,5')).toBe(1.5);
	});

	it('ignores surrounding whitespace', () => {
		expect(parseNumber('  42  ')).toBe(42);
	});

	it('returns null for blank input', () => {
		expect(parseNumber('')).toBeNull();
		expect(parseNumber('   ')).toBeNull();
	});

	it('returns null for anything that is not a number', () => {
		expect(parseNumber('abc')).toBeNull();
		expect(parseNumber('1,5,5')).toBeNull();
		expect(parseNumber('--1')).toBeNull();
	});

	it('keeps the sign so validation can reject negatives', () => {
		expect(parseNumber('-3')).toBe(-3);
	});

	it('survives the number and null a number input can bind back', () => {
		expect(parseNumber(4)).toBe(4);
		expect(parseNumber(1.5)).toBe(1.5);
		expect(parseNumber(Number.NaN)).toBeNull();
		expect(parseNumber(null)).toBeNull();
	});
});

describe('normalizeTag', () => {
	it('trims and lower-cases', () => {
		expect(normalizeTag('  Dessert ')).toBe('dessert');
		expect(normalizeTag('BACKEN')).toBe('backen');
	});
});

describe('fromRecipe', () => {
	it('keeps the scalar fields, turning numbers into editable text', () => {
		const form = fromRecipe(baseInput());
		expect(form.title).toBe('Zitronen-Tarte');
		expect(form.description).toBe('Frisch und sauer.');
		expect(form.servings).toBe('8');
		expect(form.prepMinutes).toBe('30');
		expect(form.cookMinutes).toBe('45');
		expect(form.sourceUrl).toBe('https://example.test/tarte');
		expect(form.sourceName).toBe('Omas Kochbuch, S. 42');
		expect(form.tags).toEqual(['dessert', 'backen']);
	});

	it('renders null scalars as empty strings', () => {
		const form = fromRecipe(
			baseInput({ prepMinutes: null, cookMinutes: null, sourceUrl: null, sourceName: null })
		);
		expect(form.prepMinutes).toBe('');
		expect(form.cookMinutes).toBe('');
		expect(form.sourceUrl).toBe('');
		expect(form.sourceName).toBe('');
	});

	it('renders a fractional quantity with a decimal point in English', () => {
		const form = fromRecipe(baseInput());
		expect(form.ingredientGroups[0].ingredients[1].quantity).toBe('1.5');
	});

	it('renders a fractional quantity with a decimal comma in German', () => {
		locale = 'de';
		const form = fromRecipe(baseInput());
		expect(form.ingredientGroups[0].ingredients[1].quantity).toBe('1,5');
	});

	it("renders the stored quantity exactly, without formatQuantity's two-decimal rounding", () => {
		const precise = baseInput({
			ingredientGroups: [
				{
					name: 'Teig',
					ingredients: [{ quantity: 1.333, unit: 'TL', name: 'Salz', note: null }]
				}
			]
		});
		expect(fromRecipe(precise).ingredientGroups[0].ingredients[0].quantity).toBe('1.333');
		locale = 'de';
		expect(fromRecipe(precise).ingredientGroups[0].ingredients[0].quantity).toBe('1,333');
	});

	it('cuts an imported fraction to three decimals', () => {
		const third = baseInput({
			ingredientGroups: [
				{ name: 'Teig', ingredients: [{ quantity: 1 / 3, unit: 'TL', name: 'Salz', note: null }] }
			]
		});
		expect(fromRecipe(third).ingredientGroups[0].ingredients[0].quantity).toBe('0.333');
	});

	it('renders null ingredient fields as empty strings', () => {
		const form = fromRecipe(baseInput());
		expect(form.ingredientGroups[0].ingredients[1].note).toBe('');
	});

	it('gives every group, row and step a unique id', () => {
		const form = fromRecipe(baseInput());
		const ids = [
			...form.ingredientGroups.map((group) => group.id),
			...form.ingredientGroups.flatMap((group) => group.ingredients.map((row) => row.id)),
			...form.steps.map((step) => step.id)
		];
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('pads empty collections so there is always something to type into', () => {
		const form = fromRecipe(
			baseInput({
				ingredientGroups: [{ name: null, ingredients: [] }],
				steps: []
			})
		);
		expect(form.ingredientGroups[0].ingredients).toHaveLength(1);
		expect(form.ingredientGroups[0].ingredients[0].name).toBe('');
		expect(form.steps).toHaveLength(1);
		expect(form.steps[0].text).toBe('');
	});

	it('accepts a full Recipe, not just a RecipeInput', () => {
		const sam: Person = {
			id: 'u1',
			username: 'sam',
			displayName: 'Sam',
			color: 'amber',
			avatarId: null
		};
		const recipe: Recipe = {
			...baseInput(),
			id: 'r1',
			slug: 'zitronen-tarte',
			coverImageId: null,
			images: [],
			createdAt: '2026-09-17T10:00:00Z',
			createdBy: sam,
			updatedAt: '2026-09-17T10:00:00Z',
			updatedBy: sam,
			totalMinutes: null,
			favorite: false,
			tastyCount: 0,
			tastyBy: [],
			tasty: false,
			locked: false,
			canEdit: true,
			canDelete: true,
			canChangePolicy: true
		};
		expect(fromRecipe(recipe).title).toBe('Zitronen-Tarte');
	});
});

describe('fromRecipe(emptyInput())', () => {
	it('starts with one blank row, one blank step and no tags', () => {
		const form = fromRecipe(emptyInput());
		expect(form.title).toBe('');
		expect(form.servings).toBe('4');
		expect(form.tags).toEqual([]);
		expect(form.ingredientGroups).toHaveLength(1);
		expect(form.ingredientGroups[0].ingredients).toHaveLength(1);
		expect(form.steps).toHaveLength(1);
	});
});

describe('keptRows', () => {
	it('matches toInput', () => {
		const form = validForm();
		form.ingredientGroups[0].ingredients.splice(1, 0, newIngredient());
		form.ingredientGroups.splice(0, 0, newGroup());
		const named = { ...newGroup(), name: 'Deko' };
		named.ingredients = [];
		form.ingredientGroups.push(named);
		form.steps.splice(0, 0, newStep());
		const kept = keptRows(form);
		const input = toInput(form);
		expect(kept.groups.map((g) => g.name.trim() || null)).toEqual(
			input.ingredientGroups.map((g) => g.name)
		);
		expect(kept.rows.map((rows) => rows.map((r) => r.name.trim()))).toEqual(
			input.ingredientGroups.map((g) => g.ingredients.map((i) => i.name))
		);
		expect(kept.steps.map((s) => s.text.trim())).toEqual(input.steps.map((s) => s.text));
		// The ids map back onto the form's own rows.
		expect(kept.groups[0]).toBe(form.ingredientGroups[1]);
		expect(kept.rows[0][0]).toBe(form.ingredientGroups[1].ingredients[0]);
		expect(kept.steps[0]).toBe(form.steps[1]);
	});

	it('keeps the one empty group toInput sends for a recipe without rows', () => {
		const form = fromRecipe(emptyInput());
		const kept = keptRows(form);
		expect(toInput(form).ingredientGroups).toEqual([{ name: null, ingredients: [] }]);
		expect(kept.groups).toEqual([form.ingredientGroups[0]]);
		expect(kept.rows).toEqual([[]]);
	});
});

describe('toInput', () => {
	it('round-trips a recipe unchanged', () => {
		const input = baseInput();
		expect(toInput(fromRecipe(input))).toEqual(input);
	});

	it('strips the client-side ids', () => {
		const result = toInput(validForm());
		expect(JSON.stringify(result)).not.toContain('"id"');
	});

	it('trims every string', () => {
		const form = validForm({ title: '  Tarte  ', description: '  kurz  ' });
		form.ingredientGroups[0].name = '  Teig  ';
		form.ingredientGroups[0].ingredients[0].name = '  Mehl  ';
		const result = toInput(form);
		expect(result.title).toBe('Tarte');
		expect(result.description).toBe('kurz');
		expect(result.ingredientGroups[0].name).toBe('Teig');
		expect(result.ingredientGroups[0].ingredients[0].name).toBe('Mehl');
	});

	it('converts blank optional strings to null', () => {
		const form = validForm({ sourceUrl: '   ', sourceName: '  ' });
		form.ingredientGroups[0].name = '';
		form.ingredientGroups[0].ingredients[0].unit = '';
		form.ingredientGroups[0].ingredients[0].note = '  ';
		const result = toInput(form);
		expect(result.sourceUrl).toBeNull();
		expect(result.sourceName).toBeNull();
		expect(result.ingredientGroups[0].name).toBeNull();
		expect(result.ingredientGroups[0].ingredients[0].unit).toBeNull();
		expect(result.ingredientGroups[0].ingredients[0].note).toBeNull();
	});

	it('sends exactly the number validate passed', () => {
		const form = validForm();
		const row = form.ingredientGroups[0].ingredients[0];
		row.quantity = '1,000';
		expect(validate(form)[`quantity:${row.id}`]).toBeUndefined();
		expect(toInput(form).ingredientGroups[0].ingredients[0].quantity).toBe(1000);
		row.quantity = '1,5';
		expect(validate(form)[`quantity:${row.id}`]).toBeUndefined();
		expect(toInput(form).ingredientGroups[0].ingredients[0].quantity).toBe(1.5);
		locale = 'de';
		row.quantity = '2,25';
		expect(validate(form)[`quantity:${row.id}`]).toBeUndefined();
		expect(toInput(form).ingredientGroups[0].ingredients[0].quantity).toBe(2.25);
	});

	it('leaves a blank quantity as null', () => {
		const form = validForm();
		form.ingredientGroups[0].ingredients[0].quantity = '';
		expect(toInput(form).ingredientGroups[0].ingredients[0].quantity).toBeNull();
	});

	it('rounds minutes to whole numbers', () => {
		const result = toInput(validForm({ prepMinutes: '30.4', cookMinutes: '45.6' }));
		expect(result.prepMinutes).toBe(30);
		expect(result.cookMinutes).toBe(46);
	});

	it('drops fully empty ingredient rows', () => {
		const form = validForm();
		form.ingredientGroups[0].ingredients.push(newIngredient());
		expect(toInput(form).ingredientGroups[0].ingredients).toHaveLength(2);
	});

	it('keeps a row that only has a note', () => {
		const form = validForm();
		const row = newIngredient();
		row.note = 'nach Gefühl';
		form.ingredientGroups[0].ingredients.push(row);
		const rows = toInput(form).ingredientGroups[0].ingredients;
		expect(rows).toHaveLength(3);
		expect(rows[2]).toEqual({ quantity: null, unit: null, name: '', note: 'nach Gefühl' });
	});

	it('drops groups that are neither named nor filled', () => {
		const form = validForm();
		form.ingredientGroups.push(newGroup());
		expect(toInput(form).ingredientGroups).toHaveLength(1);
	});

	it('keeps a named group even when it has no rows left', () => {
		const form = validForm();
		const group = newGroup();
		group.name = 'Füllung';
		form.ingredientGroups.push(group);
		const groups = toInput(form).ingredientGroups;
		expect(groups).toHaveLength(2);
		expect(groups[1]).toEqual({ name: 'Füllung', ingredients: [] });
	});

	it('always emits at least one group, as the API requires', () => {
		const form = validForm({ ingredientGroups: [newGroup()] });
		expect(toInput(form).ingredientGroups).toEqual([{ name: null, ingredients: [] }]);
	});

	it('drops empty steps', () => {
		const form = validForm();
		form.steps.push(newStep());
		form.steps.push({ id: 'x', text: '   ', references: [], times: [], photos: [] });
		expect(toInput(form).steps).toEqual([
			{ text: 'Mehl mischen.', references: [], times: [] },
			{ text: 'Backen.', references: [], times: [] }
		]);
	});

	it('round-trips a recipe carrying step references', () => {
		const input = linkedInput();
		expect(toInput(fromRecipe(input)).steps).toEqual(input.steps);
	});

	it('drops blank tags', () => {
		expect(toInput(validForm({ tags: ['dessert', '  ', 'backen'] })).tags).toEqual([
			'dessert',
			'backen'
		]);
	});

	it('truncates servings and falls back to 0 when blank', () => {
		expect(toInput(validForm({ servings: '8.9' })).servings).toBe(8);
		expect(toInput(validForm({ servings: '' })).servings).toBe(0);
	});
});

/**
 * A reference in the form is anchored to the ingredient ROW, so a rename moves
 * the link with it instead of breaking it. These are the cases that broke
 * before: every one of them used to send the names the reference was made with
 * and earn a 422 from the API, with every link in the recipe drawn as broken.
 */
describe('toInput with renamed ingredients', () => {
	function refs(form: RecipeForm) {
		return toInput(form).steps[0].references;
	}

	it('sends the group’s new name after the group is renamed', () => {
		const form = fromRecipe(linkedInput());
		form.ingredientGroups[0].name = 'Boden';
		expect(refs(form)).toEqual([{ word: 'Mehl', groupName: 'Boden', ingredientName: 'Mehl' }]);
	});

	it('sends the group’s name once the unnamed group is given one', () => {
		// The reported bug, exactly: one group, no name, links into it. Naming
		// it used to make every link in the recipe unresolvable.
		const form = fromRecipe(
			baseInput({
				ingredientGroups: [
					{ name: null, ingredients: [{ quantity: 250, unit: 'g', name: 'Mehl', note: null }] }
				],
				steps: [
					{
						text: 'Mehl mischen.',
						references: [{ word: 'Mehl', groupName: null, ingredientName: 'Mehl' }],
						times: []
					}
				]
			})
		);
		form.ingredientGroups[0].name = 'Teig';
		expect(refs(form)).toEqual([{ word: 'Mehl', groupName: 'Teig', ingredientName: 'Mehl' }]);
	});

	it('sends the row’s new name after the ingredient is renamed', () => {
		const form = fromRecipe(linkedInput());
		form.ingredientGroups[0].ingredients[0].name = 'Dinkelmehl';
		// The word is the author’s sentence and does not move; only the name of
		// the row it points at does.
		expect(refs(form)).toEqual([{ word: 'Mehl', groupName: 'Teig', ingredientName: 'Dinkelmehl' }]);
	});

	it('follows a row moved into another group', () => {
		const form = fromRecipe(linkedInput());
		const [row] = form.ingredientGroups[0].ingredients.splice(0, 1);
		form.ingredientGroups.push({ id: 'g-belag', name: 'Belag', ingredients: [row] });
		expect(refs(form)).toEqual([{ word: 'Mehl', groupName: 'Belag', ingredientName: 'Mehl' }]);
	});

	it('sends a reference naming a row the recipe no longer has back unchanged', () => {
		// Nothing to anchor to, so the names it arrived with are what goes out:
		// the API answers with a 422 naming the reference and the editor has
		// already drawn it as broken. Dropping it instead would lose a link the
		// author can still see and fix.
		const input = baseInput({
			steps: [
				{
					text: 'Zucker aufkochen.',
					references: [{ word: 'Zucker', groupName: 'Grütze', ingredientName: 'Zucker' }],
					times: []
				}
			]
		});
		const form = fromRecipe(input);
		expect(form.steps[0].references[0].ingredientId).toBeNull();
		expect(refs(form)).toEqual(input.steps[0].references);
	});
});

/**
 * A link whose row is deleted while the recipe is open is its own state, and
 * the one the feature must never get wrong. The names it remembers may since
 * have come to describe a DIFFERENT row, so sending them would resolve the
 * link onto a quantity the author never chose - and a wrong quantity at the
 * stove is the single outcome this whole feature exists to rule out.
 */
describe('step times in the form', () => {
	const times = [{ phrase: '90 Minuten', seconds: 5400 }];
	const withTimes = () =>
		baseInput({ steps: [{ text: 'Etwa 90 Minuten schmoren.', references: [], times }] });

	it('round-trips an untouched recipe', () => {
		expect(toInput(fromRecipe(withTimes())).steps[0].times).toEqual(times);
	});

	it('drops a time whose phrase is no longer in the text', () => {
		const form = fromRecipe(withTimes());
		form.steps[0].text = 'Etwa 95 Minuten schmoren.';
		expect(toInput(form).steps[0].times).toEqual([]);
	});
});

describe('presentReferences', () => {
	const refs = [{ word: 'Mehl', ingredientId: 'r1', groupName: 'Teig', ingredientName: 'Mehl' }];

	it('keeps a reference whose word is still there', () => {
		expect(presentReferences(refs, 'Das Mehl sieben.')).toEqual(refs);
	});

	it('leaves one out once the word is typed over', () => {
		expect(presentReferences(refs, 'Den Zucker sieben.')).toEqual([]);
	});

	it('does not count the word inside a longer one', () => {
		expect(presentReferences(refs, 'Mehlschwitze anrühren.')).toEqual([]);
	});
});

/**
 * Editing a step keeps a link whose word it removed, so undo can bring the
 * link back with the word. Only the save leaves it out: the API refuses a
 * reference to a word the text does not hold.
 */
describe('a reference whose word has been edited away', () => {
	it('stays on the form while the word is gone', () => {
		const form = fromRecipe(linkedInput());
		form.steps[0].text = 'Alles mischen.';
		expect(form.steps[0].references).toHaveLength(1);
		expect(toInput(form).steps[0].references).toEqual([]);
	});

	it('is sent again once the word is back', () => {
		const form = fromRecipe(linkedInput());
		form.steps[0].text = 'Alles mischen.';
		form.steps[0].text = 'Mehl mischen.';
		expect(toInput(form)).toEqual(linkedInput());
	});

	it('does not block a save when its row was deleted as well', () => {
		// Nothing of the link is left on screen, so there is nothing for the
		// author to take off; it is simply not sent.
		const form = fromRecipe(linkedInput());
		form.ingredientGroups[0].ingredients.splice(0, 1);
		form.steps[0].text = 'Salz mischen.';
		expect(validate(form)[`step:${form.steps[0].id}`]).toBeUndefined();
		expect(toInput(form).steps[0].references).toEqual([]);
	});
});

describe('a reference into a row whose name its group holds twice', () => {
	it('is reported by validate against the step it sits in', () => {
		// The server could not tell the two rows apart and would refuse the
		// whole save; the step says why first.
		const form = fromRecipe(ambiguousInput());
		const twin = { ...newIngredient(), quantity: '1', unit: 'EL', name: 'Zucker' };
		form.ingredientGroups[1].ingredients.push(twin);
		expect(validate(form)[`step:${form.steps[0].id}`].why).toBe(
			'This link points at an ingredient named twice in its group'
		);
	});
});

describe('a reference whose row is deleted while the recipe is open', () => {
	/** Deletes the custard and gives its name to the compote. */
	function stealTheName(form: RecipeForm): RecipeForm {
		form.ingredientGroups.splice(1, 1);
		form.ingredientGroups[0].name = 'Vanillesoße';
		return form;
	}

	it('never sends the names it remembers', () => {
		// Those names now describe the 100 g row. Emitting them would have the
		// server resolve the link happily onto a quantity twice the one the
		// author picked, with nothing anywhere saying so.
		const form = stealTheName(fromRecipe(ambiguousInput()));
		expect(toInput(form).steps[0].references).toEqual([]);
	});

	it('is reported by validate against the step it sits in', () => {
		const form = stealTheName(fromRecipe(ambiguousInput()));
		const errors = validate(form);
		// Keyed to the step, so the editor scrolls to it and the author can
		// take the link off deliberately. `toInput` dropping it is only the
		// second line: no save gets that far while this stands.
		expect(errors[`step:${form.steps[0].id}`].why).toBe('This link points at a deleted ingredient');
		expect(errors[`step:${form.steps[0].id}`].code).toBe('referenceDeleted');
		expect(anchorId(`step:${form.steps[0].id}`)).toBe(`step-${form.steps[0].id}`);
	});

	it('offers to remove the broken links, and only those', () => {
		const form = stealTheName(fromRecipe(ambiguousInput()));
		const [step] = form.steps;
		const kept = { word: 'Saft', ingredientId: null, groupName: 'Grütze', ingredientName: 'Saft' };
		step.references.push(kept);
		const problem = validate(form)[`step:${step.id}`];
		expect(problem).toMatchObject({
			how: 'Remove the link or link the word again.',
			fix: { label: 'Remove link' }
		});
		problem.fix?.apply();
		expect(step.references).toEqual([kept]);
		expect(validate(form)[`step:${step.id}`]).toBeUndefined();
	});

	it('is reported when only the row is deleted', () => {
		const form = fromRecipe(ambiguousInput());
		form.ingredientGroups[1].ingredients = [];
		expect(validate(form)[`step:${form.steps[0].id}`]).toBeDefined();
	});

	it('is reported when the row is emptied rather than deleted', () => {
		// The row is still in the form, but `toInput` drops it; sending the
		// link would name an ingredient of "".
		const form = fromRecipe(ambiguousInput());
		const row = form.ingredientGroups[1].ingredients[0];
		Object.assign(row, { quantity: '', unit: '', name: '', note: '' });
		expect(validate(form)[`step:${form.steps[0].id}`]).toBeDefined();
		expect(toInput(form).steps[0].references).toEqual([]);
	});

	it('follows the row again once its name is typed back in', () => {
		const form = fromRecipe(ambiguousInput());
		const row = form.ingredientGroups[1].ingredients[0];
		row.name = '';
		expect(validate(form)[`step:${form.steps[0].id}`]).toBeDefined();
		row.name = 'Rohrzucker';
		expect(validate(form)[`step:${form.steps[0].id}`]).toBeUndefined();
		expect(toInput(form).steps[0].references[0].ingredientName).toBe('Rohrzucker');
	});

	it('leaves a reference that never found a row to the API', () => {
		// The other unresolved state, and it keeps the loud path: nothing here
		// can tell a stale name from a name that was always wrong, so the
		// names go out and the server answers with a 422 naming the reference.
		const input = baseInput({
			steps: [
				{
					text: 'Zucker aufkochen.',
					references: [{ word: 'Zucker', groupName: 'Grütze', ingredientName: 'Zucker' }],
					times: []
				}
			]
		});
		const form = fromRecipe(input);
		expect(validate(form)[`step:${form.steps[0].id}`]).toBeUndefined();
		expect(toInput(form).steps[0].references).toEqual(input.steps[0].references);
	});

	it('does not report one inside a blank step, which is not submitted', () => {
		const form = stealTheName(fromRecipe(ambiguousInput()));
		form.steps[0].text = '   ';
		expect(validate(form)[`step:${form.steps[0].id}`]).toBeUndefined();
	});
});

describe('validate', () => {
	it('accepts a complete form', () => {
		expect(validate(validForm())).toEqual({});
	});

	it('stops a save over two groups of one name, not over one name twice in a group', () => {
		const ing = (id: string, name: string) => ({ id, quantity: '1', unit: '', name, note: '' });
		const form = validForm({
			ingredientGroups: [
				{ id: 'a', name: 'Teig', ingredients: [ing('a1', 'Zucker'), ing('a2', 'Zucker')] },
				{ id: 'b', name: 'Teig', ingredients: [ing('b1', 'Mehl')] }
			]
		});
		const problems = validate(form);
		expect(Object.keys(problems)).toEqual(['group:b']);
		expect(problems['group:b'].why).toBe(
			'Same name as the group “Teig” above. Give it a name of its own.'
		);
		expect(anchorId('group:b')).toBe('ingredient-group-name-b');
	});

	it('counts a field as it is sent, without surrounding spaces', () => {
		const max = rules.recipe.title.maxLength!;
		const form = validForm({ title: `${'x'.repeat(max)} ` });
		expect(validate(form).title).toBeUndefined();
		expect(fieldsOf(form).find((field) => field.key === 'title')?.value).toHaveLength(max);
	});

	it('asks for a title in its own words, and refuses one of spaces', () => {
		expect(validate(validForm({ title: '' })).title).toMatchObject({
			kind: 'required',
			why: 'The recipe needs a title',
			how: 'It heads everything - a few words will do.'
		});
		expect(validate(validForm({ title: '   ' })).title).toMatchObject({
			kind: 'required',
			why: 'The recipe needs a title'
		});
	});

	it('measures the description in code points against its limit', () => {
		expect(validate(validForm({ description: '😀'.repeat(2312) })).description).toMatchObject({
			kind: 'tooLong',
			limit: 2000,
			actual: 2312
		});
	});

	it('keeps servings in range and offers the nearest allowed number', () => {
		const form = validForm({ servings: '120' });
		const problem = validate(form).servings;
		expect(problem).toMatchObject({
			kind: 'aboveMax',
			limit: 99,
			how: 'More guests? Say so in the description.'
		});
		expect(problem.fix?.label).toBe('Enter 99');
		problem.fix?.apply();
		expect(form.servings).toBe('99');
		expect(validate(validForm({ servings: '' })).servings.kind).toBe('required');
		expect(validate(validForm({ servings: 'acht' })).servings.kind).toBe('notNumber');
		expect(validate(validForm({ servings: '0' })).servings.kind).toBe('belowMin');
	});

	it('accepts servings at both ends of the range', () => {
		expect(validate(validForm({ servings: '1' }))).toEqual({});
		expect(validate(validForm({ servings: '99' }))).toEqual({});
	});

	it('caps minutes at a day and turns hours into minutes', () => {
		expect(validate(validForm({ cookMinutes: '1441' })).cookMinutes).toMatchObject({
			kind: 'aboveMax',
			limit: 1440,
			how: 'That is a whole day; put longer waits in the steps.'
		});
		const form = validForm({ prepMinutes: '1 hr' });
		const problem = validate(form).prepMinutes;
		expect(problem).toMatchObject({ kind: 'notNumber', why: 'Minutes as a number only' });
		problem.fix?.apply();
		expect(form.prepMinutes).toBe('60');
		expect(validate(validForm({ prepMinutes: '-5' })).prepMinutes.kind).toBe('belowMin');
	});

	it('accepts blank minutes', () => {
		expect(validate(validForm({ prepMinutes: '', cookMinutes: '' }))).toEqual({});
	});

	it('accepts a blank source URL and http(s) ones', () => {
		expect(validate(validForm({ sourceUrl: '  ' }))).toEqual({});
		expect(validate(validForm({ sourceUrl: 'http://example.test/rezept' }))).toEqual({});
		expect(validate(validForm({ sourceUrl: ' https://example.test/rezept ' }))).toEqual({});
	});

	it('refuses a source URL that is not http(s), offering https:// where it helps', () => {
		for (const url of ['javascript:alert(1)', 'data:text/html,<b>x', 'ftp://example.test']) {
			expect(validate(validForm({ sourceUrl: url })).sourceUrl).toMatchObject({
				why: 'Not a complete web address yet',
				fix: undefined
			});
		}
		const form = validForm({ sourceUrl: 'example.test/rezept' });
		validate(form).sourceUrl.fix?.apply();
		expect(form.sourceUrl).toBe('https://example.test/rezept');
	});

	it('keys a tag over its limit by its index', () => {
		const tags = ['dessert', 'x'.repeat(41)];
		expect(validate(validForm({ tags }))['tag:1']).toMatchObject({ kind: 'tooLong', limit: 40 });
	});

	it('refuses a negative quantity, keyed by the row id', () => {
		const form = validForm();
		const row = form.ingredientGroups[0].ingredients[0];
		row.quantity = '-1';
		expect(validate(form)[`quantity:${row.id}`].kind).toBe('belowMin');
	});

	it('checks unit, name and note against their limits', () => {
		const form = validForm();
		const row = form.ingredientGroups[0].ingredients[0];
		Object.assign(row, { unit: 'u'.repeat(31), name: 'n'.repeat(121), note: 'o'.repeat(201) });
		const problems = validate(form);
		expect(problems[`unit:${row.id}`]).toMatchObject({ kind: 'tooLong', limit: 30 });
		expect(problems[`name:${row.id}`]).toMatchObject({ kind: 'tooLong', limit: 120 });
		expect(problems[`note:${row.id}`]).toMatchObject({ kind: 'tooLong', limit: 200 });
	});

	it('names the amount of a row that has no name', () => {
		const form = validForm();
		const row = { ...newIngredient(), quantity: '200', unit: 'g' };
		form.ingredientGroups[0].ingredients.push(row);
		expect(validate(form)[`name:${row.id}`]).toMatchObject({
			kind: 'required',
			why: 'This ingredient has an amount but no name',
			how: 'Say what 200 g is - or delete the row.'
		});
	});

	it('stops a save past 20 groups or 100 ingredients in a group, not at them', () => {
		const groups = (n: number) =>
			Array.from({ length: n }, (_, i) => ({
				...newGroup(),
				name: `G${i}`,
				ingredients: [{ ...newIngredient(), name: 'Salz' }]
			}));
		expect(validate(validForm({ ingredientGroups: groups(20) })).ingredientGroups).toBeUndefined();
		expect(validate(validForm({ ingredientGroups: groups(21) })).ingredientGroups).toMatchObject({
			kind: 'tooMany',
			why: 'No more than 20 groups'
		});
		const form = validForm();
		const [group] = form.ingredientGroups;
		const row = (i: number) => ({ ...newIngredient(), name: `Z${i}` });
		group.ingredients = Array.from({ length: 100 }, (_, i) => row(i));
		expect(validate(form)[`group:${group.id}`]).toBeUndefined();
		group.ingredients.push(row(100));
		expect(validate(form)[`group:${group.id}`]).toMatchObject({
			kind: 'tooMany',
			why: 'No more than 100 ingredients per group'
		});
	});

	it('measures a step against its limit, and never a blank one', () => {
		const form = validForm();
		form.steps[0].text = 'x'.repeat(2050);
		form.steps[1].text = '   ';
		const problems = validate(form);
		expect(problems[`step:${form.steps[0].id}`]).toMatchObject({
			kind: 'tooLong',
			limit: 2000,
			actual: 2050
		});
		expect(problems[`step:${form.steps[1].id}`]).toBeUndefined();
	});

	it('stops a save past 50 steps, not at them', () => {
		const steps = (n: number) =>
			Array.from({ length: n }, (_, i) => ({ ...newStep(), text: `Schritt ${i}.` }));
		expect(validate(validForm({ steps: steps(50) })).steps).toBeUndefined();
		// A blank trailing step is not sent, so it does not count.
		expect(validate(validForm({ steps: [...steps(50), newStep()] })).steps).toBeUndefined();
		expect(validate(validForm({ steps: steps(51) })).steps).toMatchObject({
			kind: 'tooMany',
			why: 'No more than 50 steps'
		});
	});

	it('ignores fully empty rows', () => {
		const form = validForm();
		form.ingredientGroups[0].ingredients.push(newIngredient());
		expect(validate(form)).toEqual({});
	});

	it('accepts a recipe with no ingredients', () => {
		const form = validForm({ ingredientGroups: [newGroup()] });
		expect(validate(form)).toEqual({});
	});
});

describe('fieldsOf', () => {
	it('lists every field once, in page order', () => {
		const form = validForm();
		const [group] = form.ingredientGroups;
		const [row] = group.ingredients;
		const keys = fieldsOf(form).map((field) => field.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(keys.slice(0, 10)).toEqual([
			'title',
			'description',
			'sourceName',
			'sourceUrl',
			'servings',
			'prepMinutes',
			'cookMinutes',
			'tags',
			'tag:0',
			'tag:1'
		]);
		expect(keys.slice(10, 16)).toEqual([
			'ingredientGroups',
			`group:${group.id}`,
			`name:${row.id}`,
			`quantity:${row.id}`,
			`unit:${row.id}`,
			`note:${row.id}`
		]);
		expect(keys.at(-1)).toBe(`step:${form.steps[1].id}`);
	});
});

describe('serverFieldKey', () => {
	it('points a row’s field at that row, counting only what was sent', () => {
		const form = validForm();
		// A blank group and a blank row are never sent, so they shift no index.
		form.ingredientGroups.unshift(newGroup());
		const second = { ...newGroup(), name: 'Guss' };
		second.ingredients = [newIngredient(), { ...newIngredient(), name: 'Milch' }];
		second.ingredients.push({ ...newIngredient(), name: 'Zucker' });
		form.ingredientGroups.push(second);
		const sugar = second.ingredients[2];
		expect(serverFieldKey('body.ingredientGroups[1].ingredients[1].unit', form)).toBe(
			`unit:${sugar.id}`
		);
		expect(serverFieldKey('body.ingredientGroups[1].ingredients[1]', form)).toBe(
			`name:${sugar.id}`
		);
		expect(serverFieldKey('body.ingredientGroups[1].name', form)).toBe(`group:${second.id}`);
		expect(serverFieldKey('body.ingredientGroups[1].ingredients[9].name', form)).toBe(
			`group:${second.id}`
		);
		expect(serverFieldKey('body.ingredientGroups[7].name', form)).toBe('ingredientGroups');
	});

	it('keys tags by index and steps by id, skipping blank steps', () => {
		const form = validForm();
		form.steps.unshift(newStep());
		expect(serverFieldKey('body.tags[1]', form)).toBe('tag:1');
		expect(serverFieldKey('body.tags', form)).toBe('tags');
		expect(serverFieldKey('body.steps[1].text', form)).toBe(`step:${form.steps[2].id}`);
		expect(serverFieldKey('body.steps[5].text', form)).toBe('steps');
		expect(serverFieldKey('body.title', form)).toBe('title');
		expect(serverFieldKey('title', form)).toBe('title');
	});

	it('names no field for a location outside the body or unknown', () => {
		const form = validForm();
		expect(serverFieldKey('path.id', form)).toBeNull();
		expect(serverFieldKey('body.somethingElse', form)).toBeNull();
		expect(serverFieldKey('', form)).toBeNull();
	});
});

describe('applyServerErrors', () => {
	it('says how far a title is over, never “enter a title”', () => {
		const form = validForm({ title: 't'.repeat(201) });
		const problems = applyServerErrors(
			[{ location: 'body.title', code: 'too_long', limit: 200 }],
			form
		);
		expect(problems.title.kind).toBe('tooLong');
		expect(describeProblem(problems.title).why).toBe('1\u00a0character too long');
	});

	it('lands a unit refusal on the unit of that row', () => {
		const form = validForm();
		const second = { ...newGroup(), name: 'Guss' };
		second.ingredients[0].name = 'Milch';
		second.ingredients[0].unit = 'u'.repeat(31);
		form.ingredientGroups.push(second);
		const problems = applyServerErrors(
			[
				{
					location: 'body.ingredientGroups[1].ingredients[0].unit',
					code: 'too_long',
					limit: 30
				}
			],
			form
		);
		expect(Object.keys(problems)).toEqual([`unit:${second.ingredients[0].id}`]);
		expect(describeProblem(Object.values(problems)[0]).why).toBe('1\u00a0character too long');
	});

	it('names a step’s links when one of them no longer fits', () => {
		const form = validForm();
		expect(
			applyServerErrors(
				[{ location: 'body.steps[0].references[0].word', code: 'stale_link' }],
				form
			)[`step:${form.steps[0].id}`].why
		).toBe('A link, time or photo in this step no longer matches its text');
	});

	it('says what a web address looks like when only the server refuses the source link', () => {
		// The browser parses a stray % that Go's parser refuses.
		const form = validForm({ sourceUrl: 'https://example.com/50%' });
		expect(validate(form).sourceUrl).toBeUndefined();
		const problem = applyServerErrors([{ location: 'body.sourceUrl', code: 'not_url' }], form);
		expect(describeProblem(problem.sourceUrl)).toEqual({
			why: 'That is not a web address',
			how: 'It looks like https://example.com/recipe, with no spaces or stray characters.'
		});
	});

	it('keeps the editor’s words for a title the server finds blank', () => {
		const form = validForm({ title: 'Suppe' });
		const problem = applyServerErrors([{ location: 'body.title', code: 'blank' }], form);
		expect(describeProblem(problem.title).why).toBe(
			describeProblem(validate(validForm({ title: '' })).title).why
		);
	});

	it('keeps the first problem per field', () => {
		const form = validForm();
		const problems = applyServerErrors(
			[
				{ location: 'body.steps[0].text', code: 'too_long', limit: 2000 },
				{ location: 'body.steps[0].references[0].word', code: 'stale_link' }
			],
			form
		);
		expect(problems[`step:${form.steps[0].id}`].kind).toBe('tooLong');
	});
});

describe('anchorId', () => {
	it('maps scalar fields to their input', () => {
		expect(anchorId('title')).toBe('editor-title');
		expect(anchorId('prepMinutes')).toBe('editor-prepMinutes');
	});

	it('maps list fields to their section', () => {
		expect(anchorId('ingredientGroups')).toBe('editor-section-ingredients');
		expect(anchorId('steps')).toBe('editor-section-steps');
	});

	it('maps row-level fields to the row input', () => {
		expect(anchorId('quantity:f7')).toBe('ingredient-quantity-f7');
		expect(anchorId('name:f7')).toBe('ingredient-name-f7');
	});

	it('maps a step-level field to that step’s textarea', () => {
		expect(anchorId('step:f7')).toBe('step-f7');
	});
});

describe('isDirty', () => {
	it('is false for an untouched copy', () => {
		const form = validForm();
		expect(isDirty(form, structuredClone(form))).toBe(false);
	});

	it('notices an edited field', () => {
		const initial = validForm();
		const form = structuredClone(initial);
		form.title = 'Anders';
		expect(isDirty(form, initial)).toBe(true);
	});

	it('notices a reordered list', () => {
		const initial = validForm();
		const form = structuredClone(initial);
		form.steps.reverse();
		expect(isDirty(form, initial)).toBe(true);
	});

	it('notices an added blank row', () => {
		const initial = validForm();
		const form = structuredClone(initial);
		form.ingredientGroups[0].ingredients.push(newIngredient());
		expect(isDirty(form, initial)).toBe(true);
	});
});

describe('editPolicy', () => {
	it('defaults to "default" when the input has none', () => {
		const input = baseInput();
		delete input.editPolicy;
		expect(fromRecipe(input).editPolicy).toBe('default');
	});

	it('round-trips through the form', () => {
		const form = fromRecipe({ ...baseInput(), editPolicy: 'locked' });
		expect(toInput(form).editPolicy).toBe('locked');
	});

	it('starts a new recipe on "default"', () => {
		expect(fromRecipe(emptyInput()).editPolicy).toBe('default');
	});
});

describe('applyReview', () => {
	it('marks the reviewed rows with their original line and toInput drops it', () => {
		const form = fromRecipe({
			...emptyInput(),
			title: 'Käsespätzle',
			ingredientGroups: [
				{
					name: null,
					ingredients: [
						{ quantity: 400, unit: 'g', name: 'Mehl', note: null },
						{ quantity: null, unit: null, name: 'Salz und Pfeffer n.B.', note: null }
					]
				}
			]
		});
		const marked = applyReview(form, [{ group: 0, ingredient: 1, line: 'Salz und Pfeffer n.B.' }]);
		expect(marked.ingredientGroups[0].ingredients[1].source).toBe('Salz und Pfeffer n.B.');
		expect(marked.ingredientGroups[0].ingredients[0].source).toBeUndefined();
		expect(JSON.stringify(toInput(marked))).not.toContain('"source"');
	});

	it('ignores indexes that point nowhere', () => {
		const form = fromRecipe(emptyInput());
		expect(() => applyReview(form, [{ group: 3, ingredient: 9, line: 'x' }])).not.toThrow();
	});
});

describe('section errors', () => {
	it('maps each error field to its section', () => {
		expect(sectionOfError('title')).toBe('basics');
		expect(sectionOfError('tags')).toBe('basics');
		expect(sectionOfError('tag:3')).toBe('basics');
		expect(sectionOfError('unit:r1')).toBe('ingredients');
		expect(sectionOfError('note:r1')).toBe('ingredients');
		expect(sectionOfError('group:g1')).toBe('ingredients');
		expect(sectionOfError('quantity:r1')).toBe('ingredients');
		expect(sectionOfError('ingredientGroups')).toBe('ingredients');
		expect(sectionOfError('step:s1')).toBe('steps');
		expect(sectionOfError('steps')).toBe('steps');
		expect(sectionOfError('whatever')).toBe('basics');
	});
	it('collects the sections that hold errors', () => {
		expect(sectionsWithErrors(['title', 'name:r1'])).toEqual(new Set(['basics', 'ingredients']));
		expect(sectionsWithErrors([]).size).toBe(0);
	});
	it('lists error anchors once each, in the order given', () => {
		expect(
			errorAnchors(['title', 'tags', 'tag:2', 'unit:r1', 'ingredientGroups', 'step:s1'])
		).toEqual([
			'editor-title',
			'editor-tags',
			'ingredient-unit-r1',
			'editor-section-ingredients',
			'step-s1'
		]);
	});
});

describe('step photos', () => {
	/** Step 2 of the Käsespätzle, its phrase linked to the photo `img-3`. */
	function photoInput(): RecipeInput {
		return baseInput({
			steps: [
				{
					text: 'Teig vom Brett ins kochende Salzwasser schaben.',
					references: [],
					times: [],
					photos: [{ phrase: 'Salzwasser schaben', imageId: 'img-3' }]
				}
			]
		});
	}

	it('anchors a stored link to the photo tile keyed by its image id', () => {
		expect(fromRecipe(photoInput()).steps[0].photos).toEqual([
			{ phrase: 'Salzwasser schaben', imageKey: 'img-3' }
		]);
	});

	it('reads a step without photos as one without links', () => {
		expect(fromRecipe(baseInput()).steps[0].photos).toEqual([]);
	});

	it('sends the key as the image id without a map', () => {
		expect(toInput(fromRecipe(photoInput())).steps).toEqual(photoInput().steps);
	});

	it('resolves each key through the map, and drops a link whose key it lacks', () => {
		const form = fromRecipe(photoInput());
		form.steps[0].photos.push({ phrase: 'Teig', imageKey: 'f-queued' });
		const ids = new Map([['f-queued', 'img-9']]);
		expect(toInput(form, ids).steps[0].photos).toEqual([{ phrase: 'Teig', imageId: 'img-9' }]);
	});

	it('sends no link whose phrase left the text', () => {
		const form = fromRecipe(photoInput());
		form.steps[0].text = 'Teig ins Wasser geben.';
		expect(toInput(form).steps[0].photos ?? []).toEqual([]);
	});
});

describe('photoErrors', () => {
	/** Two links whose phrases overlap, as an undone photo removal can leave them. */
	function overlapping(): RecipeForm {
		const form = validForm();
		form.steps[0].text = 'Teig ins kochende Salzwasser schaben.';
		form.steps[0].photos = [
			{ phrase: 'kochende Salzwasser', imageKey: 'img-1' },
			{ phrase: 'Salzwasser schaben', imageKey: 'img-2' }
		];
		return form;
	}

	it('refuses overlapping links under their step', () => {
		const form = overlapping();
		const ids = new Map([
			['img-1', 'img-1'],
			['img-2', 'img-2']
		]);
		expect(photoErrors(form, ids)[`step:${form.steps[0].id}`].why).toBe(
			'This phrase overlaps another photo link'
		);
	});

	it('ignores a link that will not be sent', () => {
		expect(photoErrors(overlapping(), new Map([['img-1', 'img-1']]))).toEqual({});
	});

	it('refuses a time accepted while the linked photo was hidden', () => {
		// Linked, the photo removed (its link hidden, so "10 Minuten" was
		// proposed and accepted), then the removal undone.
		const form = validForm();
		form.steps[0].text = 'Teig 10 Minuten gehen lassen.';
		form.steps[0].photos = [{ phrase: 'Teig 10 Minuten gehen', imageKey: 'img-1' }];
		form.steps[0].times = [{ phrase: '10 Minuten', seconds: 600 }];
		expect(photoErrors(form, new Map([['img-1', 'img-1']]))[`step:${form.steps[0].id}`].why).toBe(
			'This phrase overlaps a time'
		);
		expect(photoErrors(form, new Map())).toEqual({});
	});

	it('refuses a link to a photo whose upload failed', () => {
		const form = validForm();
		form.steps[0].text = 'Teig ins Salzwasser schaben.';
		form.steps[0].photos = [{ phrase: 'schaben', imageKey: 'tile-1' }];
		expect(photoErrors(form, new Map(), new Set(['tile-1']))[`step:${form.steps[0].id}`].why).toBe(
			'The linked photo could not be uploaded. Retry it under Photos or remove it.'
		);
		expect(photoErrors(form, new Map(), new Set(['tile-2']))).toEqual({});
	});

	it('refuses a time whose first occurrence moved into a photo phrase', () => {
		const form = validForm();
		form.steps[0].text = '10 Minuten backen. Kruste nach 10 Minuten prüfen.';
		form.steps[0].photos = [{ phrase: 'Kruste nach 10 Minuten', imageKey: 'img-1' }];
		form.steps[0].times = [{ phrase: '10 Minuten', seconds: 600 }];
		const ids = new Map([['img-1', 'img-1']]);
		expect(photoErrors(form, ids)).toEqual({});
		form.steps[0].text = 'Kruste nach 10 Minuten prüfen.';
		expect(photoErrors(form, ids)[`step:${form.steps[0].id}`].why).toBe(
			'This phrase overlaps a time'
		);
	});
});
