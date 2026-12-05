<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Button from '#lib/components/ui/Button.svelte';
	import { resolve } from '$app/paths';
	import { Dialog } from 'bits-ui';
	import type { RecipeDate } from '#lib/api/mealplan.js';
	import FaceStack from '#lib/components/ui/FaceStack.svelte';
	import { planLabel, splitOverview } from '#lib/mealplan/recipe-dates.js';
	import { dayLabel, mondayOf } from '#lib/mealplan/week.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { planJumpHref } from '#lib/shopping/plan-ref.js';

	// Every date of a recipe in the reader's plans, set like a book's table
	// of contents: italic heads, a date column, the plan's name, its people,
	// hairlines. Each row leads to the meal in its plan.
	let {
		dates,
		today,
		titleId,
		sheet,
		onnavigate
	}: {
		dates: RecipeDate[];
		today: string;
		/** The title's id, which the popover names itself by. */
		titleId: string;
		/** In the phone's sheet the title is the dialog's own (`Dialog.Title`). */
		sheet: boolean;
		/** A link was followed: the popover or sheet closes. */
		onnavigate: () => void;
	} = $props();
	const titleClass = 'font-display text-ticket-title text-text italic';

	const split = $derived(splitOverview(dates, today));
	const thisMonday = $derived(mondayOf(today));
	// The hairlines on the ground they sit on: `border` reads on the sheet's
	// background but vanishes on the dark popover, which has its own token.
	const hairline = $derived(
		sheet
			? 'border-t border-border/60'
			: 'border-t border-popover-border/60 dark:border-popover-border'
	);
	// A row's highlight under the pointer, the keyboard and a press: one
	// opaque tone per ground (`--hl`), which the faces' ring takes too, or it
	// draws a halo of the old ground. On the sheet's light `background` the
	// popover's highlight token is the ground itself, so the sheet lifts to
	// `surface`; in dark both take the text's 7% wash over their ground.
	const highlight = $derived(
		`${sheet ? '[--hl:var(--color-surface)] dark:[--hl:color-mix(in_srgb,var(--color-text)_7%,var(--color-background))]' : '[--hl:var(--color-popover-highlight)] dark:[--hl:color-mix(in_srgb,var(--color-text)_7%,var(--color-popover))]'} hover:bg-(--hl) focus-visible:bg-(--hl) active:bg-(--hl)`
	);
	const ring = $derived(
		`${sheet ? 'ring-background' : 'ring-popover'} group-hover:ring-(--hl) group-focus-visible:ring-(--hl) group-active:ring-(--hl)`
	);
</script>

<!-- One grid for both sections, rows as its subgrid: the date column is as
     wide as the longest date, the same in every row, and leaves the name
     the rest. -->
{#snippet section(title: string, list: RecipeDate[], ahead: boolean)}
	{#if list.length}
		<p class="col-span-full pt-3 pb-1.5 font-display text-caption text-text-muted italic">
			{title}
		</p>
		<!-- `role`: Safari drops a list's semantics with its bullets. -->
		<ul role="list" class="col-span-full grid grid-cols-subgrid">
			{#each list as date (date.entryId)}
				<!-- The hairline sits on the row's item, so the link's highlight can
				     reach past the text into the panel's padding (`-mx-2 px-2`)
				     while text and hairlines stay put. -->
				<li class="col-span-full -mx-2 grid grid-cols-subgrid {hairline}">
					<a
						href={planJumpHref(date.planId, date.day, date.entryId, thisMonday)}
						onclick={onnavigate}
						class="group col-span-full grid min-h-10.5 grid-cols-subgrid items-center px-2 {highlight} focus-visible:outline-2 focus-visible:outline-primary"
					>
						<span
							class="font-display text-body whitespace-nowrap tabular-nums {ahead
								? 'text-plan-foreground'
								: 'text-text-muted'}">{dayLabel(date.day, getLocale())}</span
						>
						<span
							data-plan-name
							class="truncate text-body-sm {ahead ? 'text-text' : 'text-text-muted'}"
							>{planLabel(date)}</span
						>
						<!-- Faces and the chevron share the last column, so the row keeps
						     its shape when the faces give way below 340px. -->
						<span class="flex items-center gap-1.5 justify-self-end">
							<FaceStack
								people={date.people}
								slots={3}
								size="xs"
								{ring}
								class="max-[339px]:hidden"
							/>
							<ChevronRight
								aria-hidden="true"
								class="size-4 text-text-muted transition group-hover:text-text group-focus-visible:text-text motion-safe:group-hover:translate-x-0.5 motion-safe:group-focus-visible:translate-x-0.5 motion-reduce:transition-none"
							/>
						</span>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

<div class="flex items-baseline justify-between gap-2">
	{#if sheet}
		<Dialog.Title id={titleId} class={titleClass}>{m.recipe_plan_title()}</Dialog.Title>
	{:else}
		<h2 id={titleId} class={titleClass}>{m.recipe_plan_title()}</h2>
	{/if}
	<p class="text-micro text-text-muted">{m.recipe_plan_count({ count: dates.length })}</p>
</div>
<div class="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 max-[399px]:gap-x-2.5">
	{@render section(m.recipe_plan_upcoming(), split.ahead, true)}
	{@render section(m.recipe_plan_before(), split.before, false)}
</div>
<div class="-mx-2 mt-0.5 px-2 pt-3 {hairline}">
	<Button
		variant="text"
		size="sm"
		href="{resolve('/settings')}?show=plan-dates"
		onclick={onnavigate}>{m.recipe_plan_hide()}</Button
	>
</div>
