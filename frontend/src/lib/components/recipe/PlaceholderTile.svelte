<script lang="ts">
	import { initialFor, tintFor } from '#lib/recipe/placeholder.js';

	let {
		id,
		title,
		size = 'card',
		class: className = ''
	}: {
		id: string;
		title: string;
		/** Initial glyph size: 72px by default (the pass-on ticket sets its
		 * own); `detail` for the share card's 290px cover. */
		size?: 'card' | 'detail';
		/** Sizing/shape for the tile itself (e.g. `aspect-square rounded-lg`)
		 * - this component only fills its container. */
		class?: string;
	} = $props();

	const SIZE_CLASSES = {
		card: 'text-placeholder',
		detail: 'text-placeholder-lg'
	} as const;

	const tint = $derived(tintFor(id));
	const initial = $derived(initialFor(title));
</script>

<div aria-hidden="true" class="flex size-full items-center justify-center {tint} {className}">
	<span class="font-display font-medium text-primary italic {SIZE_CLASSES[size]}">
		{initial}
	</span>
</div>
