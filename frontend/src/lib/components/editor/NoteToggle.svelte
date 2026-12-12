<script lang="ts">
	import MessageSquareText from '@lucide/svelte/icons/message-square-text';
	import { m } from '#lib/paraglide/messages.js';

	let {
		filled,
		expanded,
		controls,
		onclick,
		class: className = ''
	}: {
		/** The note has text. */
		filled: boolean;
		/** The note field is shown. */
		expanded: boolean;
		/** The note field's id. */
		controls: string;
		/** Opens the note field and focuses it. */
		onclick: () => void;
		/** Placement: grid cells, when it hides. */
		class?: string;
	} = $props();
</script>

<!-- The note toggle of a two-line ingredient row: dashed without a note, a
     hairline and a dot with one. -->
<button
	type="button"
	{onclick}
	aria-label={filled ? m.editor_ingredient_note() : m.editor_note_add()}
	aria-expanded={expanded}
	aria-controls={controls}
	class="relative flex size-11 items-center justify-center rounded-md border transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary {filled
		? 'border-border text-accent-foreground'
		: 'border-dashed border-handle text-text-muted hover:text-text'} {className}"
>
	<MessageSquareText class="size-4.5" aria-hidden="true" />
	{#if filled}
		<span aria-hidden="true" class="absolute top-1.5 right-1.5 size-1.5 rounded-pill bg-primary"
		></span>
	{/if}
</button>
