<script lang="ts">
	import type { Snippet } from 'svelte';
	import ProblemBar from './ProblemBar.svelte';

	let {
		class: className = '',
		problems,
		children
	}: {
		/** Placement only: the gap above, a hairline. */
		class?: string;
		/**
		 * What a save attempt left to fix in a dialog of several fields, passed
		 * from the start with `count` 0 until a save attempt: the bar stands
		 * above the buttons while `count > 0`.
		 */
		problems?: { count: number; onnext: () => void; secondary?: boolean };
		children: Snippet;
	} = $props();
</script>

<!--
	The buttons at a dialog's foot, Cancel before the confirm. They wrap
	rather than squeeze: at 200% text on a 320px phone "Cancel" and "Send
	link" no longer fit side by side, and on one row they ran off the
	dialog's left edge. Below md each grows to fill its line (44px tall,
	`Button`'s own phone height); from md they sit content-sized at the end.
-->
<div class={className}>
	{#if problems}
		<ProblemBar
			class="mb-3"
			count={problems.count}
			onnext={problems.onnext}
			secondary={problems.secondary}
		/>
	{/if}
	<div class="flex flex-wrap justify-end gap-3 *:shrink-0 *:grow *:whitespace-nowrap md:*:grow-0">
		{@render children()}
	</div>
</div>
