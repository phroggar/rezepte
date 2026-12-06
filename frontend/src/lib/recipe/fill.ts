import type { IngredientGroup } from '#lib/api/recipes.js';

/** Whether any group holds an ingredient; a named empty group does not count. */
export const hasIngredients = (groups: IngredientGroup[]) =>
	groups.some((g) => g.ingredients.length > 0);
