<script lang="ts">
	import { Checkbox } from 'bits-ui';
	import { prefersReducedMotion } from 'svelte/motion';
	import { backOut } from 'svelte/easing';
	import { fade, scale } from 'svelte/transition';
	import CalendarPlus from '@lucide/svelte/icons/calendar-plus';
	import Check from '@lucide/svelte/icons/check';
	import ShoppingBasket from '@lucide/svelte/icons/shopping-basket';
	import type { GalleryImage, IngredientGroup } from '#lib/api/recipes.js';
	import { tickKey } from '#lib/recipe/checked.js';
	import { isChecked, toggle } from '#lib/recipe/checked.svelte.js';
	import { formatFactor, formatServings } from '#lib/recipe/format.js';
	import { MIN_ROWS, splitColumns, type ColumnPart } from '#lib/recipe/ingredient-columns.js';
	import { shoppingList } from '#lib/recipe/ingredient-text.js';
	import { formatQuantityFor } from '#lib/recipe/scale.js';
	import { copyText } from '#lib/clipboard.js';
	import AddToListDialog from '#lib/components/shopping/AddToListDialog.svelte';
	import AddToPlanDialog from '#lib/components/mealplan/AddToPlanDialog.svelte';
	import CopyIcon from '#lib/components/icons/CopyIcon.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		recipeId,
		groups,
		servings,
		baseServings,
		copyable = false,
		addable = false,
		columns: split = false,
		title,
		cover = null,
		onplanned
	}: {
		recipeId: string;
		groups: IngredientGroup[];
		/** The servings the user chose (1-99). */
		servings: number;
		/** The recipe's stored servings - what every quantity is written for. */
		baseServings: number;
		/** Ends the card in a tear-off shopping list. */
		copyable?: boolean;
		/** Adds the basket button; only where the recipe is the signed-in user's own to add. */
		addable?: boolean;
		/** Two columns on a tablet, where the stacked recipe spans the page. */
		columns?: boolean;
		/** The recipe's title, for the add-to-list dialog; the plan button needs it. */
		title?: string;
		/** The recipe's cover, for the plan dialog's picture. */
		cover?: GalleryImage | null;
		/** Called once the plan dialog has put the recipe on a plan. */
		onplanned?: () => void;
	} = $props();

	const uid = $props.id();
	let slipIcon = $state<CopyIcon>();
	const focus =
		'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
	// A label too long for its key (large text) wraps inside it, centered.
	const key =
		'flex min-w-0 items-center justify-center rounded-xl text-center leading-tight font-semibold text-balance transition active:scale-[.98]';
	const quiet =
		'min-h-11 flex-1 gap-1.5 bg-surface px-2 py-1.5 text-body-sm text-primary shadow-card hover-tint';
	let adding = $state(false);
	let planning = $state(false);
	const scaled = $derived(servings !== baseServings);
	// A check springs in and a recomputed amount answers the stepper with a
	// brief grow; neither moves under reduced motion. Taking a check back has
	// no out transition, so it snaps.
	const grow = $derived(prefersReducedMotion.current ? 0 : 150);
	const columns = $derived(splitColumns(groups, split ? MIN_ROWS : Infinity));
	const twoUp = $derived(columns[1].length > 0);
	const columnGrid = $derived(
		`col-span-full grid grid-cols-subgrid content-start ${
			twoUp
				? 'min-[600px]:max-[840px]:col-span-1 min-[600px]:max-[840px]:grid-cols-[22px_max-content_minmax(0,1fr)] min-[600px]:max-[840px]:gap-x-2'
				: ''
		}`
	);
	// A divider under every row but a group's last; a group broken across the
	// columns keeps it under the left column's last row only while they stack.
	const rowRule = (part: ColumnPart, index: number) =>
		index === groups[part.group].ingredients.length - 1
			? ''
			: index === part.to - 1
				? 'border-b min-[600px]:max-[840px]:border-b-0'
				: 'border-b';
	const checkedAt = (g: number, i: number) => isChecked(tickKey(recipeId, g, i));
	const total = $derived(groups.reduce((sum, group) => sum + group.ingredients.length, 0));
	const open = $derived(
		groups.reduce(
			(sum, group, g) => sum + group.ingredients.filter((_, i) => !checkedAt(g, i)).length,
			0
		)
	);
</script>

<div class="rounded-2xl bg-surface px-6 pt-[22px] pb-2.5">
	{#if scaled}
		<!-- A group heading starts its column without a top margin, so the hint keeps the gap. -->
		<p
			class="text-caption font-medium text-text-muted {groups[0]?.name ? 'mb-5' : 'mb-3'}"
			in:fade={{ duration: grow }}
		>
			{@render scaledHint(formatFactor(baseServings, servings))}
		</p>
	{/if}
	<!-- The factor is the hint's one figure: orange and semibold, as an amount. -->
	{#snippet scaledHint(factor: string)}
		{@const hint = m.servings_scaled_hint({ servings: formatServings(servings), factor })}
		{@const at = hint.lastIndexOf(`×${factor}`)}
		{#if at < 0}{hint}{:else}{hint.slice(0, at)}<span class="font-semibold text-primary"
				>×{factor}</span
			>{hint.slice(at + factor.length + 1)}{/if}
	{/snippet}
	{#snippet column(parts: ColumnPart[], right: boolean)}
		{#each parts as part (part.group)}
			{@const group = groups[part.group]}
			{@const groupIndex = part.group}
			{#if part.heading}
				<h3
					class="col-span-full mt-5 mb-2 font-display text-body-lg font-medium text-primary italic {right
						? 'min-[600px]:max-[840px]:first:mt-0'
						: 'first:mt-0'}"
				>
					{group.name}
				</h3>
			{/if}
			<ul class="col-span-full grid grid-cols-subgrid">
				{#each group.ingredients.slice(part.from, part.to) as ingredient, i (i)}
					{@const ingredientIndex = part.from + i}
					{@const key = tickKey(recipeId, groupIndex, ingredientIndex)}
					{@const rowChecked = isChecked(key)}
					{@const amountInk = rowChecked
						? 'text-text-muted transition-colors duration-220 ease-glide'
						: 'text-primary'}
					{@const amount = formatQuantityFor(ingredient.quantity, baseServings, servings)}
					<!-- The ink fades to muted with the strike and snaps back without it.
						 The number gets the shared column; the unit leads the name, so a
					     long unit wraps with the text instead of widening every row. -->
					<li
						class="group/tick col-span-full grid min-h-11 grid-cols-subgrid content-center items-baseline border-dashed border-border py-2 md:min-h-10 {rowRule(
							part,
							ingredientIndex
						)}"
					>
						<!-- On the first line, beside the amount, however far the name wraps.
						     The `::after` takes the tap to 44px; the border is outside it.
						     A pointer over the row (hover-capable only) rings it in primary. -->
						<Checkbox.Root
							id="{uid}-tick-{groupIndex}-{ingredientIndex}"
							checked={rowChecked}
							onCheckedChange={() => toggle(key)}
							aria-label={ingredient.name}
							class="relative mt-[calc((1lh_-_20px)/2)] flex size-5 items-center justify-center self-start rounded-full border-[1.5px] border-handle text-body transition after:absolute after:-inset-3.5 after:content-[''] data-[state=checked]:border-primary data-[state=checked]:bg-primary group-hover/tick:data-[state=unchecked]:border-primary group-hover/tick:data-[state=unchecked]:bg-primary/10"
						>
							{#snippet children({ checked: isRowChecked })}
								{#if isRowChecked}
									<span class="flex" in:scale={{ start: 0.4, duration: grow, easing: backOut }}>
										<Check class="size-3 text-primary-foreground" aria-hidden="true" />
									</span>
								{/if}
							{/snippet}
						</Checkbox.Root>
						<!-- Cooks tap the word, not the circle: amount and name label the
						     checkbox, so the whole row ticks and the box stays the one control.
						     `contents` keeps both cells on the row's subgrid. -->
						<label for="{uid}-tick-{groupIndex}-{ingredientIndex}" class="contents cursor-pointer">
							<!-- Keyed on the text, so only an amount the servings changed answers;
							 it starts at 60% ink, as an empty frame would read as a flicker. -->
							{#key amount}
								<span
									class="origin-right text-right text-body font-semibold tabular-nums {amountInk}"
									in:scale={{ start: 0.9, opacity: 0.6, duration: grow }}
								>
									<span class="strike" data-struck={rowChecked || undefined}>{amount}</span>
								</span>
							{/key}
							<!-- German compounds ("Rinderhackfleischbällchen") outrun a 320px row, so
						     they hyphenate; the limit keeps "Muskatnuss" whole on the next line. -->
							<span class="text-body break-words hyphens-auto [hyphenate-limit-chars:12_6_6]">
								<!-- One struck run, so the space between unit and name is struck too. -->
								<span
									class="strike {rowChecked ? 'text-text-muted' : 'text-text'}"
									data-struck={rowChecked || undefined}
								>
									{#if ingredient.unit}
										<span class="font-semibold {amountInk}">{ingredient.unit}</span>
									{/if}
									{ingredient.name}
								</span>
								{#if ingredient.note}
									<span class="text-caption text-text-muted">({ingredient.note})</span>
								{/if}
							</span>
						</label>
					</li>
				{/each}
			</ul>
		{/each}
	{/snippet}
	<!-- Two columns only on a tablet, where the stacked list spans the full card;
	     the split lives in splitColumns, so a column never ends on a stray divider.
	     Stacked, both columns share this grid, so every number ends on one edge;
	     side by side, each column lines up its own. -->
	<div
		class="grid grid-cols-[22px_max-content_minmax(0,1fr)] content-start gap-x-2 {twoUp
			? 'min-[600px]:max-[840px]:grid-cols-2 min-[600px]:max-[840px]:gap-x-5'
			: ''}"
	>
		<div class="{columnGrid} min-w-0">{@render column(columns[0], false)}</div>
		{#if twoUp}
			<div
				class="{columnGrid} min-w-0 border-dashed border-border min-[600px]:max-[840px]:border-l min-[600px]:max-[840px]:pl-5"
			>
				{@render column(columns[1], true)}
			</div>
		{/if}
	</div>
	{#if copyable}
		<!-- One sheet with the list: the notches are page-colored circles centered on the tear line, so card and stub each lose half. -->
		<div class="relative -mx-6 mt-2.5 -mb-2.5">
			<div class="mx-[18px] dotted-rule" aria-hidden="true"></div>
			<span
				class="absolute top-0.5 -left-[11px] size-[22px] -translate-y-1/2 rounded-full bg-background"
				aria-hidden="true"
			></span>
			<span
				class="absolute top-0.5 -right-[11px] size-[22px] -translate-y-1/2 rounded-full bg-background"
				aria-hidden="true"
			></span>
			<!-- Title over a tray of actions; side by side only where the card is
			     wide enough for both whole (the stacked tablet card). A phone and
			     the desktop column always stack, so nothing wraps by chance. -->
			<div class="@container px-6 pt-4 pb-5">
				<div
					class="flex flex-col gap-3.5 @[34rem]:flex-row @[34rem]:items-center @[34rem]:justify-between @[34rem]:gap-8"
				>
					<span class="min-w-0">
						<span
							id="{uid}-slip-title"
							class="block font-display text-body-lg/normal font-medium text-primary italic"
						>
							{m.ingredients_slip_title()}
						</span>
						<span id="{uid}-slip" class="block text-caption text-text-muted">
							{open === 0
								? m.ingredients_slip_done()
								: m.ingredients_slip_count({ open, total, servings: formatServings(servings) })}
						</span>
					</span>
					{#if addable || open > 0}
						<!-- A tray pressed into the stub: the primary is a ticket across
						     it, punched like the slip, with the quieter keys under it. -->
						<!-- Copy alone (a recipe not the reader's own) is a plain key: a
						     tray says "a set of actions". -->
						<div
							role="group"
							aria-labelledby="{uid}-slip-title"
							class="@container/tray flex shrink-0 flex-col gap-1.5 @[34rem]:w-88 {addable
								? '-mx-3 rounded-2xl bg-background p-1.5 inset-shadow-hole @[34rem]:mx-0'
								: ''}"
						>
							{#if addable}
								<button
									type="button"
									onclick={() => (adding = true)}
									class="relative {key} min-h-12 gap-2 px-3 py-1.5 text-body-sm md:min-h-11 {open ===
									0
										? 'text-primary'
										: 'text-primary-foreground drop-shadow-lift'} {focus}"
								>
									<!-- Everything at home: nothing is left to add, so the ticket
									     is quiet, still there for adding on purpose. -->
									<span
										class="ticket absolute inset-0 rounded-lg {open === 0
											? 'bg-surface dark:inset-ring dark:inset-ring-border'
											: 'bg-primary'}"
										aria-hidden="true"
									></span>
									<ShoppingBasket class="relative size-[18px] shrink-0" aria-hidden="true" />
									<span class="relative">{m.ingredients_slip_add()}</span>
								</button>
							{/if}
							<!-- Side by side while both labels fit; stacked when the text is
							     large (the query is in rem, which grows with it). -->
							<div class="flex gap-1.5 empty:hidden @max-[15rem]/tray:flex-col">
								{#if open > 0}
									<button
										type="button"
										aria-describedby="{uid}-slip"
										onclick={async () => {
											if (
												await copyText(
													shoppingList(groups, baseServings, servings, checkedAt),
													m.ingredients_slip_copied()
												)
											) {
												slipIcon?.play();
											}
										}}
										class="{key} {quiet} {focus}"
									>
										<CopyIcon bind:this={slipIcon} class="size-[18px] shrink-0" />
										{m.ingredients_slip_copy()}
									</button>
								{/if}
								{#if addable && title}
									<button
										type="button"
										aria-haspopup="dialog"
										onclick={() => (planning = true)}
										class="{key} {quiet} {focus}"
									>
										<CalendarPlus class="size-[18px] shrink-0" aria-hidden="true" />
										{m.plan_add_from_recipe()}
									</button>
								{/if}
							</div>
						</div>
					{/if}
				</div>
			</div>
		</div>
	{/if}
</div>
{#if addable}
	<AddToListDialog bind:open={adding} {recipeId} {groups} {baseServings} {servings} {title} />
	{#if title}
		<AddToPlanDialog bind:open={planning} {recipeId} {title} {servings} {cover} {onplanned} />
	{/if}
{/if}

<style>
	/* The ticket's hover veil is on the ticket, not under it: the button
	   behind the mask shows only at the notches. The same veil as the
	   `hover-tint` utility in app.css; change both together. */
	@media (hover: hover) {
		button:hover > .ticket {
			background-image: linear-gradient(color-mix(in oklab, currentColor 14%, transparent) 0 0);
		}
	}
	/* The ticket's punched sides, the tray showing through. A mask takes only
	   alpha, so the gradient's color is no color of the design. */
	.ticket {
		--notch: 7px;
		mask:
			radial-gradient(circle at 0 50%, transparent var(--notch), black calc(var(--notch) + 0.5px))
				left / 51% 100% no-repeat,
			radial-gradient(
					circle at 100% 50%,
					transparent var(--notch),
					black calc(var(--notch) + 0.5px)
				)
				right / 51% 100% no-repeat;
	}
</style>
