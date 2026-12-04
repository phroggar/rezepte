<script lang="ts">
	import Cloud from '@lucide/svelte/icons/cloud';
	import Lock from '@lucide/svelte/icons/lock';
	import { m } from '#lib/paraglide/messages.js';

	// Where a model runs, one mark wherever a model is named: a lock and
	// "local" on the owner's own network, a cloud and "cloud" elsewhere. It
	// takes its color from where it stands. `icon` keeps the word for screen
	// readers only, where a name would be cut; `said` is a whole line for
	// them (and the pointer's tooltip) in place of the bare word.
	let {
		local,
		icon = false,
		said,
		class: className = ''
	}: { local: boolean; icon?: boolean; said?: string; class?: string } = $props();

	const Where = $derived(local ? Lock : Cloud);
	const word = $derived(local ? m.scan_model_local() : m.scan_model_cloud());
</script>

<span class="inline-flex shrink-0 items-center gap-1 {className}" title={said}>
	<Where class="size-3.5 shrink-0" aria-hidden="true" />
	{#if said}
		<span aria-hidden="true" class={icon ? 'hidden' : ''}>{word}</span>
		<span class="sr-only">{said}</span>
	{:else}
		<span class={icon ? 'sr-only' : ''}>{word}</span>
	{/if}
</span>
