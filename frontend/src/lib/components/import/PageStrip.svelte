<script lang="ts">
	import { objectFocus } from '#lib/images/focus.js';
	import { m } from '#lib/paraglide/messages.js';
	import type { ScanPage } from '#lib/scan/pages.svelte.js';
	import { regionCenter } from '#lib/scan/region.js';
	import RegionVeil from './RegionVeil.svelte';

	// The pages under the stage, each a button that puts it on the stage; a
	// framed page shows its region, as that is all that is read.
	let {
		pages,
		current = $bindable(0),
		disabled = false
	}: {
		pages: Pick<ScanPage, 'preview' | 'region' | 'ratio'>[];
		/** The page on the stage. */
		current?: number;
		disabled?: boolean;
	} = $props();
</script>

<ul class="flex flex-wrap gap-2" aria-label={m.scan_pages_label()}>
	{#each pages as { preview, region, ratio }, n (preview)}
		<li>
			<button
				type="button"
				{disabled}
				onclick={() => (current = n)}
				aria-label={m.scan_page({ number: n + 1 })}
				aria-current={n === current || undefined}
				class="relative block h-14 w-11 overflow-hidden rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary {n ===
				current
					? 'ring-2 ring-primary ring-offset-2 ring-offset-surface'
					: 'opacity-70 enabled:hover:opacity-100'}"
			>
				<img
					src={preview}
					alt=""
					class="size-full object-cover"
					{@attach objectFocus(() =>
						region ? { focus: regionCenter(region), width: ratio, height: 1 } : {}
					)}
				/>
				{#if region}
					<RegionVeil {region} {ratio} />
				{/if}
			</button>
		</li>
	{/each}
</ul>
