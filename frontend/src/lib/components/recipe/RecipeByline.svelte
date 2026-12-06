<script lang="ts">
	import type { Person, Recipe } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';
	import { split, WHO } from '#lib/recipe/authorship.js';
	import PersonCard from '#lib/components/ui/PersonCard.svelte';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import PersonPeek from '#lib/components/ui/PersonPeek.svelte';
	import TastyButton, { HIT44 } from './TastyButton.svelte';
	import TastyPeople from './TastyPeople.svelte';

	let {
		recipe,
		own,
		tastyBy,
		changed,
		ontasty,
		authorOpen = $bindable(false)
	}: {
		recipe: Pick<Recipe, 'id' | 'createdBy' | 'tasty' | 'tastyCount'>;
		/** The reader wrote it: no heart to press, and no Lecker at all until
		 * somebody else marked it. */
		own: boolean;
		tastyBy: Person[];
		/** Whose circle in the stack the reader just added or took away. */
		changed: string | null;
		ontasty: (active: boolean) => void;
		/** The author's person card, opened by the name and the avatar alike. */
		authorOpen?: boolean;
	} = $props();

	const name = $derived(recipe.createdBy.displayName);
	// "by Sam" translated whole and cut around the name (`split`).
	const parts = split(m.recipe_by({ name: WHO }));
</script>

<!--
	"(S) by Sam · ♥ 2 (M)(J)". The avatar keeps its own column; the name and
	the Lecker unit wrap beside it. The unit's dot sits in a 20px box the unit
	pulls back over the name's margin (`-ml-5` against `mr-5`): beside the name
	it reads as a separator, wrapped it falls left of the box's clip edge, so
	no dot leads a line and the heart starts under the name's text. Clipped on
	x only, so the heart's 44px hit still reaches over and under the line; the
	`-mx-1.5 px-1.5` keeps focus rings, and a wrapped heart's hit, inside the
	clip, still short of where the hidden dot draws.
-->
<div data-byline class="flex min-w-0 basis-full items-start gap-2 text-body text-text-muted">
	<!-- The name is the control; the avatar is a bigger target for the same card. -->
	<!-- eslint-disable-next-line design/raw-button-look -- a person's mark as a second, untabbable target for the name's card -->
	<button
		type="button"
		tabindex="-1"
		aria-hidden="true"
		onclick={() => (authorOpen = true)}
		class="flex h-7 shrink-0 items-center"
	>
		<PersonMark person={recipe.createdBy} size="sm" />
	</button>
	<div class="-mx-1.5 flex min-w-0 flex-1 flex-wrap items-center gap-y-2 overflow-x-clip px-1.5">
		<!-- It truncates only with a line to itself: beside the unit, its
		     `max-w` leaves the dot's box free. -->
		<span data-name class="mr-5 flex h-7 max-w-[calc(100%-1.25rem)] min-w-0 items-center">
			<PersonPeek
				bind:open={authorOpen}
				lifted
				label={m.recipe_by({ name })}
				class="{HIT44} max-w-full min-w-0 rounded-pill focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
				panelClass="w-80 max-w-[calc(100vw-24px)] text-caption"
			>
				{#snippet trigger()}
					<span class="block truncate"
						>{#each parts as part, i (i)}{#if part === WHO}<span class="font-semibold text-text"
									>{name}</span
								>{:else}{part}{/if}{/each}</span
					>
				{/snippet}
				{#snippet card(sheet)}
					<PersonCard
						person={recipe.createdBy}
						asTitle={sheet}
						compact={!sheet}
						colored
						onnavigate={() => (authorOpen = false)}
					/>
				{/snippet}
			</PersonPeek>
		</span>
		{#if !own || recipe.tastyCount > 0}
			<span
				data-byline-tasty
				class="-ml-5 flex shrink-0 items-center whitespace-nowrap tabular-nums"
			>
				<span aria-hidden="true" class="w-5 text-center">·</span>
				<TastyButton
					inline
					id={recipe.id}
					active={recipe.tasty}
					count={recipe.tastyCount}
					readonly={own}
					onchange={ontasty}
				/>
				{#if tastyBy.length > 0}
					<span class="ml-2 flex"><TastyPeople people={tastyBy} {changed} max={3} /></span>
				{/if}
			</span>
		{/if}
	</div>
</div>
