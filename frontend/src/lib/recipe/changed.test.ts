import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RefineResult } from '#lib/api/refine.js';
import { changedFields } from './changed';
import { fromRecipe, newIngredient } from './form';
import { applyRefine } from './refine-apply';

/** The `refine` event the Go service wrote for the e2e stub: servings 4 → 6, Senf 2 → 3 EL, a tag. */
const happy: RefineResult = JSON.parse(
	readFileSync(new URL('../../../e2e/fixtures/refine/happy.sse', import.meta.url), 'utf8')
		.split('event: refine\n')[1]
		.split('\n')[0]
		.slice('data: '.length)
);

const saved = fromRecipe(happy.recipe);
const copy = () => structuredClone(saved);

describe('changedFields', () => {
	it('marks nothing on the saved form', () => {
		expect(changedFields(copy(), saved)).toEqual(new Set());
	});

	it('marks each field typed into, and unmarks it once the old value is typed back', () => {
		const form = copy();
		const senf = form.ingredientGroups[0].ingredients[1];
		form.title = 'Rouladen';
		senf.note = 'mittelscharf';
		form.steps[1].text += '!';
		form.ingredientGroups[1].name = 'Soße';
		expect(changedFields(form, saved)).toEqual(
			new Set([
				'title',
				`note:${senf.id}`,
				`step:${form.steps[1].id}`,
				`group:${form.ingredientGroups[1].id}`
			])
		);
		form.title = saved.title;
		senf.note = '';
		expect(changedFields(form, saved)).toEqual(
			new Set([`step:${form.steps[1].id}`, `group:${form.ingredientGroups[1].id}`])
		);
	});

	it('marks the filled fields of a new row, never a removed one', () => {
		const form = copy();
		const row = { ...newIngredient(), name: 'Zwiebel', quantity: '2' };
		form.ingredientGroups[0].ingredients.splice(0, 1, row);
		expect(changedFields(form, saved)).toEqual(new Set([`name:${row.id}`, `quantity:${row.id}`]));
	});

	it('leaves a row moved to another group and reordered steps unmarked', () => {
		const form = copy();
		const [row] = form.ingredientGroups[0].ingredients.splice(1, 1);
		form.ingredientGroups[1].ingredients.push(row);
		form.steps.reverse();
		expect(changedFields(form, saved)).toEqual(new Set());
	});

	it('leaves amounts only the servings rescaled unmarked, and marks a changed one', () => {
		const form = copy();
		const { answer } = happy;
		const choices = {
			fields: { servings: 'new' as const },
			ingredients: answer.ingredients.map(() => 'new' as const),
			steps: [],
			tags: answer.tags.map(() => 'on' as const),
			edits: new Map(),
			rescale: true
		};
		applyRefine(form, answer, choices);
		const [rouladen, senf] = form.ingredientGroups[0].ingredients;
		// 4 → 6 rescaled alone; Senf's 3 EL for 4 servings is 4,5 for 6.
		expect(rouladen.quantity).toBe('6');
		expect(changedFields(form, saved)).toEqual(
			new Set(['servings', 'tags', `quantity:${senf.id}`])
		);
	});
});
