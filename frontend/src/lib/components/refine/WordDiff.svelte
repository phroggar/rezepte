<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import type { DiffPart } from '#lib/refine/word-diff.js';

	let {
		parts,
		side,
		struck = false
	}: {
		/** One side of `wordDiff`. */
		parts: DiffPart[];
		/** "New" marks inserted words, "Before" the words that would go. */
		side: 'before' | 'after';
		/** "New" is chosen, so the words that go are struck. */
		struck?: boolean;
	} = $props();
</script>

<!-- Each tile reads as its own text; the diff only tints what differs, with
     a line under it so color is never the only cue. A one-character mark
     (a "6" in "6 servings") is 2ch wide, so it reads as a mark at all. -->
{#each parts as part, i (i)}
	{i > 0 ? ' ' : ''}{#if !part.changed}{part.text}{:else if side === 'after'}<ins
			class="{part.text.length < 2
				? 'inline-block min-w-[2ch] text-center'
				: ''} rounded-word bg-success-soft box-decoration-clone text-success-foreground underline decoration-2 underline-offset-3"
			><span class="sr-only">{m.refine_review_diff_new()}</span>{part.text}</ins
		>{:else}<del
			class="{part.text.length < 2
				? 'inline-block min-w-[2ch] text-center'
				: ''} rounded-word bg-destructive-soft box-decoration-clone text-destructive decoration-2 underline-offset-3 {struck
				? 'line-through'
				: 'underline decoration-dotted'}"
			><span class="sr-only">{m.refine_review_diff_gone()}</span>{part.text}</del
		>{/if}
{/each}
