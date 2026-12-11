<script lang="ts">
	import { coverMotifs, listedMotifs } from '#lib/recipe/motif.js';
	import { tintFor } from '#lib/recipe/placeholder.js';
	import CoverArt from './CoverArt.svelte';

	// The cover of a recipe without a photo at detail size: the text card's
	// tint, cloth and drawing - the one the overview drew, else the recipe's
	// own pick. `data-cover` lets the text card glide into it, cloth and drawing
	// apart (page-transition.ts).
	let {
		id,
		title,
		tags,
		class: className = '',
		art = ''
	}: {
		id: string;
		title: string;
		tags: string[];
		class?: string;
		/** The drawing's box. */
		art?: string;
	} = $props();

	// Read once per id: the map is not reactive. Should the overview re-step
	// its motifs after the cover opened (a re-filter), the glide back may land
	// on a different drawing for that one transition; the next opening agrees.
	const motif = $derived(
		listedMotifs.get(id) ?? coverMotifs([{ id, title, tags, coverImageId: null }]).get(id)!
	);
	const tint = $derived(tintFor(id));
</script>

<div data-cover class="relative flex items-center justify-center {tint} {className}">
	<div class="cloth absolute inset-0 {tint.replace('bg-tint-', 'cloth-')}" aria-hidden="true"></div>
	<CoverArt {motif} class="relative text-primary {art}" />
</div>
