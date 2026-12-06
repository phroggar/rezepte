<script lang="ts">
	import type { Snippet } from 'svelte';
	import Clock from '@lucide/svelte/icons/clock';
	import CookingPot from '@lucide/svelte/icons/cooking-pot';
	import { formatMinutes } from '#lib/recipe/format.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		prepMinutes,
		cookMinutes,
		servings,
		plan
	}: {
		prepMinutes: number | null;
		cookMinutes: number | null;
		/** The servings control, the card's first cell; none without ingredients. */
		servings?: Snippet;
		/** The plan row: the card's bottom strip on phones, a row of the card's width under it from md. */
		plan?: Snippet;
	} = $props();

	const times = $derived(
		[
			{ minutes: prepMinutes, label: m.recipe_prep_time(), Icon: Clock },
			{ minutes: cookMinutes, label: m.recipe_cook_time(), Icon: CookingPot }
		].filter((t) => t.minutes !== null)
	);
	// The servings or a time: the card's top part.
	const counted = $derived(!!servings || times.length > 0);
	/** A lone time takes both phone halves. */
	const timeSpan = $derived(times.length === 1 ? 'col-span-2 justify-center' : '');
</script>

<!-- Narrow: one card, the servings on top, the times as two halves, the plan
     as its strip. From a 34rem container (`@container` in RecipeView) the
     cells share one row. From md the card loses its fill and keeps hairlines,
     the plan under it, both as wide as the column.
     In one row the servings take twice a time's share. -->
<div
	data-testid="recipe-facts"
	class="grid overflow-hidden rounded-xl border border-border bg-surface md:grid-cols-[minmax(0,1fr)] md:gap-2.5 md:overflow-visible md:rounded-none md:border-0 md:bg-transparent"
>
	{#if counted}
		<div class="grid grid-cols-2 md:rounded-xl md:border md:border-border @min-[34rem]:flex">
			{#if servings}
				<div
					class="col-span-2 flex items-center px-3 py-3 md:px-4.5 @min-[34rem]:flex-[2_1_0%] {times.length
						? 'border-b border-border @min-[34rem]:border-b-0'
						: ''}"
				>
					{@render servings()}
				</div>
			{/if}
			{#each times as { minutes, label, Icon }, i (label)}
				<div
					class="flex min-w-0 items-center gap-2.5 border-border px-3.5 py-3 md:px-4.5 @min-[34rem]:flex-[1_1_0%] @min-[34rem]:justify-center {timeSpan} {i >
					0
						? 'border-l'
						: servings
							? '@min-[34rem]:border-l'
							: ''}"
				>
					<Icon class="size-4.5 shrink-0 text-text-muted" aria-hidden="true" />
					<span class="flex min-w-0 flex-col">
						<!-- A long time breaks between hours and minutes on a narrow
						     phone ("2 hr" / "30 min"), never inside a number and its unit. -->
						<span class="font-display text-card font-semibold">
							{formatMinutes(minutes!).replace(/(\d) /g, '$1\u00A0')}
						</span>
						<span class="text-caption whitespace-nowrap text-text-muted">{label}</span>
					</span>
				</div>
			{/each}
		</div>
	{/if}
	{#if plan}
		<!-- From md the row draws its own hairline box, so a popover it opens
		     lines up with that box's edges. -->
		<div class="border-border md:border-0 {counted ? 'border-t' : ''}">
			{@render plan()}
		</div>
	{/if}
</div>
