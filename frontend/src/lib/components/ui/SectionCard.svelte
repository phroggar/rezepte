<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		title,
		heading = 'h2',
		sticky = false,
		class: className = '',
		children,
		...rest
	}: HTMLAttributes<HTMLElement> & {
		/** Without it, the caller draws a head of its own (a title with controls beside it). */
		title?: string;
		heading?: 'h2' | 'h3';
		/** The title stays at the top of the scroller until the card ends. */
		sticky?: boolean;
		children: Snippet;
	} = $props();

	/**
	 * `data-stuck` while the title shows away from its place at the card's
	 * top: pinned, or leaving with the card's end.
	 */
	const pin = (node: HTMLElement) => {
		const card = node.parentElement!;
		const scroller = card.closest<HTMLElement>('.overflow-y-auto');
		if (!scroller) return;
		const mark = () => {
			const title = node.getBoundingClientRect();
			node.toggleAttribute(
				'data-stuck',
				title.bottom > scroller.getBoundingClientRect().top &&
					title.top - card.getBoundingClientRect().top >
						parseFloat(getComputedStyle(card).paddingTop) + 0.5
			);
		};
		mark();
		scroller.addEventListener('scroll', mark, { passive: true });
		return () => scroller.removeEventListener('scroll', mark);
	};
</script>

<!--
	A section of a form or a review: a rounded card one step lighter than its
	ground, `--card` (surface by default). A sticky title is the card's own
	sticky bound, so it leaves with the card's last block. It carries the
	card's 12px top padding itself (the card keeps the rest), so pinned it
	stands 12px above and below its text, the same box pinned or not. Pinned
	it keeps the card's rounded top: its own ground, `--ground`, fills the
	corners outside the curve so no row passing under shows there, and a
	hairline (with `shadow-card`, clipped to the card's width) marks its edge.
	On the dialog it pins 8px above the scroller's padding edge, under the
	strip that clears the dialog's top (`ReviewFrame`); on the phone 1px
	above its edge, so a sheet at a fractional offset shows no sliver.
-->
<section
	class="rounded-2xl bg-[var(--card,var(--color-surface))] {sticky
		? 'px-3 pb-3 md:px-7 md:pt-4 md:pb-7'
		: 'p-3 md:p-7'} {className}"
	{...rest}
>
	{#if title && sticky}
		<svelte:element
			this={heading}
			{@attach pin}
			data-section-title
			class="sticky -top-px z-10 -mx-3 data-stuck:bg-(--ground) data-stuck:shadow-card data-stuck:[clip-path:inset(0_0_-40px_0)] md:-top-2 md:-mx-7 md:mb-1"
		>
			<span
				class="block rounded-t-2xl border-b border-transparent bg-[var(--card,var(--color-surface))] px-3 py-3 font-display text-heading font-medium in-data-stuck:border-border md:px-7"
				>{title}</span
			>
		</svelte:element>
	{:else if title}
		<svelte:element this={heading} class="mb-3 font-display text-heading font-medium md:mb-4">
			{title}
		</svelte:element>
	{/if}
	{@render children()}
</section>
