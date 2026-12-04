import type { IngredientGroup } from '#lib/api/recipes.js';
import { tickKey } from '#lib/recipe/checked.js';

/** Selection keys use the same `group:index` shape as the recipe page's checks. */
export const pickKey = (group: number, index: number) => `${group}:${index}`;

/**
 * Everything not yet ticked on the recipe page: what is still to buy. No
 * staple is left out: "Haben wir immer" belongs to a plan, and this recipe
 * comes from none.
 */
export function preselected(
	recipeId: string,
	groups: IngredientGroup[],
	isChecked: (key: string) => boolean
): Set<string> {
	const picked = new Set<string>();
	groups.forEach((group, g) =>
		group.ingredients.forEach((_, i) => {
			if (!isChecked(tickKey(recipeId, g, i))) picked.add(pickKey(g, i));
		})
	);
	return picked;
}

/** The request body's ingredient refs, in recipe order. */
export function pickedRefs(groups: IngredientGroup[], picked: Set<string>) {
	return groups
		.flatMap((g, group) => g.ingredients.map((_, index) => ({ group, index })))
		.filter((r) => picked.has(pickKey(r.group, r.index)));
}
