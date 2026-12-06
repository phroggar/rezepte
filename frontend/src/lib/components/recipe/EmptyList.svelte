<script lang="ts">
	import type { ResolvedPathname } from '$app/types';
	import Plus from '@lucide/svelte/icons/plus';
	import Button from '#lib/components/ui/Button.svelte';
	import CoverArt, { type EmptyMotif } from './CoverArt.svelte';

	// An empty ingredients or steps list in its column: a drawing over one
	// line. `href` set means the viewer may edit; they get a title, a hint and
	// the way into the editor, everyone else a neutral line. Paper gets none of it.
	let {
		motif,
		title,
		hint,
		reader,
		action,
		href
	}: {
		motif: EmptyMotif;
		title: string;
		/** What to do, for editors. */
		hint: string;
		/** The neutral line for everyone else. */
		reader: string;
		action: string;
		href?: `${ResolvedPathname}#${string}`;
	} = $props();
</script>

<div
	data-empty-list={motif}
	class="flex flex-col items-center rounded-3xl border border-border bg-surface px-6 pt-7 pb-6 text-center print:hidden"
>
	<CoverArt {motif} class="h-24 w-36 text-primary" />
	{#if href}
		<h3 class="mt-4 font-display text-heading font-medium">{title}</h3>
		<p class="mt-1.5 max-w-xs text-body text-balance text-text-muted">{hint}</p>
		<Button variant="secondary" {href} class="mt-4">
			<Plus class="size-4" aria-hidden="true" />
			{action}
		</Button>
	{:else}
		<p class="mt-4 max-w-xs text-body text-balance text-text-muted">{reader}</p>
	{/if}
</div>
