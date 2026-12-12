<script lang="ts" module>
	/** The circle itself, for a menu trigger that cannot be an `IconButton`; the caller adds `bg-*` and `text-*`. */
	export const iconCircle =
		'inline-flex size-10 shrink-0 max-md:size-11 items-center justify-center rounded-full border border-border hover-tint transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[.98]';

	/**
	 * A dialog's back chevron beside its title: no circle, which would outweigh
	 * the title; 36px drawn, 44px hit through `::before`. On a phone the sheet's
	 * scroller starts at its top edge and clips an overhang there, so the hit
	 * area grows downward instead.
	 */
	const bare =
		'relative grid size-9 shrink-0 place-items-center rounded-full before:absolute before:-inset-1 max-md:before:top-0 max-md:before:-bottom-2 hover:bg-background focus-visible:outline-2 focus-visible:outline-primary';
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Button as BitsButton } from 'bits-ui';

	let {
		label,
		variant = 'circle',
		id,
		title,
		href,
		type = 'button',
		disabled = false,
		onclick,
		preloadData,
		class: className = '',
		children
	}: {
		label: string;
		/** `bare` drops the circle, for a dialog's back chevron beside its title. */
		variant?: 'circle' | 'bare';
		id?: string;
		/** A hint on hover, beyond the name (a shortcut). */
		title?: string;
		/** Makes it a link. */
		href?: string;
		type?: 'button' | 'submit' | 'reset';
		disabled?: boolean;
		onclick?: (event: MouseEvent) => void;
		/** A link's `data-sveltekit-preload-data`, where the page's hover preload would go stale. */
		preloadData?: 'tap';
		class?: string;
		children: Snippet;
	} = $props();

	// The default surface steps aside when the caller passes its own bg-* class
	// (no tailwind-merge in this project, and CSS source order would otherwise win).
	const background = $derived(variant === 'bare' || /\bbg-/.test(className) ? '' : 'bg-surface');
	// Likewise the default ink steps aside for a caller's own text-* color.
	const ink = $derived(/\btext-/.test(className) ? '' : 'text-text');
</script>

<BitsButton.Root
	{...href ? { href } : { type }}
	{id}
	{disabled}
	{onclick}
	data-sveltekit-preload-data={preloadData}
	aria-label={label}
	{title}
	class="{variant === 'bare'
		? bare
		: iconCircle} {background} {ink} disabled:pointer-events-none disabled:opacity-50 {className}"
>
	{@render children()}
</BitsButton.Root>
