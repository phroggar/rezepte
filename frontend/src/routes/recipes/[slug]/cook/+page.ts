import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { loadRecipeBySlug } from '#lib/recipe/load.js';
import type { PageLoad } from './$types';

/**
 * Cooking mode needs the whole recipe (steps, ingredients, servings), like the detail page.
 * Without steps there is nothing to cook through: the recipe page takes over.
 */
export const load: PageLoad = async ({ params }) => {
	const recipe = await loadRecipeBySlug(params.slug);
	if (recipe.steps.length === 0) {
		redirect(307, resolve('/recipes/[slug]', { slug: recipe.slug }));
	}
	return { recipe };
};
