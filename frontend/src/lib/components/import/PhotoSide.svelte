<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import type { ScanMode } from '#lib/api/scan.js';
	import type { Settings } from '#lib/api/settings.js';
	import type { ScanPages } from '#lib/scan/pages.svelte.js';
	import { narrow } from '#lib/ui/narrow.js';
	import PageTray from './PageTray.svelte';
	import PhotoPicker from './PhotoPicker.svelte';
	import ScanModeChoice from './ScanModeChoice.svelte';

	// The photo side the import and the refine share, so the two cannot
	// drift: the picker, then the pages with the mode choice beside them
	// (under them on a phone), whose column ends in the submit row on the
	// pages' bottom line. A file dropped or an image pasted anywhere becomes
	// a page; the refusal of a file is `scan.error`, which the caller says in
	// place of the lead.
	let {
		scan,
		ai,
		mode = $bindable(),
		active,
		picker = true,
		cover = true,
		noteFirst = false,
		regionHelp,
		row,
		children
	}: {
		scan: ScanPages;
		/** The models; the choice shows once they and a mode are known. */
		ai: Settings['ai'] | null;
		mode: ScanMode | null;
		/** A drop or a paste adds pages; when not, a drop is still swallowed. */
		active: boolean;
		/** False holds the picker back: pages are on their way from elsewhere. */
		picker?: boolean;
		/** The first page wears the cover badge (the import's; a refine's pages make no cover). */
		cover?: boolean;
		/** The children come before the choice: the refine's note, its point. */
		noteFirst?: boolean;
		/** The region dialog's help line, where the caller reads the pages otherwise. */
		regionHelp?: string;
		/** The dialog's submit row; `bare` beside the pages, without its line. */
		row: Snippet<[bare?: boolean]>;
		/** Under the choice, once there are pages. */
		children?: Snippet;
	} = $props();

	const collecting = $derived(scan.pages.length + scan.pending > 0);

	// The picker, a removed tile or a full tray takes the focused control
	// with it; focus goes on to the add tile, else back, else the picker.
	// Lost focus lands on the body or on the dialog itself (its focus trap).
	// On a phone focus goes to the back arrow first and the sheet keeps its
	// scroll: a phone scrolls a focused file input into view whatever
	// `preventScroll` says, and the add tile under the fold would carry the
	// title away the moment the first photo is in.
	async function keepFocus() {
		await tick();
		// A refine card's title that took the focus keeps it: its pages coming back are no pick.
		if (document.activeElement?.closest('#scan-side, #scan-back, #refine-card-title')) return;
		const order = narrow.current ? ['#scan-back', '#scan-add'] : ['#scan-add', '#scan-back'];
		// The picker's first buttons are the phone's, hidden on a computer.
		for (const selector of [...order, '#scan-side button']) {
			for (const target of document.querySelectorAll<HTMLElement>(selector)) {
				target.focus({ preventScroll: narrow.current });
				if (document.activeElement === target) return;
			}
		}
	}

	// Whenever the tiles change, not on mounting: opening on this side
	// leaves the focus where it was.
	let tiles = untrack(() => scan.pages.length + scan.pending);
	$effect(() => {
		const now = scan.pages.length + scan.pending;
		if (now === tiles) return;
		tiles = now;
		void keepFocus();
	});

	const add = (files: File[]) => void scan.add(files);

	function paste(event: ClipboardEvent) {
		if (!active) return;
		const files = [...(event.clipboardData?.files ?? [])].filter((f) =>
			f.type.startsWith('image/')
		);
		if (!files.length) return;
		event.preventDefault();
		add(files);
	}

	// Window listeners, so a stray drop never opens the photo in the tab: a
	// drop `dragover` accepted must be prevented in `drop` too.
	function dragOver(event: DragEvent) {
		if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
	}

	function drop(event: DragEvent) {
		if (!event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		const files = [...event.dataTransfer.files];
		if (active && files.length) add(files);
	}
</script>

<svelte:window onpaste={paste} ondragover={dragOver} ondrop={drop} />

{#if !collecting}
	<div id="scan-side">
		{#if picker}<PhotoPicker onfiles={add} />{/if}
	</div>
	{@render row()}
{:else}
	<div id="scan-side" class="md:grid md:grid-cols-[3fr_2fr] md:gap-6">
		<PageTray {scan} {cover} {regionHelp} />
		<div class="flex flex-col">
			{#if noteFirst}{@render children?.()}{/if}
			{#if ai && mode}
				<div class="mt-5 md:mt-4">
					<ScanModeChoice
						{ai}
						cover={scan.pages[0]}
						bind:mode={() => mode ?? 'photo', (next) => (mode = next)}
					/>
				</div>
			{/if}
			{#if !noteFirst}{@render children?.()}{/if}
			<!-- The row ends level with the tray, and pins inside this column
			     (its sticky bound) when a card above pushes it out of view. -->
			<div class="flex-1"></div>
			{@render row(true)}
		</div>
	</div>
{/if}
