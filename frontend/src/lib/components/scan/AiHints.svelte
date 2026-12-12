<script lang="ts">
	import X from '@lucide/svelte/icons/x';
	import type { AiHint } from '#lib/api/refine.js';
	import CheckMark from '#lib/components/ui/CheckMark.svelte';
	import IconButton from '#lib/components/ui/IconButton.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { hintText } from '#lib/scan/hints.js';

	// What the AI noticed about its own answer, in the words of an ingredient
	// row's "Please check". Nothing renders without a hint.
	let {
		hints = [],
		ondismiss,
		class: extra = ''
	}: {
		hints?: AiHint[];
		/** "Looks right": the lines go. */
		ondismiss?: () => void;
		class?: string;
	} = $props();
</script>

{#if hints.length}
	<div role="status" data-ai-hints class="grid gap-1 text-caption text-primary {extra}">
		{#each hints as hint (hint)}
			<CheckMark as="p" class="text-pretty" tail={hintText(hint)}>
				{#snippet action()}
					{#if ondismiss}
						<IconButton
							label={m.editor_ingredient_check_dismiss()}
							variant="bare"
							onclick={ondismiss}
							class="-my-2 me-1 text-text-muted"
						>
							<X class="size-3.5" aria-hidden="true" />
						</IconButton>
					{/if}
				{/snippet}
			</CheckMark>
		{/each}
	</div>
{/if}
