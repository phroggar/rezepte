<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import X from '@lucide/svelte/icons/x';
	import { backOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade, scale } from 'svelte/transition';
	import SavedCheck from '#lib/components/icons/SavedCheck.svelte';
	import type { ContentsEntry } from '#lib/components/nav/contents.js';
	import PendingMark from '#lib/components/refine/PendingMark.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import IconButton from '#lib/components/ui/IconButton.svelte';
	import type { SaveState } from '#lib/ui/save.svelte.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		entries,
		current,
		progress,
		dirty,
		refined = 0,
		kept = false,
		refineLabel,
		status,
		errorIds,
		expanded,
		onopen,
		oncancel,
		onsave,
		onrefine
	}: {
		entries: ContentsEntry[];
		/** Id of the entry the bar names. */
		current: string;
		/** How far the reader is through the current entry, 0 to 1. */
		progress: number;
		/** Shows the "unsaved changes" marks. */
		dirty: boolean;
		/** The changes an apply put in, unsaved: the marker under the segments says so in place of "edited". */
		refined?: number;
		/** A review is kept, as after an Undo: the refine's sparkle wears the pending mark. */
		kept?: boolean;
		/** The refine's name, which says what waits. */
		refineLabel: string;
		/**
		 * The save's state, as `SaveButton` shows it on a computer: the check
		 * spins while it runs, and once it landed turns success-green and
		 * draws itself.
		 */
		status: SaveState;
		/** Ids of the entries holding an error: their segments turn destructive. */
		errorIds: Set<string>;
		/** Whether the contents sheet the middle opens is open. */
		expanded: boolean;
		onopen: () => void;
		oncancel: () => void;
		onsave: () => void;
		/** The refine ("Refine"), its sparkle beside the save check. */
		onrefine: () => void;
	} = $props();

	const index = $derived(
		Math.max(
			0,
			entries.findIndex((entry) => entry.id === current)
		)
	);
	const label = $derived(entries[index]?.label ?? '');
	const saving = $derived(status === 'saving');
	const saved = $derived(status === 'saved');
	const duration = $derived(prefersReducedMotion.current ? 0 : 160);
	const markerId = $props.id();

	/** Fill of segment `i`: whole before the current one, partial on it, none after. */
	function fill(i: number): number {
		if (i < index) {
			return 1;
		}
		if (i > index) {
			return 0;
		}
		return Math.min(1, Math.max(0, progress));
	}
</script>

<!--
	The editor's phone header, one 60px row pinned to the top: Cancel, the
	section being read, the refine's sparkle, Save. It is pinned to the top, not the bottom: the
	software keyboard owns the bottom while the cook types a step. The middle
	is the running head of a cookbook - the section's name over one segment
	per section that fills with reading progress - and opens the contents
	sheet; a section holding an error turns its segment destructive. The
	recipe's title is not here: it is being typed in the form below.

	Unsaved changes show twice: a dot on the check, and "● edited" after the
	name. What does not fit drops out without measuring, wrapped onto a
	clipped second line: first the word "edited", then the position, and
	the name truncates once it fills the line alone. The dot after the name
	stays, so the bar says "unsaved" at any width and with any section name.
	The edited mark is accent-foreground in light, where primary misses
	4.5:1 on the background at this size, and primary in dark.

	An apply's "6 changes applied", behind the AI's sparkle as on the rail,
	takes the place of "edited", on a line of its own under the segments
	that is there from the start, so the name never moves when it comes;
	while it speaks the save's dot alone says unsaved. The marker is part of
	the middle's one button: the contents sheet it opens heads its entries
	with what the apply did, a jump to each changed section and Undo. A kept
	review marks the refine's sparkle instead, which opens it again.

	While the bar shows, the page's `scroll-padding-top` is its height, so
	the browser scrolls a focused field out from under it rather than
	calling it in view (see the style below); the sections' `scroll-mt-4`
	is only the breath on top of that.

	Every clipping box here is `overflow-clip`, never `overflow-hidden` or
	`auto`: clip is not a scroll container, so no browser can give it a
	scrollbar for a pixel of descender or the wrapped second line.

	Opaque, not frosted: a form scrolling under a blur read as noise behind
	the section name.
-->
<div
	data-covers-top
	data-editor-bar
	class="fixed inset-x-0 top-0 z-40 flex h-15 items-center gap-1.5 border-b border-border bg-background px-2.5 md:hidden"
>
	<IconButton disabled={saving || saved} onclick={oncancel} label={m.common_cancel()}>
		<X class="size-4.5" strokeWidth={2.4} aria-hidden="true" />
	</IconButton>

	<!-- One target, the bar's whole height between Cancel and the sparkle:
	     name, segments and the marker's line, which is kept from the start so
	     the name never moves when an apply puts the marker in. The marker is
	     no control of its own: 60px cannot stack two 44px targets, and one
	     reaching past the bar took taps meant for the form. -->
	<button
		type="button"
		onclick={onopen}
		aria-haspopup="dialog"
		aria-expanded={expanded}
		aria-label={m.nav_contents_open({ current: label })}
		aria-describedby={refined ? markerId : undefined}
		data-applied-status={refined ? '' : undefined}
		class="flex min-w-0 flex-1 flex-col justify-center gap-1.5 self-stretch rounded-md px-0.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
	>
		<span class="flex h-6 items-baseline gap-x-1.5 overflow-clip">
			<span class="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
				<!-- One grid cell for the outgoing and the incoming name, so the two
				     cross-fade in place instead of stacking. -->
				<span class="grid min-w-0">
					{#key label}
						<span
							class="col-start-1 row-start-1 min-w-0 overflow-clip font-display text-card leading-6 font-medium text-ellipsis whitespace-nowrap"
							transition:fade={{ duration }}
						>
							{label}
						</span>
					{/key}
				</span>
				<!-- Below 360px the position goes and the segments carry it, so
				     the name never truncates beside the refine button. -->
				<span
					class="shrink-0 text-micro font-semibold text-text-muted tabular-nums max-[22.5rem]:hidden"
				>
					{m.editor_section_position({ index: index + 1, count: entries.length })}
				</span>
			</span>
			{#if dirty && !refined}
				<!-- Sized as the dot, and grown into whatever room the name and
				     the position leave, up to the word: the word wraps away
				     first, the dot never does. -->
				<span
					class="inline-flex max-w-max min-w-0 shrink-0 grow basis-1.75 flex-wrap items-center gap-x-1 text-micro font-semibold text-accent-foreground dark:text-primary"
				>
					<span aria-hidden="true" class="size-1.75 rounded-pill bg-current"></span>
					{m.editor_edited()}
				</span>
			{/if}
		</span>
		<span aria-hidden="true" class="flex gap-1">
			{#each entries as entry, i (entry.id)}
				{@const error = errorIds.has(entry.id)}
				<span
					class="h-0.75 flex-1 overflow-clip rounded-pill {error ? 'bg-destructive' : 'bg-border'}"
				>
					<span
						class="block h-full {error ? 'bg-destructive' : 'bg-primary'}"
						style:width="{fill(i) * 100}%"
					></span>
				</span>
			{/each}
		</span>
		<span
			id={markerId}
			class="flex h-3 min-w-0 items-center gap-1 text-micro leading-3 font-semibold text-accent-foreground dark:text-primary"
		>
			{#if refined}
				<AiSparkle class="size-3 shrink-0" />
				<span class="min-w-0 overflow-clip text-ellipsis whitespace-nowrap">
					{m.refine_applied_marker({ count: refined })}
				</span>
				<ChevronDown class="size-3 shrink-0" strokeWidth={2.6} aria-hidden="true" />
			{/if}
		</span>
	</button>

	<IconButton
		disabled={saving || saved}
		onclick={onrefine}
		label={refineLabel}
		title={refineLabel}
		class="relative"
	>
		<AiSparkle class="size-5" />
		{#if kept}<PendingMark />{/if}
	</IconButton>

	<button
		type="button"
		onclick={onsave}
		aria-label={saved ? m.common_saved() : saving ? m.common_saving() : m.common_save()}
		class="relative grid size-11 shrink-0 place-items-center rounded-full text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[.98] {saved
			? 'bg-success-foreground focus-visible:outline-success-foreground motion-safe:animate-saved-ring'
			: 'bg-primary transition focus-visible:outline-primary'}"
	>
		<!-- Saved switches the fill at once, with no `transition`: amber
		     tweened into green passes through olive, which reads as dirt.
		     The drawing check and the ring are the motion. -->
		{#if saved}
			<SavedCheck class="size-5" />
		{:else if saving}
			<LoaderCircle class="size-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
		{:else}
			<Check class="size-5" strokeWidth={2.8} aria-hidden="true" />
		{/if}
		{#if dirty}
			<span
				in:scale={{ duration, easing: backOut }}
				aria-hidden="true"
				class="absolute top-0 right-0 size-3 rounded-pill bg-primary ring-2 ring-background"
			></span>
		{/if}
	</button>
	{#if dirty}
		<span class="sr-only overflow-clip!">{m.editor_unsaved_changes()}</span>
	{/if}
</div>

<style>
	/* `:has`, not a plain `:global(html)`: a component's styles stay in the
	   document after it unmounts, and the rest of the app has no bar to clear.
	   48rem is `md`, where the bar hides. */
	@media (width < 48rem) {
		:global(html:has([data-editor-bar])) {
			scroll-padding-top: calc(var(--spacing) * 15);
		}
	}
</style>
