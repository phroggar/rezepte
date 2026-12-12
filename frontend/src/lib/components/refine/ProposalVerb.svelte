<script lang="ts" module>
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Minus from '@lucide/svelte/icons/minus';
	import Plus from '@lucide/svelte/icons/plus';

	/** The review's verbs, its glyph and color per kind; the editor's applied places share them. */
	export const verbGlyph = { add: Plus, change: ArrowRight, delete: Minus };
	export const verbTint = {
		add: 'text-success-foreground',
		change: 'text-accent-foreground',
		delete: 'text-destructive'
	};
</script>

<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let {
		kind,
		text,
		id,
		edited = false
	}: {
		kind: 'add' | 'change' | 'delete';
		/** The verb and what it is about: "Change: Mustard", "5 new ingredients after Onion". */
		text: string;
		/** The block's group or radiogroup is labeled by it. */
		id: string;
		/** The member adjusted the proposal. */
		edited?: boolean;
	} = $props();

	const Icon = $derived(verbGlyph[kind]);
</script>

<!-- Every block of the review starts with its verb, so the kind is said in
     words and an icon, never by color alone. -->
<p
	{id}
	data-accent
	class="mb-1 flex items-start gap-1.5 text-caption leading-5 font-semibold {verbTint[kind]}"
>
	<!-- On the first line of a wrapped label: 14px in its 20px line. -->
	<Icon class="mt-[3px] size-3.5 shrink-0" strokeWidth={3} aria-hidden="true" />
	<span class="min-w-0 break-words">
		{text}
		{#if edited}<span class="font-normal text-text-muted">{m.refine_edit_adjusted()}</span>{/if}
	</span>
</p>
