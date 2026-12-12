<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import { Dialog } from 'bits-ui';
	import IconButton from '#lib/components/ui/IconButton.svelte';
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { narrow } from '#lib/ui/narrow.js';

	// A review screen's frame, the refine's and the list preview's: the back
	// chevron and title, the lead (for screen readers only on a phone, where
	// the bulk row's count says it), the body and the footer at the foot.
	let {
		backId,
		titleId,
		onback,
		backLabel = m.refine_review_back(),
		lead,
		children,
		footer
	}: {
		backId: string;
		/** Makes the title focusable, for the dialog to move to. */
		titleId?: string;
		/** Without it, no back chevron. */
		onback?: () => void;
		/** The chevron's name: where it leads. */
		backLabel?: string;
		/** Without it (a callout leads instead), no subtitle. */
		lead?: Snippet;
		children: Snippet;
		footer: Snippet;
	} = $props();

	/** The dialog's scroller has left its top: the strip over the body shows its fade. */
	let scrolled = $state(false);
	const watchScroll = (node: HTMLElement) => {
		const scroller = node.parentElement?.closest<HTMLElement>('.overflow-y-auto');
		if (!scroller) return;
		const measure = () => (scrolled = scroller.scrollTop > 0);
		scroller.addEventListener('scroll', measure, { passive: true });
		return () => scroller.removeEventListener('scroll', measure);
	};
</script>

{#snippet body()}
	<div class="flex items-center gap-1">
		{#if onback}
			<IconButton variant="bare" id={backId} label={backLabel} onclick={onback} class="-ml-2">
				<ChevronLeft class="size-5" aria-hidden="true" />
			</IconButton>
		{/if}
		<Dialog.Title
			id={titleId}
			tabindex={titleId ? -1 : undefined}
			class="font-display text-heading font-medium {titleId ? 'outline-none' : ''}"
		>
			{m.refine_review_title()}
		</Dialog.Title>
	</div>
	{#if lead}
		<Dialog.Description class="mt-1 text-body-sm text-pretty text-text-muted max-md:sr-only"
			>{@render lead()}</Dialog.Description
		>
	{/if}
	{@render children()}
{/snippet}

<!-- On a phone the body scrolls above the footer at the sheet's foot; in
     the dialog the footer sticks to its bottom edge. -->
{#if narrow.current}
	<div class="flex min-h-0 flex-1 flex-col">
		<div data-sheet-body class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{@render body()}</div>
		<div class="shrink-0 border-t border-border px-5 pt-5 pb-5">{@render footer()}</div>
	</div>
{:else}
	<!-- The dialog scrolls as a whole: a strip at its top edge keeps 24px
	     clear above the body, and a fade under it once the body scrolls. Its
	     top 8px lie over the sections' sticky titles, so a leaving title passes
	     under them; the rest lies under a title pinned at 8px. -->
	<div
		aria-hidden="true"
		class="pointer-events-none sticky -top-4 z-20 -mx-7 -mt-4 h-2 bg-surface"
	></div>
	<div
		aria-hidden="true"
		{@attach watchScroll}
		class="pointer-events-none sticky -top-2 z-10 -mx-7 h-4 bg-surface"
	>
		<div
			class="absolute inset-x-0 top-full h-4 bg-linear-to-b from-surface transition-opacity {scrolled
				? 'opacity-100'
				: 'opacity-0'}"
		></div>
	</div>
	{@render body()}
	<!-- As wide as the dialog, so no focus ring scrolled under it peeks out
	     at its sides, under a hairline edge to edge, as `ResponsiveDialog`'s. -->
	<div class="sticky -bottom-4 z-10 -mx-7 -mb-4 border-t border-border bg-surface px-7 pt-5 pb-2">
		{@render footer()}
	</div>
{/if}
