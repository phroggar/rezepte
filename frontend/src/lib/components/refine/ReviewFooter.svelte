<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { counts, type Proposal } from '#lib/refine/bulk.js';
	import Button from '#lib/components/ui/Button.svelte';
	import DialogActions from '#lib/components/ui/DialogActions.svelte';

	let {
		proposals,
		submitLabel,
		busy = false,
		onsubmit,
		ondiscard
	}: {
		proposals: Proposal[];
		/** The primary button for this many taken: "Apply 16", "Add 8 items". */
		submitLabel: (n: number) => string;
		/** The primary button's request is out. */
		busy?: boolean;
		onsubmit: () => void;
		/** "Discard", which asks its confirm first. */
		ondiscard: () => void;
	} = $props();

	const taken = $derived(counts(proposals).taken);
</script>

<!-- The review's foot, the same row as every sheet's: "Discard", which
     starts a delete and so is `destructive-quiet`, at its own width, the primary naming the count taking the rest. The
     tally lives in the bulk row. -->
<DialogActions>
	<Button variant="destructive-quiet" onclick={ondiscard} class="max-md:grow-0">
		{m.refine_review_discard()}
	</Button>
	<Button onclick={onsubmit} {busy} disabled={taken === 0}>
		{taken === 0 ? m.refine_review_nothing() : submitLabel(taken)}
	</Button>
</DialogActions>
