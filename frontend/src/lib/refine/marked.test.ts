import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RefineResult } from '#lib/api/refine.js';
import type { Pick } from '#lib/refine/bulk.js';
import { fromRecipe, toInput } from '#lib/recipe/form.js';
import { ingredientText } from '#lib/recipe/ingredient-text.js';
import { applyRefine } from '#lib/recipe/refine-apply.js';
import { markedRecipe, type MarkedLine } from './marked';

/** The `refine` event the Go service wrote for the e2e stub. */
const happy: RefineResult = JSON.parse(
	readFileSync(new URL('../../../e2e/fixtures/refine/happy.sse', import.meta.url), 'utf8')
		.split('event: refine\n')[1]
		.split('\n')[0]
		.slice('data: '.length)
);

const marks = (lines: MarkedLine[]) => lines.filter((l) => l.mark).map((l) => [l.mark, l.text]);

describe('markedRecipe', () => {
	it('marks each change of the answer where the apply puts it', () => {
		const r = markedRecipe(happy.recipe, happy.answer);
		expect(marks(r.groups[0].lines)).toEqual([
			['change', '3 EL Senf'],
			['remove', '2 Gewürzgurken']
		]);
		expect(r.groups.map((g) => g.name)).toEqual([null, 'Für die Soße', 'Zum Servieren']);
		expect(marks(r.groups[2].lines)).toEqual([['add', '1 Bund Petersilie']]);
		expect(r.steps[0]).toEqual({ text: 'Speck und Gurken in Streifen schneiden.', mark: 'add' });
		expect(r.steps[3].mark).toBe('change');
		expect(marks(r.chips)).toEqual([
			['change', '6 servings'],
			['add', 'schmorgericht']
		]);
	});

	it('without an answer is the recipe, unmarked', () => {
		const r = markedRecipe(happy.recipe);
		expect([...r.chips, ...r.groups.flatMap((g) => g.lines), ...r.steps].some((l) => l.mark)).toBe(
			false
		);
		expect(r.steps).toHaveLength(happy.recipe.steps.length);
	});
});

/** Every e2e refine fixture with an answer, by file name. */
const fixtures = readdirSync(new URL('../../../e2e/fixtures/refine/', import.meta.url))
	.filter((name) => name.endsWith('.sse'))
	.map((name): [string, RefineResult] => [
		name,
		JSON.parse(
			readFileSync(new URL(`../../../e2e/fixtures/refine/${name}`, import.meta.url), 'utf8')
				.split('event: refine\n')[1]
				.split('\n')[0]
				.slice('data: '.length)
		)
	]);

/** Adds at every kind of place: before the first row, step and group, twice after one row, a related pair. */
const everywhere: RefineResult = {
	...happy,
	answer: {
		...happy.answer,
		ingredients: [
			{ op: 'add', group: 0, ingredient: -1, value: ingredient('Erst'), check: false },
			{
				op: 'add',
				group: -1,
				ingredient: -1,
				newGroup: 'Vorab',
				value: ingredient('Vor'),
				check: false
			},
			{ op: 'add', group: 0, ingredient: 1, value: ingredient('Zwei a'), check: false },
			{ op: 'delete', group: 0, ingredient: 0, check: false },
			{ op: 'add', group: 0, ingredient: 0, related: 0, value: ingredient('Statt'), check: false },
			{ op: 'add', group: 0, ingredient: 1, value: ingredient('Zwei b'), check: false },
			{
				op: 'add',
				group: 1,
				ingredient: 0,
				newGroup: 'Danach',
				value: ingredient('Nach'),
				check: false
			},
			{ op: 'change', group: 1, ingredient: 0, value: ingredient('Anders'), check: false }
		],
		steps: [
			{ op: 'add', step: -1, text: 'Ganz vorn.' },
			{ op: 'add', step: 1, text: 'Nach zwei, eins.' },
			{ op: 'delete', step: 0 },
			{ op: 'add', step: 1, text: 'Nach zwei, zwei.' }
		]
	}
};

function ingredient(name: string) {
	return { quantity: 1, unit: null, name, note: null };
}

describe('markedRecipe and applyRefine', () => {
	it.each([...fixtures, ['everywhere', everywhere] as const])(
		'put every line of %s in the same place',
		(_, result) => {
			const { answer } = result;
			const form = fromRecipe(result.recipe);
			const take = (op: string): Pick => (op === 'add' ? 'on' : op === 'change' ? 'new' : 'remove');
			applyRefine(form, answer, {
				fields: {},
				ingredients: answer.ingredients.map((c) => take(c.op)),
				steps: answer.steps.map((c) => take(c.op)),
				tags: answer.tags.map((c) => take(c.op)),
				edits: new Map(),
				rescale: false
			});
			const applied = toInput(form);
			const marked = markedRecipe(result.recipe, answer);
			const kept = (lines: MarkedLine[]) =>
				lines.filter((l) => l.mark !== 'remove').map((l) => l.text);
			expect(
				marked.groups
					.map((g) => ({ name: g.name, lines: kept(g.lines) }))
					.filter((g) => g.lines.length)
			).toEqual(
				applied.ingredientGroups
					.map((g) => ({
						name: g.name,
						lines: g.ingredients.filter((r) => r.name).map(ingredientText)
					}))
					.filter((g) => g.lines.length)
			);
			expect(kept(marked.steps)).toEqual(applied.steps.map((s) => s.text).filter(Boolean));
			expect(
				marked.chips
					.filter((c) => c.mark === 'add' || (!c.mark && result.recipe.tags.includes(c.text)))
					.map((c) => c.text)
			).toEqual(applied.tags);
		}
	);
});

it('compares tags as the apply does: trimmed, any case', () => {
	const answer = {
		...happy.answer,
		tags: [
			{ op: 'delete' as const, tag: 'SONNTAG' },
			{ op: 'add' as const, tag: ' Deftig' }
		]
	};
	const r = markedRecipe({ ...happy.recipe, tags: ['deftig', 'Sonntag'] }, answer);
	expect(marks(r.chips).filter(([mark]) => mark !== 'change')).toEqual([['remove', 'Sonntag']]);
});
