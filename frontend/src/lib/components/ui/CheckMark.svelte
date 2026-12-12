<script lang="ts">
	import type { Snippet } from 'svelte';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import { m } from '#lib/paraglide/messages.js';

	// "Please check" in the editor's warning look: the triangle and the
	// words in primary, `tail` after a dot in the color around it, `action`
	// (a dismiss) at the end. The editor's rows, the AI hints, the refine
	// review and the list preview all ask this way.
	let {
		tail,
		as = 'span',
		center = false,
		class: extra = '',
		action,
		...rest
	}: {
		/** What to check, after "Please check ·". */
		tail?: string;
		as?: 'span' | 'p';
		/** Centers the triangle on a single line, beside a dismiss button. */
		center?: boolean;
		class?: string;
		action?: Snippet;
		[attribute: `data-${string}`]: unknown;
	} = $props();
</script>

<svelte:element
	this={as}
	class="flex gap-1.5 {center ? 'items-center' : 'items-start'} {extra}"
	{...rest}
>
	<TriangleAlert
		class="size-3.5 shrink-0 text-primary {center ? '' : 'mt-0.5'}"
		aria-hidden="true"
	/>
	<span class="min-w-0 flex-1 break-words"
		><span class="font-medium text-primary">{m.editor_ingredient_check()}</span
		>{#if tail}{` · ${tail}`}{/if}</span
	>
	{@render action?.()}
</svelte:element>
