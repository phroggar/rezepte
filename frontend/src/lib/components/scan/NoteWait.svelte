<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { AiModelName } from '#lib/api/settings.js';
	import RecipeSkeleton from '#lib/components/import/RecipeSkeleton.svelte';
	import AiClock from '#lib/components/scan/AiClock.svelte';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import GlowBox from '#lib/components/scan/GlowBox.svelte';
	import { m } from '#lib/paraglide/messages.js';

	// The wait for a text the AI reads, in both list flows: the text quoted
	// in the AI's glow over the job's status and clock, then what to expect over a placeholder of what comes. Both boxes
	// are as tall as their content, so the wait never looks half loaded; on a
	// short screen the second shrinks and clips the placeholder.
	let {
		text,
		status,
		seconds,
		model,
		class: className = '',
		children
	}: {
		text: string;
		status: string;
		/** The model's time so far. */
		seconds: number;
		model: AiModelName | null;
		class?: string;
		/** What to expect, in a `space-y-2` muted block. */
		children: Snippet;
	} = $props();
</script>

<div class="flex min-h-0 flex-col gap-3 md:gap-4 {className}">
	<GlowBox glow class="min-w-0 shrink-0">
		<div class="px-5 pt-4 pb-3.5">
			{#if model}
				<div class="flex min-w-0"><AiModelChip name={model.name} local={model.local} /></div>
			{/if}
			<p
				data-sheet
				class="mt-3 line-clamp-6 font-display text-body-lg wrap-break-word whitespace-pre-line text-text"
			>
				{m.list_preview_wait_quote({ text })}
			</p>
			<div class="mt-4 flex items-baseline gap-3 border-t border-dashed border-border pt-3">
				<p class="min-w-0 flex-1 text-body font-semibold text-pretty" role="status">{status}</p>
				<AiClock {seconds} />
			</div>
		</div>
	</GlowBox>
	<GlowBox glow={false} class="min-h-0 min-w-0">
		<div class="min-h-0 flex-1 overflow-hidden px-4 py-3 md:px-5 md:py-4">
			{@render children()}
			<div class="mt-4 md:mt-5" aria-hidden="true"><RecipeSkeleton part="ingredients" /></div>
		</div>
	</GlowBox>
</div>
