<script lang="ts">
	import { containRect, coverRect, frameIn, type Region } from '#lib/scan/region.js';

	// A page's region drawn over its photo, the photo cut by `object-fit:
	// cover` at `object-position` (x, y), its middle by default (see
	// `regionFocus`): the veil measures its box, maps the region onto the
	// part that shows and cuts it there. The rest dims; a primary ring lies
	// inside the region's edge, on the box's own edge and corners where the
	// region reaches them, so no line floats or is cut off.
	let {
		region,
		ratio,
		x = region.x + region.w / 2,
		y = region.y + region.h / 2,
		fit = 'cover',
		class: className = ''
	}: {
		region: Region;
		/** The photo's width over its height. */
		ratio: number;
		/** The photo's `object-position`, as fractions. */
		x?: number;
		y?: number;
		/** How the photo fits its box: cut to it, or whole inside it. */
		fit?: 'cover' | 'contain';
		class?: string;
	} = $props();

	let w = $state(0);
	let h = $state(0);
	const frame = $derived(
		w && h
			? frameIn(
					region,
					fit === 'contain' ? containRect(ratio, w / h) : coverRect(ratio, w / h, x, y)
				)
			: null
	);
	// A corner on two of the box's edges takes the box's radius, any other the frame's own.
	const corner = (a: boolean, b: boolean) => (a && b ? 'inherit' : 'var(--radius-word)');
</script>

<div
	aria-hidden="true"
	data-region-veil
	bind:clientWidth={w}
	bind:clientHeight={h}
	class="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] {className}"
>
	{#if frame}
		<div
			data-region-ring
			class="absolute shadow-[inset_0_0_0_2px_var(--color-primary),inset_0_0_6px_color-mix(in_srgb,var(--color-lightbox)_35%,transparent),0_0_0_9999px_color-mix(in_srgb,var(--color-lightbox)_55%,transparent)]"
			style:left="{frame.x * 100}%"
			style:top="{frame.y * 100}%"
			style:width="{frame.w * 100}%"
			style:height="{frame.h * 100}%"
			style:border-top-left-radius={corner(frame.top, frame.left)}
			style:border-top-right-radius={corner(frame.top, frame.right)}
			style:border-bottom-right-radius={corner(frame.bottom, frame.right)}
			style:border-bottom-left-radius={corner(frame.bottom, frame.left)}
		></div>
	{/if}
</div>
