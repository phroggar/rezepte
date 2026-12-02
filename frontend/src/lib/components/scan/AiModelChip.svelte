<script lang="ts">
	import Cloud from '@lucide/svelte/icons/cloud';
	import Lock from '@lucide/svelte/icons/lock';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import { m } from '#lib/paraglide/messages.js';

	// The model a scan goes to: its name and whether it runs on the owner's
	// own network. The sparkle's stroke runs through the AI palette.
	let {
		name,
		local,
		icon = false
	}: {
		name: string;
		local: boolean;
		/** Says where the model runs as an icon, in place of the word. */
		icon?: boolean;
	} = $props();
	const Where = $derived(local ? Lock : Cloud);
</script>

<span
	class="inline-flex h-6 max-w-full min-w-0 shrink-0 items-center gap-1 rounded-pill border border-border bg-surface ps-1.5 pe-2 align-middle text-caption leading-none font-semibold whitespace-nowrap text-text"
>
	<AiSparkle class="size-3.5" />
	<span class="min-w-0 truncate">{name}</span>
	{#if icon}
		<span class="sr-only">{local ? m.scan_model_local() : m.scan_model_cloud()}</span>
		<Where class="ms-1 size-3.5 shrink-0 text-text-muted" aria-hidden="true" />
	{:else}
		<span class="shrink-0 text-text-muted"
			><span aria-hidden="true" class="ms-px me-1">·</span>{local
				? m.scan_model_local()
				: m.scan_model_cloud()}</span
		>
	{/if}
</span>
