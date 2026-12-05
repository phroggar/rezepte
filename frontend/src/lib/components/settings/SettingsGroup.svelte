<script lang="ts">
	import type { Snippet } from 'svelte';

	let { label, children }: { label: string; children: Snippet } = $props();

	const uid = $props.id();
</script>

<!--
	A labeled run of `SettingsRow`s, headed in the app's group-heading voice
	(an ingredient group, a shopping department): serif italic in the
	primary, with no leader and no hairline, since the spacing alone parts
	the groups. It sits on a card's surface, never on the page. The rows
	are split by the dashed hairline the people list uses, none after the
	last.
-->
<div role="group" aria-labelledby={uid}>
	<h3 id={uid} class="font-display text-body-lg font-medium text-primary italic">
		{label}
	</h3>
	<div class="divide-y divide-dashed divide-border">
		{@render children()}
	</div>
</div>
