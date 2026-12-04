<script lang="ts">
	import AiPlace from '#lib/components/scan/AiPlace.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';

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
</script>

<span
	class="inline-flex h-6 max-w-full min-w-0 shrink-0 items-center gap-1 rounded-pill border border-border bg-surface ps-1.5 pe-2 align-middle text-caption leading-none font-semibold whitespace-nowrap text-text"
>
	<AiSparkle class="size-3.5" />
	<span class="min-w-0 truncate">{name}</span>
	<AiPlace {local} {icon} class="ms-1 text-text-muted" />
</span>
