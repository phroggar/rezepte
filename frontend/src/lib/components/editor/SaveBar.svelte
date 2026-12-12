<script lang="ts">
	import { backOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { scale } from 'svelte/transition';
	import type { Snippet } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SaveButton from '#lib/components/ui/SaveButton.svelte';
	import type { SaveState } from '#lib/ui/save.svelte.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		dirty = false,
		status = 'idle',
		oncancel,
		onsave,
		refine
	}: {
		/** Shows the "unsaved changes" marker; off while an apply's lines say it. */
		dirty?: boolean;
		/** The save's state: Cancel is off while it runs and once it landed. */
		status?: SaveState;
		oncancel: () => void;
		onsave: () => void;
		/** An unsaved apply or a kept review (`AppliedChanges`), under the buttons. */
		refine?: Snippet;
	} = $props();

	const DOT_DURATION = $derived(prefersReducedMotion.current ? 0 : 160);
</script>

<!--
	Desktop only; a phone has `EditorBar` instead. The foot of the section
	rail, under the nav entries, inside the rail's sticky block - so it
	scrolls with the rail and never lies over the form. Any bar that floats above a scrolling form hides a band of
	exactly what is being read; the rail is 200px wide and empty for the
	form's whole height, which is the only place on this page that can hold a
	control without taking anything away.

	Both buttons stack: 200px cannot hold them side by side, and a pill that
	breaks into two lines is worse than a column. "Speichern" goes on top,
	where the eye leaves the nav.

	The status line sits under the buttons, not above them, so its appearing
	never pushes them down under the pointer. A rule sets the buttons apart
	from the nav; only the applied refine's card (`AppliedChanges`) below
	them stands on a surface of its own.
-->
<div
	class="hidden w-full flex-col gap-2 border-t border-border pt-4 md:flex"
	data-testid="save-actions"
>
	<SaveButton {status} onclick={onsave} class="w-full" />
	<Button variant="cancel" disabled={status !== 'idle'} onclick={oncancel} class="w-full">
		{m.common_cancel()}
	</Button>
	{#if dirty}
		<span class="mt-1 flex items-center justify-center gap-2 text-caption text-text-muted">
			<span
				in:scale={{ duration: DOT_DURATION, easing: backOut }}
				aria-hidden="true"
				class="size-2 shrink-0 rounded-pill bg-current"
			></span>
			<span>{m.editor_unsaved_changes()}</span>
		</span>
	{/if}
	{#if refine}
		<div class="mt-1">{@render refine()}</div>
	{/if}
</div>
