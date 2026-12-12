<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { updateRecipe, type RecipeInput } from '#lib/api/recipes.js';
	import { session } from '#lib/auth.svelte.js';
	import RecipeForm from '#lib/components/editor/RecipeForm.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const recipe = $derived(data.recipe);

	// A refine job to open (`?refine`), read after every navigation: the
	// capsule's tap on this very page navigates here too.
	// It names its recipe: a form keyed to the next recipe runs before this.
	let refine = $state<{ id: string; recipe: string } | null>(null);
	afterNavigate(() => {
		const id = page.url.searchParams.get('refine');
		refine = id ? { id, recipe: recipe.id } : null;
	});

	function save(input: RecipeInput) {
		return updateRecipe(recipe.id, input);
	}
</script>

<svelte:head>
	<title>{recipe.title} · {m.editor_title_edit()}</title>
</svelte:head>

<!-- `RecipeForm` snapshots `initial` once, so editing a different recipe
     without leaving the route (a link from one editor to another) has to
     give it a fresh instance rather than a new prop. -->
{#key recipe.id}
	<RecipeForm
		initial={recipe}
		existing={recipe}
		access={{
			canChangePolicy: recipe.canChangePolicy,
			isAuthor: recipe.createdBy.id === session.user?.id,
			authorName: recipe.createdBy.displayName
		}}
		heading={m.editor_title_edit()}
		cancelHref={resolve('/recipes/[slug]', { slug: recipe.slug })}
		{save}
		refine={refine?.recipe === recipe.id ? refine : null}
	/>
{/key}
