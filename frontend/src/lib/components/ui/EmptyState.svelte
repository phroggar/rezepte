<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		title,
		text,
		children
	}: {
		title: string;
		text: string;
		children: Snippet;
	} = $props();
</script>

<!-- `data-empty`: the overview's glide names it, so it crosses over with
     the cards it replaces (see `glide` there). -->
<div data-empty class="flex flex-col items-center gap-4 px-6 py-16 text-center">
	<div
		aria-hidden="true"
		class="flex size-[120px] items-center justify-center rounded-full bg-accent italic-centered initial-centered font-display text-placeholder-empty font-medium text-primary italic"
	>
		R
	</div>
	<h2 class="font-display text-empty-title font-medium">{title}</h2>
	<p class="max-w-sm text-body text-text-muted">{text}</p>
	<!-- On a phone the ways out fill the text's measure: side by side when
	     they fit, else one per line, never one stranded beside nothing. -->
	<div
		class="mt-2 flex w-full max-w-sm flex-wrap items-center justify-center gap-3 *:grow md:w-auto md:max-w-none md:*:grow-0"
	>
		{@render children()}
	</div>
</div>
