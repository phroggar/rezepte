<script lang="ts">
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import Plus from '@lucide/svelte/icons/plus';
	import Crop from '@lucide/svelte/icons/crop';
	import X from '@lucide/svelte/icons/x';
	import { m } from '#lib/paraglide/messages.js';
	import { MAX_PAGES, takeFiles, type ScanPage, type ScanPages } from '#lib/scan/pages.svelte.js';
	import { objectFocus } from '#lib/images/focus.js';
	import { regionCenter } from '#lib/scan/region.js';
	import RegionDialog from './RegionDialog.svelte';
	import RegionVeil from './RegionVeil.svelte';
	import PageMat from './PageMat.svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { sortable } from '#lib/sortable/sortable.svelte.js';

	// The pages of a scan in their reading order, every one alike, so each
	// book page can be told from the others: one under the other on a phone,
	// in a grid of two columns beside the choice. The first is the recipe's
	// cover and says so, where the pages make one (`cover`). A dashed tile or bar for the next page follows while
	// there is room. A tile
	// opens the region dialog; dragged, or moved with Alt and the arrows, it
	// sorts the pages, the region going with its page (`#lib/sortable`, as the
	// editor's photos).
	let {
		scan,
		cover = true,
		regionHelp
	}: {
		/** The pages, and the photos still being prepared, shown as waiting tiles. */
		scan: ScanPages;
		/** The first page says it is the recipe's cover. */
		cover?: boolean;
		/** The region dialog's help line; its own by default. */
		regionHelp?: string;
	} = $props();

	// The page whose region is being chosen; it stays while the dialog fades.
	let editing = $state<ScanPage | null>(null);
	let choosing = $state(false);
	function choose(page: ScanPage) {
		editing = page;
		choosing = true;
	}
	const pageName = (page: ScanPage, index: number) =>
		page.region ? m.scan_page_region({ number: index + 1 }) : m.scan_page({ number: index + 1 });

	const count = $derived(scan.pages.length + scan.pending);
	const room = $derived(count < MAX_PAGES);
	// In the wide dialog one page takes the whole row, two share it, and
	// either leaves a slim add bar under them; three and four fill two rows,
	// the add tile taking the fourth cell. The rows share at least 35rem, less
	// in a short window, and stretch to the column beside them, so the tray
	// ends on its buttons and the dialog keeps its size as pages come and go.
	// A short window leaves room for a refusal, taller than the lead it
	// replaces, so the sheet never scrolls the tray under its row.
	const tile = 'relative @container max-md:h-[clamp(8rem,28svh,15rem)]';
	const bar = $derived(room && count <= 2);
	const rows = $derived(`repeat(${count > 2 ? 2 : 1}, minmax(10rem, 1fr))${bar ? ' auto' : ''}`);
	// A lone page shows whole on a wide row, on the blurred mat the stage uses.
	const wide = new MediaQuery('min-width: 48rem');
	const whole = $derived(count === 1 && wide.current);
</script>

{#snippet open(page: ScanPage, index: number)}
	<button
		type="button"
		aria-label={m.scan_region_open({ number: index + 1 })}
		data-region-open={index + 1}
		onclick={() => choose(page)}
		class="peer absolute inset-0 rounded-[inherit] transition-colors outline-none hover:bg-lightbox/12 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary focus-visible:outline-solid"
	></button>
{/snippet}

<!-- The round ✕ takes the app's destructive hover, its surface keeping it
     readable on any photo; its 44 px reach is a pseudo-element. -->
{#snippet remove(page: ScanPage, index: number)}
	<button
		type="button"
		data-sortable-ignore
		aria-label={m.scan_page_remove({ number: index + 1 })}
		onclick={() => scan.remove(page.id)}
		class="group/x absolute top-2 right-2 grid size-7 place-items-center rounded-full bg-surface/90 text-text shadow-card transition-colors outline-none group-data-resizing:opacity-0 before:absolute before:-inset-2 before:content-[''] hover:bg-destructive-soft hover:text-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary focus-visible:outline-solid"
	>
		<X class="size-4" aria-hidden="true" />
	</button>
{/snippet}

<div class="mt-4 flex flex-col gap-2">
	<p class="text-caption font-semibold max-md:hidden">
		{count === 1
			? m.scan_pages_one()
			: room
				? m.scan_pages({ count })
				: m.scan_pages_full({ count })}
	</p>
	<ol
		use:sortable={{
			keys: scan.pages.map((page) => page.id),
			onmove: (from, to) => scan.move(from, to),
			label: (_key, position) => m.scan_page_moved({ position })
		}}
		style:--rows={rows}
		class="grid grid-cols-1 gap-2 md:min-h-[min(35rem,calc(100dvh-15rem))] md:flex-1 md:grid-cols-2 md:grid-rows-(--rows) {count ===
		1
			? 'md:*:first:col-span-2'
			: ''}"
	>
		{#each scan.pages as page, index (page.id)}
			<!-- The item is the landing slot while its face follows the pointer,
			     so rounding and clipping sit on the face. -->
			<li
				data-sortable-key={page.id}
				class="group {tile} touch-pan-y rounded-lg select-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] data-lifted:cursor-grabbing data-sortable-slot:rounded-lg data-sortable-slot:bg-primary/8 data-sortable-slot:outline-2 data-sortable-slot:-outline-offset-2 data-sortable-slot:outline-primary data-sortable-slot:outline-dashed"
			>
				<div
					data-sortable-face
					class="absolute inset-0 overflow-hidden rounded-lg bg-skeleton shadow-card"
				>
					{#if whole}
						<PageMat src={page.preview} />
					{/if}
					<img
						src={page.preview}
						alt={pageName(page, index)}
						draggable="false"
						class="absolute inset-0 size-full object-[50%_40%] [-webkit-user-drag:none] {whole
							? 'object-contain'
							: 'object-cover'}"
						{@attach objectFocus(() =>
							!whole && page.region
								? { focus: regionCenter(page.region), width: page.ratio, height: 1 }
								: {}
						)}
					/>
					{#if page.region}
						<RegionVeil region={page.region} ratio={page.ratio} fit={whole ? 'contain' : 'cover'} />
					{/if}
					{@render open(page, index)}
					<span
						aria-hidden="true"
						class="pointer-events-none absolute top-2 left-2 grid size-7 place-items-center rounded-full bg-surface text-caption font-bold text-text tabular-nums shadow-card"
						>{index + 1}</span
					>
					{@render remove(page, index)}
					{#if cover && index === 0}
						<span
							class="pointer-events-none absolute bottom-2 left-2 rounded-pill bg-accent px-2.5 py-0.5 text-label font-bold text-accent-foreground"
							>{m.images_cover_badge()}</span
						>
					{/if}
					<!-- The tile opens the dialog: hovered, the chip fills. -->
					<span
						aria-hidden="true"
						class="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-pill py-0.5 pr-2.5 pl-2 text-label font-bold shadow-card transition-colors {page.region
							? 'bg-primary text-primary-foreground peer-hover:hover-tint'
							: 'bg-surface/90 text-text peer-hover:bg-primary peer-hover:text-primary-foreground'}"
					>
						<Crop class="size-3.5" aria-hidden="true" />
						<span class="@max-[13rem]:sr-only"
							>{page.region ? m.scan_region_chosen() : m.scan_region_choose()}</span
						>
					</span>
				</div>
			</li>
		{/each}
		{#each { length: scan.pending }, i (i)}
			<li class="{tile} grid place-items-center rounded-lg bg-skeleton text-text-muted">
				<LoaderCircle class="size-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
				<span class="sr-only">{m.scan_page_preparing()}</span>
			</li>
		{/each}
		{#if room}
			<li class="min-h-14 {bar ? 'md:col-span-2' : ''}">
				<!-- Without `capture`, a phone offers the camera and the library alike. -->
				<label
					class="flex size-full cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border px-2 text-center text-caption font-semibold text-text-muted transition hover:border-primary hover:text-text has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary {bar
						? ''
						: 'md:flex-col'}"
				>
					<span class="grid size-8 shrink-0 place-items-center rounded-full bg-background">
						<Plus class="size-4" aria-hidden="true" />
					</span>
					<span
						class="grid justify-items-start text-left {bar
							? ''
							: 'md:justify-items-center md:text-center'}"
					>
						{m.scan_page_add()}
						<span class="text-micro font-normal">
							{m.scan_page_add_left({ count: MAX_PAGES - count })}
						</span>
					</span>
					<input
						id="scan-add"
						type="file"
						accept="image/*"
						multiple
						class="sr-only"
						onchange={takeFiles((files) => void scan.add(files))}
					/>
				</label>
			</li>
		{/if}
	</ol>
</div>

{#if editing}
	<RegionDialog
		bind:open={choosing}
		src={editing.preview}
		ratio={editing.ratio}
		region={editing.region}
		number={Math.max(0, scan.pages.indexOf(editing)) + 1}
		help={regionHelp}
		onapply={(region) => editing && scan.frame(editing.id, region)}
	/>
{/if}
