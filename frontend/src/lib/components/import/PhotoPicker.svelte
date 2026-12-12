<script lang="ts">
	import Camera from '@lucide/svelte/icons/camera';
	import ImageIcon from '@lucide/svelte/icons/image';
	import Upload from '@lucide/svelte/icons/upload';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { takeFiles } from '#lib/scan/pages.svelte.js';

	// The photo side's first step: a phone takes the page with its back
	// camera or picks photos, a computer uploads one; dropping onto the
	// dialog and pasting are the parent's (`PhotoSide`). Square on a
	// computer, the same in the import and the refine; on a phone as tall
	// as its content, about the text field's height.
	let { onfiles }: { onfiles: (files: File[]) => void } = $props();

	let camera = $state<HTMLInputElement>();
	let choose = $state<HTMLInputElement>();
</script>

<div
	class="mt-4 grid content-center justify-items-center gap-2.5 rounded-xl border-2 border-dashed border-border px-4 py-4 text-center text-body-sm text-text-muted md:aspect-square"
>
	<span class="grid size-12 place-items-center rounded-full bg-accent text-accent-foreground">
		<Camera class="size-5" aria-hidden="true" />
	</span>
	<p>
		<b class="block font-semibold text-text">{m.scan_picker_title()}</b>
		{m.scan_picker_hint()}
	</p>
	<div class="mt-1 flex w-full flex-wrap items-center justify-center gap-2">
		<Button variant="secondary" class="flex-1 md:hidden" onclick={() => camera?.click()}>
			<Camera class="size-4" aria-hidden="true" />{m.scan_camera()}
		</Button>
		<Button variant="secondary" class="flex-1 md:hidden" onclick={() => choose?.click()}>
			<ImageIcon class="size-4" aria-hidden="true" />{m.scan_choose()}
		</Button>
		<Button variant="secondary" class="max-md:hidden" onclick={() => choose?.click()}>
			<Upload class="size-4" aria-hidden="true" />{m.scan_upload()}
		</Button>
		<span class="text-caption max-md:hidden">{m.scan_upload_hint()}</span>
	</div>
	<input
		bind:this={camera}
		type="file"
		accept="image/*"
		capture="environment"
		class="hidden"
		tabindex="-1"
		onchange={takeFiles(onfiles)}
	/>
	<input
		bind:this={choose}
		type="file"
		accept="image/*"
		multiple
		class="hidden"
		tabindex="-1"
		onchange={takeFiles(onfiles)}
	/>
</div>
