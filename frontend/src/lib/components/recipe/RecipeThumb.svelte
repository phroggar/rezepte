<script lang="ts" module>
	import type { ImageFocus as Focus } from '#lib/images/focus.js';

	type Photo = { id: string; focus?: Focus | null; width?: number | null; height?: number | null };

	/** A plan entry's photo (`photo`, `photoFocus`, …) as a thumb's `image`. */
	export const photoOf = (e: {
		photo: string | null;
		photoFocus: Focus | null;
		photoWidth: number | null;
		photoHeight: number | null;
	}): Photo | null =>
		e.photo
			? { id: e.photo, focus: e.photoFocus, width: e.photoWidth, height: e.photoHeight }
			: null;

	/** A recipe's or a list entry's cover (`coverImageId`, `coverFocus`, …) as a thumb's `image`. */
	export const coverOf = (r: {
		coverImageId: string | null;
		coverFocus: Focus | null;
		coverWidth: number | null;
		coverHeight: number | null;
	}): Photo | null =>
		r.coverImageId
			? { id: r.coverImageId, focus: r.coverFocus, width: r.coverWidth, height: r.coverHeight }
			: null;
</script>

<script lang="ts">
	import NotebookPen from '@lucide/svelte/icons/notebook-pen';
	import type { HTMLImgAttributes } from 'svelte/elements';
	import { imageUrl } from '#lib/api/recipes.js';
	import { objectFocus } from '#lib/images/focus.js';
	import { initialFor, tintFor } from '#lib/recipe/placeholder.js';

	let {
		recipeId,
		title,
		tint,
		image = null,
		variant = 'thumb',
		letter = '',
		photo: photoClass = '',
		note,
		icon = 'size-3.5',
		class: className = '',
		loading,
		decoding,
		draggable,
		...rest
	}: {
		recipeId: string | null;
		title: string;
		/** What picks the initial's tint; the recipe's id by default. */
		tint?: string;
		/** The photo, cropped around its focus point; without one the initial. */
		image?: Photo | null;
		variant?: 'thumb' | 'detail';
		/** Classes of the photo only. */
		photo?: string;
		/** Classes of the initial only: its size and weight. */
		letter?: string;
		/** Set, the tile is a note's: a pencil on these classes, never a letter. */
		note?: string;
		/** The pencil's size. */
		icon?: string;
		/** Classes of every look: size, corners, ring, shadow. */
		class?: string;
		loading?: HTMLImgAttributes['loading'];
		decoding?: HTMLImgAttributes['decoding'];
		draggable?: HTMLImgAttributes['draggable'];
	} & { [data: `data-${string}`]: unknown } = $props();
</script>

<!-- A recipe's photo, or its tinted initial like a card without photos (and once the recipe is gone). -->
{#if note !== undefined}
	<span
		{...rest}
		aria-hidden="true"
		class="flex items-center justify-center text-text-muted {note} {className}"
		><NotebookPen class={icon} /></span
	>
{:else if recipeId && image}
	<img
		{...rest}
		{loading}
		{decoding}
		{draggable}
		src={imageUrl(recipeId, image.id, variant)}
		alt=""
		{@attach objectFocus(() => image ?? {})}
		class="object-cover {photoClass} {className}"
	/>
{:else}
	<span
		{...rest}
		aria-hidden="true"
		class="flex items-center justify-center font-display text-primary italic {tintFor(
			tint ?? recipeId ?? ''
		)} {letter} {className}">{initialFor(title)}</span
	>
{/if}
