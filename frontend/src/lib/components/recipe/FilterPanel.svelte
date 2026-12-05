<script lang="ts">
	import { closeOnBack } from '#lib/ui/close-on-back.svelte.js';
	import { countWhileOpen } from '#lib/ui/open-dialogs.svelte.js';
	import { Dialog } from 'bits-ui';
	import Filter from '@lucide/svelte/icons/filter';
	import { fly, scale } from 'svelte/transition';
	import type { TransitionConfig } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import Button from '#lib/components/ui/Button.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import TagChip from '#lib/components/ui/TagChip.svelte';
	import Slider from '#lib/components/ui/Slider.svelte';
	import Switch from '#lib/components/ui/Switch.svelte';
	import Overlay from '#lib/components/ui/Overlay.svelte';
	import SheetHandle from '#lib/components/ui/SheetHandle.svelte';
	import { formatMinutes } from '#lib/recipe/format.js';
	import { isSort, type Sort } from '#lib/recipe/query.js';
	import type { Author } from '#lib/api/recipes.js';
	import { TIME_STOPS, timeStopIndex, timeStopMinutes } from '#lib/recipe/time-filter.js';
	import { m } from '#lib/paraglide/messages.js';
	import { narrow } from '#lib/ui/narrow.js';

	// The filter dialog itself - centered on desktop, a bottom sheet on
	// phones. One section per filter kind ("Zeit", "Favoriten" and
	// "Sortierung"): each is its own sibling `<section>` rather than a
	// rebuild of this shell.
	//
	// Tags are deliberately not among them. They had a section here once,
	// listing the same tags the chip row on the page already shows - two
	// places to set one filter, and the tag list was long enough to push
	// every other section out of sight. The chip row is the one place tags
	// are filtered from (see TagFilter.svelte); what is left here is what
	// has nowhere else to live.
	//
	// Bits UI `Dialog` rather than
	// `Popover`: Popover positions its content with Floating UI, which
	// writes inline `position`/`transform` that Tailwind classes can't
	// reliably override, so the phone sheet would fight the library.
	// `Dialog.Content`'s classes are ours to place, exactly like
	// `BaseDialog` and `CommandPalette`.
	//
	// The sort section only renders here on phones (`md:hidden` below): on
	// desktop the same control sits in row 1 of the page head, next to this
	// panel's own trigger, where there is room for it outside the panel.
	let {
		maxMinutes,
		favoritesOnly,
		author,
		authors,
		sort,
		sortOptions,
		filterCount,
		onmaxminutes,
		onfavorites,
		onauthor,
		onsort,
		onreset,
		open = $bindable(false)
	}: {
		/** Currently selected maximum total time in minutes, 0 = off -
		 * scoped to this section, unlike `filterCount`. */
		maxMinutes: number;
		/** Whether the "Nur Favoriten" switch is on - scoped to this
		 * section, like `maxMinutes`. */
		favoritesOnly: boolean;
		/** Username the list is narrowed to, `''` = off - scoped to this
		 * section, like `maxMinutes`. */
		author: string;
		/** Everyone who has written a recipe, with their counts. The section
		 * hides itself below two of them: an instance where one person writes
		 * everything has nothing to filter. */
		authors: Author[];
		/** Currently selected result order - scoped to this section, like
		 * `maxMinutes`. Not counted into `filterCount`: sorting reorders
		 * the grid rather than narrowing it, so it never turns "no recipes
		 * match" into "no recipes at all" the way a real filter would. */
		sort: Sort;
		/** The orders on offer, named by the page: the default one reads
		 * differently while a search is on. */
		sortOptions: { value: Sort; label: string }[];
		/** Total active filters across the whole overview - the tag chips
		 * outside this panel included, since "Reset all filters"
		 * below clears those too and only shows while there is something
		 * to clear. The page owns that state, this panel owns none of it.
		 * The trigger carries no count: every active filter already stands
		 * as a chip under it (ActiveFilters), and a number beside them
		 * counted something different from the chips. */
		filterCount: number;
		onmaxminutes: (value: number) => void;
		onfavorites: (value: boolean) => void;
		onauthor: (value: string) => void;
		onsort: (value: Sort) => void;
		onreset: () => void;
		/** Whether the panel is showing; bindable so the active-filter chips
		 * on the page can open it. */
		open?: boolean;
	} = $props();

	countWhileOpen(() => open);
	closeOnBack(
		() => open,
		() => (open = false)
	);

	const uid = $props.id();
	const timeHeadingId = `${uid}-time-heading`;
	const favoritesHeadingId = `${uid}-favorites-heading`;
	const authorHeadingId = `${uid}-author-heading`;

	const sortHeadingId = `${uid}-sort-heading`;

	function handleSort(value: string) {
		// Select's `value` is a plain string (any Bits UI item value fits);
		// narrowed back to Sort since sortOptions only ever offers the
		// known values as options, so this always succeeds in practice.
		if (isSort(value)) {
			onsort(value);
		}
	}

	// Where the thumb sits, which is not the same thing as the filter that is
	// running: the label has to follow the drag from the first step, while
	// the grid waits for the release (see `Slider`'s `oncommit`). A writable
	// `$derived` is exactly that shape - the drag assigns to it, and any
	// change to the bound the page holds ("Reset all filters", the
	// back button, a shared link) recomputes it and takes the thumb back,
	// so it never rests somewhere the grid is not.
	let timeIndex = $derived(timeStopIndex(maxMinutes));

	const timeMinutes = $derived(timeStopMinutes(timeIndex));
	const timeLabel = $derived(
		timeMinutes === 0
			? m.overview_filter_time_any()
			: m.overview_filter_time_upto({ duration: formatMinutes(timeMinutes) })
	);

	/** Where the body's own scrollbar sits, in the panel; null while it all fits. */
	let bar = $state<{ top: number; height: number; thumbTop: number; thumbHeight: number } | null>(
		null
	);

	// The body draws its own scrollbar, and keeps it in view whenever there is
	// more to scroll: iOS, and macOS by default, show the system's only while
	// a finger or wheel moves the list, so a body cut off between two sections
	// gave no sign that the sort order waited below. A section appearing (the
	// authors, once they load) changes the height without a resize of the
	// body itself, hence the mutation observer beside the resize one.
	function trackScroll(node: HTMLDivElement) {
		const update = () => {
			const { scrollTop, scrollHeight, clientHeight, offsetTop } = node;
			if (scrollHeight <= clientHeight) {
				bar = null;
				return;
			}
			const height = clientHeight - 8;
			const thumbHeight = Math.max(24, (height * clientHeight) / scrollHeight);
			bar = {
				top: offsetTop + 4,
				height,
				thumbHeight,
				thumbTop: (scrollTop / (scrollHeight - clientHeight)) * (height - thumbHeight)
			};
		};
		const resize = new ResizeObserver(update);
		resize.observe(node);
		const mutation = new MutationObserver(update);
		mutation.observe(node, { childList: true, subtree: true });
		node.addEventListener('scroll', update, { passive: true });
		update();
		return () => {
			resize.disconnect();
			mutation.disconnect();
			node.removeEventListener('scroll', update);
			bar = null;
		};
	}

	/**
	 * Scales in place as a centered dialog on desktop, slides up as a sheet
	 * on phones - matching the design system's "Dialog: fade + scale" and
	 * "Sheet: Dialog + slide" rows respectively. A `transition:` directive
	 * only ever names one function, so this picks between the two built-ins
	 * itself; `narrow` is read when the transition actually runs (each
	 * mount/unmount), so a resize between opens can't go stale.
	 */
	function panelTransition(node: HTMLElement): TransitionConfig {
		return narrow.current
			? fly(node, { y: 200, duration: prefersReducedMotion.current ? 0 : 250 })
			: scale(node, { duration: prefersReducedMotion.current ? 0 : 200, start: 0.95 });
	}
</script>

<!-- eslint-disable-next-line design/dialog-root -- its phone sheet and desktop card sit at their own anchors, which BaseDialog's centered shape cannot give; closeOnBack is wired above and preventScroll is off on purpose -->
<Dialog.Root bind:open>
	<!-- On a phone the trigger is the 44px icon square in every state, so the
	     field keeps its room; SearchBar's suggestions (`max-md:-right-14`)
	     assume this width to span the row. -->
	<Dialog.Trigger
		id="overview-filters"
		class="inline-flex h-11 shrink-0 items-center gap-2 rounded-md border border-border bg-surface hover-tint px-3.5 text-body-sm font-medium transition max-md:w-11 max-md:justify-center max-md:px-0"
	>
		<Filter class="size-4" aria-hidden="true" />
		<span class="max-md:sr-only">{m.overview_filter()}</span>
	</Dialog.Trigger>
	<Dialog.Portal>
		<Overlay />
		<Dialog.Content forceMount preventScroll={false}>
			{#snippet child({ props, open: isOpen })}
				{#if isOpen}
					<!-- Desktop: the same centered-dialog placement as `BaseDialog`
					     (fixed, centered by translate, `rounded-3xl`, `shadow-dialog`).
					     Phones (`max-md:`): anchored to the bottom edge instead, full
					     width, square bottom corners, `shadow-sheet` - `shadow-dialog`
					     casts downward and would fall off-screen from an edge pinned
					     to the bottom, `shadow-sheet` casts upward instead. The
					     `max-md:` utilities win on the cascade the same way
					     Button.svelte's `max-sm:h-14` overrides its base `h-12`. The
					     header and footer are `shrink-0`; the body below
					     (`min-h-0 flex-1 overflow-y-auto`) is the panel's only
					     scroll container, and with three short sections it never
					     reaches its own `max-h` to scroll at all - it stays as a
					     fallback for a viewport short enough to squeeze even this,
					     a phone in landscape with the on-screen keyboard up. While
					     the tag list was still a section here, it had a bounded
					     height and a scrollbar of its own inside this one, and two
					     nested scrollbars 200px apart is a guessing game about
					     which one a flick will move. -->
					<div
						{...props}
						class="fixed top-1/2 left-1/2 z-50 flex max-h-[min(70dvh,32rem)] w-[min(24rem,calc(100vw-2.5rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-3xl bg-surface p-6 shadow-dialog max-md:inset-x-0 max-md:top-auto max-md:bottom-0 max-md:max-h-(--sheet-height) max-md:w-full max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-b-none max-md:bg-background max-md:p-5 max-md:pt-0 max-md:pb-8 max-md:shadow-sheet"
						transition:panelTransition
					>
						<!-- On phones the panel is a sheet, so it carries the sheets'
						     handle; the desktop's dialog closes outside or on Done. -->
						<SheetHandle
							label={m.common_close()}
							onclose={() => (open = false)}
							class="-mx-5 md:hidden"
						/>
						<Dialog.Title class="shrink-0 font-display text-heading font-medium">
							{m.overview_filter()}
						</Dialog.Title>
						<!-- Reaches out into the panel's padding and takes it back
						     inside, so its scrollbar (drawn below, the system's
						     hidden) runs along the panel's edge rather than against
						     the switch and the select. -->
						<div
							{@attach trackScroll}
							class="-mx-6 mt-4 min-h-0 flex-1 [scrollbar-width:none] overflow-y-auto px-6 max-md:-mx-5 max-md:px-5 [&::-webkit-scrollbar]:hidden"
						>
							<section aria-labelledby={timeHeadingId} class="space-y-2">
								<h3 id={timeHeadingId} class="text-caption font-semibold text-text-muted uppercase">
									{m.overview_filter_time()}
								</h3>
								<!-- The bound in words, above the scale that sets it. It is
								     the slider's only label: tick numbers under the track
								     would be nine of them across 336px, and the one that
								     matters is the one the thumb is on. Muted while the
								     filter is off, like the track itself, so "Beliebig"
								     reads as the resting state rather than a choice made. -->
								<p
									class="text-body font-medium {timeMinutes === 0
										? 'text-text-muted'
										: 'text-text'}"
								>
									{timeLabel}
								</p>
								<Slider
									bind:value={timeIndex}
									max={TIME_STOPS.length - 1}
									ticks
									label={m.overview_filter_time_label()}
									valueText={timeLabel}
									muted={timeMinutes === 0}
									oncommit={(index) => onmaxminutes(timeStopMinutes(index))}
								/>
							</section>
							<section
								aria-labelledby={favoritesHeadingId}
								class="mt-4 space-y-2 border-t border-border pt-3"
							>
								<h3
									id={favoritesHeadingId}
									class="text-caption font-semibold text-text-muted uppercase"
								>
									{m.overview_filter_favorites_heading()}
								</h3>
								<!-- A switch, not a checkbox: this turns one thing on and it
								     takes effect at once, where a checkbox row in this app
								     marks an item in a list. The label leads and the switch
								     sits at the end of the line, which is where a setting's
								     state is looked for. -->
								<label
									class="flex cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1.5"
								>
									<span class="text-body-sm">{m.overview_filter_favorites()}</span>
									<Switch
										checked={favoritesOnly}
										label={m.overview_filter_favorites()}
										onchange={onfavorites}
									/>
								</label>
							</section>
							<!-- Hidden below two authors: where one person writes
							     everything there is nothing to pick between, and an
							     empty-looking control would only raise the question why.
							     Each chip carries a dot in the person's color, so the
							     filter and its results read as one thing. -->
							{#if authors.length > 1}
								<section
									aria-labelledby={authorHeadingId}
									class="mt-4 space-y-2 border-t border-border pt-3"
								>
									<h3
										id={authorHeadingId}
										class="text-caption font-semibold text-text-muted uppercase"
									>
										{m.overview_filter_author_heading()}
									</h3>
									<div class="flex flex-wrap gap-2">
										{#each authors as person (person.username)}
											<TagChip
												label={person.displayName}
												count={person.count}
												active={author === person.username}
												onclick={() => onauthor(author === person.username ? '' : person.username)}
											>
												{#snippet leading()}
													<PersonMark {person} size="xs" />
												{/snippet}
											</TagChip>
										{/each}
									</div>
								</section>
							{/if}
							<!-- Phones only: on desktop this same control lives in row 1 of
							     the page head instead (see the note on `let { ... }` above). -->
							<section
								aria-labelledby={sortHeadingId}
								class="mt-4 space-y-2 border-t border-border pt-3 md:hidden"
							>
								<h3 id={sortHeadingId} class="text-caption font-semibold text-text-muted uppercase">
									{m.overview_sort_label()}
								</h3>
								<Select
									value={sort}
									options={sortOptions}
									label={m.overview_sort_label()}
									onchange={handleSort}
									class="w-full justify-between bg-surface-elevated text-text"
								/>
							</section>
						</div>
						{#if bar}
							<div
								data-scrollbar
								aria-hidden="true"
								class="pointer-events-none absolute right-1.5 w-1 rounded-pill bg-text/8"
								style:top="{bar.top}px"
								style:height="{bar.height}px"
							>
								<div
									class="absolute inset-x-0 top-0 rounded-pill bg-handle"
									style:height="{bar.thumbHeight}px"
									style:transform="translateY({bar.thumbTop}px)"
								></div>
							</div>
						{/if}
						<!-- Always present: the overlay strip above a phone sheet can be
						     as thin as a strip (`--sheet-height`) and signals nothing
						     tappable, so relying on it alone as the only way out isn't
						     enough. Filters apply live - nothing here is a pending
						     change to confirm - so "Done" just closes the panel;
						     "Reset all filters" only joins it once something is
						     active. Stacked full-width on phones, inline on desktop,
						     to keep the longer reset label from wrapping mid-word. -->
						<div
							class="mt-4 flex shrink-0 justify-end gap-3 border-t border-border pt-3 max-md:flex-col"
						>
							{#if filterCount > 0}
								<Button
									variant="secondary"
									class="whitespace-nowrap max-md:w-full"
									onclick={onreset}
								>
									{m.overview_filter_reset()}
								</Button>
							{/if}
							<Button
								variant="primary"
								class="whitespace-nowrap max-md:w-full"
								onclick={() => (open = false)}
							>
								{m.overview_filter_done()}
							</Button>
						</div>
					</div>
				{/if}
			{/snippet}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
