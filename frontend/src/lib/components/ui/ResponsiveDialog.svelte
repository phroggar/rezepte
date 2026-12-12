<script lang="ts">
	import type { Snippet } from 'svelte';
	import { narrow } from '#lib/ui/narrow.js';
	import BaseDialog from './BaseDialog.svelte';
	import BottomSheet from './BottomSheet.svelte';
	import DialogActions from './DialogActions.svelte';

	// A dialog that is a bottom sheet below `md` (`narrow`) and a `BaseDialog`
	// from there. Given `body`, it lays the two out: on the phone the body
	// scrolls (`data-sheet-body`) above a bordered footer that stays put, on
	// the computer the footer is the `DialogActions` row under a hairline,
	// pinned to the foot of `BaseDialog`'s scroller, as the editor's
	// `ActionBar` is in its panel: a body taller than the window scrolls
	// under it instead of taking the buttons along.
	// Given `children` instead, the caller lays out both itself and reads
	// `narrow` to tell which it is in.
	// Given `actions`, the footer is a `DialogActions` row on both: buttons
	// that share the sheet's row, and on the computer `actions` sets the gap
	// above the hairline, so a form's buttons follow its fields.
	let {
		open = $bindable(false),
		onsubmit,
		onOpenAutoFocus,
		onCloseAutoFocus,
		bodyClass = 'pb-4',
		footerClass = 'flex flex-wrap gap-3 px-5 pt-5',
		fill = false,
		top = false,
		wide = false,
		actions,
		problems,
		body,
		footer,
		children
	}: {
		open?: boolean;
		/** Makes body and footer one form. */
		onsubmit?: (event: SubmitEvent) => void;
		/** Where focus goes once it has opened. */
		onOpenAutoFocus?: (event: Event) => void;
		onCloseAutoFocus?: (event: Event) => void;
		/** The sheet body's bottom padding. */
		bodyClass?: string;
		/** The sheet footer's layout and padding. */
		footerClass?: string;
		/** The phone's sheet at its full height whatever the content (`BottomSheet`'s `fill`). */
		fill?: boolean;
		/** The computer's dialog anchored near the top (`BaseDialog`'s `top`). */
		top?: boolean;
		/** The computer's dialog 720px wide, or 960px for `'stage'` (`BaseDialog`'s `wide`). */
		wide?: boolean | 'stage';
		/** The footer as `DialogActions` on both layouts; on the computer this is its top margin. */
		actions?: string;
		/** `DialogActions`' problem bar, with `actions`. */
		problems?: { count: number; onnext: () => void };
		body?: Snippet;
		footer?: Snippet;
		children?: Snippet;
	} = $props();
</script>

{#snippet sheet()}
	<div
		data-sheet-body
		class="min-h-0 flex-1 overflow-y-auto px-5 [@media(max-height:32rem)]:flex-none [@media(max-height:32rem)]:overflow-visible {bodyClass}"
	>
		{@render body?.()}
	</div>
	{#if footer && actions !== undefined}
		<DialogActions class="border-t border-border px-5 pt-5 pb-5" {problems}>
			{@render footer()}
		</DialogActions>
	{:else if footer}
		<div class="flex-wrap border-t border-border pb-5 {footerClass}">
			{@render footer()}
		</div>
	{/if}
{/snippet}

{#snippet dialog()}
	{@render body?.()}
	{#if footer}
		<!-- The offset and margin reach over the scroller's bottom padding and
		     its sides, so the hairline runs edge to edge; the buttons sit 20px
		     under it and 20px over the card's edge (8px here, 12px the box's). -->
		<DialogActions
			class="sticky -bottom-(--dialog-pad) -mx-7 -mb-(--dialog-pad) border-t border-border bg-surface px-7 pt-5 pb-2 [@media(max-height:32rem)]:static [@media(max-height:32rem)]:mb-0 {actions ??
				'mt-6'}"
			{problems}
		>
			{@render footer()}
		</DialogActions>
	{/if}
{/snippet}

{#snippet laidOut(parts: Snippet, formClass?: string)}
	{#if children}
		{@render children()}
	{:else if onsubmit}
		<form {onsubmit} class={formClass}>{@render parts()}</form>
	{:else}
		{@render parts()}
	{/if}
{/snippet}

{#if narrow.current}
	<BottomSheet bind:open {onOpenAutoFocus} {onCloseAutoFocus} {fill}>
		{@render laidOut(
			sheet,
			'flex min-h-0 flex-1 flex-col [@media(max-height:32rem)]:overflow-y-auto'
		)}
	</BottomSheet>
{:else}
	<BaseDialog bind:open {onOpenAutoFocus} {onCloseAutoFocus} {top} {wide}>
		{@render laidOut(dialog)}
	</BaseDialog>
{/if}
