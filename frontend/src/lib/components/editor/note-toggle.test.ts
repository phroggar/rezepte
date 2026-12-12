import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { m } from '#lib/paraglide/messages.js';
import IngredientRow from './IngredientRow.svelte';

const noop = () => {};
const row = (note: string) => ({ id: 'r1', quantity: '2', unit: 'tbsp', name: 'Mustard', note });
const props = { problem: () => null, onenter: noop, onbackspace: noop, onremove: noop };
const toggle = (body: string) =>
	body.match(/<button[^>]*aria-controls="ingredient-note-r1"[^>]*>/)?.[0] ?? '';

// The tap that opens the field needs a DOM; recipes.test.ts drives it.
describe('the ingredient row note toggle', () => {
	it('is dashed and offers "Add note" while the note is empty and folded', () => {
		const { body } = render(IngredientRow, { props: { ...props, row: row('') } });
		expect(toggle(body)).toContain(`aria-label="${m.editor_note_add()}"`);
		expect(toggle(body)).toContain('aria-expanded="false"');
		expect(toggle(body)).toContain('border-dashed');
		expect(body).toMatch(
			/<fieldset[^>]*@max-xl:hidden[^>]*>\s*<legend[^>]*>\s*<label for="ingredient-note-r1"/
		);
	});

	it('names the note and shows its field once the note has text', () => {
		const { body } = render(IngredientRow, { props: { ...props, row: row('hot') } });
		expect(toggle(body)).toContain(`aria-label="${m.editor_ingredient_note()}"`);
		expect(toggle(body)).toContain('aria-expanded="true"');
		expect(toggle(body)).not.toContain('border-dashed');
		expect(body).not.toContain('@max-xl:hidden');
	});
});
