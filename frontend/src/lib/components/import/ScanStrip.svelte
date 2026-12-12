<script lang="ts">
	import type { ScanMode } from '#lib/api/scan.js';
	import type { ScanPage } from '#lib/scan/pages.svelte.js';

	// What the AI gets, drawn from the first page, as a strip heading a card:
	// the photo as it is, fading into the card so the crop reads as meant, or
	// only its lines, a static drawing in flat border lines (handle in dark,
	// where border fades into the card), never the wait's skeleton, which it
	// would read as. A framed page shows its region in the photo strip, as
	// that is all the AI gets.
	let { page, mode }: { page?: ScanPage; mode: ScanMode } = $props();
	const cover = $derived(page?.preview);
	const region = $derived(mode === 'photo' ? page?.region : null);
	// The lines: a recipe page's rhythm of title, list and steps.
	const lines = ['w-2/5', 'w-1/3', 'w-1/4', 'w-3/5', 'w-1/3', 'w-1/2'];
</script>

<span
	aria-hidden="true"
	class="relative block h-10 w-full shrink-0 overflow-hidden {mode === 'text'
		? 'bg-surface'
		: !cover
			? 'bg-accent'
			: ''}"
>
	{#if page && region}
		<!-- A viewBox in page units cuts the region out, `slice` covers the strip. -->
		<svg
			viewBox="{region.x * page.ratio} {region.y} {region.w * page.ratio} {region.h}"
			preserveAspectRatio="xMidYMid slice"
			class="absolute inset-0 size-full mask-b-from-35%"
		>
			<image href={cover} width={page.ratio} height="1" />
		</svg>
	{:else if mode === 'text'}
		<span class="absolute inset-x-4 top-1/2 grid -translate-y-1/2 grid-cols-2 gap-x-6 gap-y-1">
			{#each lines as width, index (index)}
				<span class="h-1.5 rounded-pill bg-border dark:bg-handle {width}"></span>
			{/each}
		</span>
	{:else if cover}
		<img
			src={cover}
			alt=""
			class="absolute inset-0 size-full mask-b-from-35% object-cover object-[center_42%]"
		/>
	{/if}
</span>
