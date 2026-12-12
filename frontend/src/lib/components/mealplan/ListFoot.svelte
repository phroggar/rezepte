<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ShoppingBasket from '@lucide/svelte/icons/shopping-basket';
	import { Popover, Tooltip } from 'bits-ui';
	import type { LinkedList } from '#lib/api/mealplan.js';
	import CardLink from '#lib/components/ui/CardLink.svelte';
	import { fitFoot } from '#lib/mealplan/foot-fit.js';
	import { m } from '#lib/paraglide/messages.js';
	import { listEntryHref } from '#lib/shopping/href.js';
	import { byListName } from '#lib/shopping/plan-ref.js';
	import { narrow } from '#lib/ui/narrow.js';

	/**
	 * A plan card's lists, each a bar in the list tint: basket, name, and a
	 * check at the end once its block is bought and removed: then no link, since the
	 * list has nothing left to show for it. On a column's card the
	 * foot is a band across the bottom edge, its basket under the title; in a
	 * row the bars run from the title to the row's end, at most 20rem. Each
	 * list its own bar while they fit (`fitFoot`: one on a card, two in a
	 * row, no name cut), else one "2 Listen" bar that opens them all below
	 * the card. Measured unseen first, so no cut name flashes past.
	 */
	let {
		lists,
		entryId,
		edge = false
	}: {
		lists: LinkedList[];
		entryId: string;
		/** The column card's band: square, across the bottom edge. */
		edge?: boolean;
	} = $props();

	const sorted = $derived(byListName(lists));
	const allShopped = $derived(lists.length > 0 && lists.every((l) => l.cleared));

	let foot = $state<HTMLElement>();
	let room = $state(0);
	let widths = $state<number[]>([]);
	const measured = $derived(room > 0 && sorted.every((_, i) => (widths[i] ?? 0) > 0));
	// Half a pixel of slack: sub-pixel widths would spill the last letter.
	const each = $derived(
		fitFoot(
			sorted.map((_, i) => widths[i] ?? 0),
			room - 0.5,
			edge ? 1 : 2
		) === 'each'
	);

	/**
	 * Below the card it belongs to and as wide: a column's card, or on a
	 * phone the day's card. A desktop row runs across the page, so there it
	 * hangs from the foot itself, as wide as its bars.
	 */
	const anchor = $derived(
		!foot
			? null
			: edge
				? (foot.closest('article') as HTMLElement | null)
				: narrow.current
					? (foot.closest('section') as HTMLElement | null)
					: foot
	);
	let content = $state<HTMLElement | null>(null);

	const listName = (l: LinkedList) => m.link_aria({ kind: m.link_kind_list(), name: l.name });

	// One look for a bar and the band: the list tint, icons at a fixed size,
	// the name on one line, the end mark pushed to the far edge.
	const bar =
		'flex w-full min-w-0 items-center gap-1.5 text-caption font-semibold whitespace-nowrap text-success-foreground';
	const shape = $derived(
		edge
			? 'h-9 px-2.5'
			: 'h-8 rounded-lg bg-success-soft px-2.5 dark:ring-1 dark:ring-success-foreground/10 dark:ring-inset'
	);
	// In the card-wide popover: the bar on the surface, a long name wrapping.
	const roomy = 'min-h-8 rounded-lg bg-surface px-2.5 py-1.5 whitespace-normal!';
	const press =
		'transition hover:[&_[data-name]]:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';
</script>

{#snippet inner(name: string, shopped: boolean)}
	<ShoppingBasket class="size-3.5 shrink-0 {shopped ? 'opacity-80' : ''}" aria-hidden="true" />
	<span
		data-name
		class="min-w-0 wrap-break-word hyphens-auto underline-offset-2 {shopped ? 'font-normal' : ''}"
		>{name}{#if shopped}<span class="sr-only">, {m.link_shopped()}</span>{/if}</span
	>
	<span class="ml-auto flex size-3.5 shrink-0" aria-hidden="true">
		{#if shopped}<Check class="size-3.5" strokeWidth={2.5} />{/if}
	</span>
{/snippet}

<!--
	A bought list's bar: done, not disabled. The name drops to regular weight
	(an opacity would take the light tint under 4.5:1), the check stays full,
	and nothing invites a click. Under a mouse it says "All bought"; no tab
	stop and no description, the bar's sr-only text already says it.
-->
{#snippet done(name: string, cls: string, offset = 6)}
	<Tooltip.Provider delayDuration={300}>
		<Tooltip.Root>
			<Tooltip.Trigger>
				<!-- Its tabindex dropped: a status, not a stop. -->
				<!-- eslint-disable-next-line @typescript-eslint/no-unused-vars -->
				{#snippet child({ props: { tabindex, ...props } })}
					<span {...props} aria-describedby={undefined} class="{cls} cursor-default"
						>{@render inner(name, true)}</span
					>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Content
					side="bottom"
					sideOffset={offset}
					class="z-50 rounded-md bg-inverse px-2.5 py-1.5 text-micro text-inverse-foreground shadow-dialog"
				>
					{m.link_all_shopped()}
				</Tooltip.Content>
			</Tooltip.Portal>
		</Tooltip.Root>
	</Tooltip.Provider>
{/snippet}

<div
	bind:this={foot}
	bind:clientWidth={room}
	class="relative z-10 min-w-0 {edge
		? 'border-t border-success-foreground/15 bg-success-soft'
		: 'w-full max-w-80'} {measured ? '' : 'invisible'}"
>
	{#if each}
		<ul aria-label={m.plans_card_lists()} class="flex flex-col {edge ? '' : 'gap-1.5'}">
			{#each sorted as list (list.id)}
				<li class="flex min-w-0">
					{#if list.cleared}
						<!-- Bought and cleared: its block is gone, so the list has nothing to show for it. -->
						{@render done(list.name, `${bar} ${shape}`)}
					{:else}
						<CardLink
							href={listEntryHref(list.id, entryId)}
							aria-label={listName(list)}
							data-stamp
							class="{bar} {shape} {press}">{@render inner(list.name, false)}</CardLink
						>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<Popover.Root>
			<Popover.Trigger
				aria-label={lists.length === 1
					? m.link_all_lists_one_show()
					: m.link_all_lists_show({ count: lists.length })}
				data-stamp
				class="{bar} {shape} {press}"
			>
				<ShoppingBasket class="size-3.5 shrink-0" aria-hidden="true" />
				<span data-name class="min-w-0 underline underline-offset-2"
					>{lists.length === 1
						? m.link_all_lists_one()
						: m.link_all_lists({ count: lists.length })}</span
				>
				<span class="ml-auto flex shrink-0 items-center gap-1" aria-hidden="true">
					{#if allShopped}<Check class="size-3.5" strokeWidth={2.5} />{/if}
					<ChevronDown class="size-3.5" />
				</span>
			</Popover.Trigger>
			<Popover.Portal>
				<!-- The popup takes the focus itself, so no list lights up as if picked;
				     it is focused before it is placed, so a scroll to it would jump the page. -->
				<Popover.Content
					bind:ref={content}
					tabindex={-1}
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						content?.focus({ preventScroll: true });
					}}
					role="dialog"
					aria-label={m.plans_card_lists()}
					side="bottom"
					align="start"
					sideOffset={6}
					collisionPadding={12}
					customAnchor={anchor}
					class="z-50 w-[var(--bits-floating-anchor-width)] rounded-2xl bg-success-soft p-2.5 text-success-foreground shadow-float ring-4 ring-background outline-none dark:shadow-float-dark"
				>
					<p class="px-2.5 pt-1 pb-2 text-caption opacity-75">{m.plans_card_lists()}</p>
					<ul class="flex flex-col gap-1.5">
						{#each sorted as list (list.id)}
							<li class="flex min-w-0">
								{#if list.cleared}
									{@render done(list.name, `${bar} ${roomy}`, 22)}
								{:else}
									<!-- Outside the card's drop zone a real link again. -->
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by listEntryHref -->
									<a
										href={listEntryHref(list.id, entryId)}
										aria-label={listName(list)}
										class="{bar} {roomy} {press}">{@render inner(list.name, false)}</a
									>
								{/if}
							</li>
						{/each}
					</ul>
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	{/if}

	<!-- What the foot measures: each list's bar at its natural width. -->
	<div
		aria-hidden="true"
		class="pointer-events-none invisible absolute top-0 left-0 flex h-0 w-max flex-col items-start overflow-hidden"
	>
		{#each sorted as list, i (list.id)}
			<span bind:offsetWidth={widths[i]} class="{bar} w-max! {shape}"
				>{@render inner(list.name, !!list.cleared)}</span
			>
		{/each}
	</div>
</div>
