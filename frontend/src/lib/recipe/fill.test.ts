import { describe, expect, it } from 'vitest';
import { hasIngredients } from './fill';

const salt = { id: 'i1', name: 'Salz' } as never;

describe('hasIngredients', () => {
	it('is false without ingredients, even in a named group', () => {
		expect(hasIngredients([{ name: null, ingredients: [] }])).toBe(false);
		expect(hasIngredients([{ name: 'Teig', ingredients: [] }])).toBe(false);
	});
	it('is true when any group holds one', () => {
		expect(
			hasIngredients([
				{ name: null, ingredients: [] },
				{ name: 'Soße', ingredients: [salt] }
			])
		).toBe(true);
	});
});
