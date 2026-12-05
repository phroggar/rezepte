<script lang="ts">
	import type { ScanPage } from '#lib/scan/pages.svelte.js';
	import Button from '#lib/components/ui/Button.svelte';
	import ScanText from '@lucide/svelte/icons/scan-text';
	import { resolve } from '$app/paths';
	import { session } from '#lib/auth.svelte.js';
	import ScanStrip from '#lib/components/import/ScanStrip.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import { importDialog } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';

	// Without any AI the choice's column says what the scan does instead, in
	// the choice's cards: what happens now (the page's lines, as the text
	// way shows them), and, dashed since it is not there yet, what an AI
	// would add (the photo itself), with the way to set one up for the owner
	// (Settings → AI is theirs alone) and who does for anyone else.
	let { cover }: { /** The first page, for the strips. */ cover?: ScanPage } = $props();
	const isOwner = $derived(session.user?.role === 'superadmin');
</script>

<!-- The last card takes the height the column leaves, so it ends on the
     cover's bottom line. -->
<div class="grid flex-1 grid-rows-[auto_auto_1fr] gap-2">
	<p class="text-caption font-semibold">{m.scan_no_ai_label()}</p>
	<div class="overflow-hidden rounded-md border border-border bg-surface-elevated">
		<ScanStrip page={cover} mode="text" />
		<div class="grid justify-items-start px-4 pt-2 pb-2.5">
			<p class="flex items-center gap-2 text-body font-semibold text-text">
				<ScanText aria-hidden="true" class="size-[18px] shrink-0 text-primary" />
				{m.scan_no_ai_now_title()}
			</p>
			<p class="text-caption text-pretty text-text-muted">{m.scan_no_ai_now()}</p>
		</div>
	</div>
	<div class="overflow-hidden rounded-md border border-dashed border-border">
		<ScanStrip page={cover} mode="photo" />
		<div class="grid justify-items-start px-4 pt-2 pb-2.5">
			<p class="flex items-center gap-2 text-body font-semibold text-text">
				<AiSparkle class="size-[18px]" />
				{m.scan_no_ai_with_title()}
			</p>
			<p class="text-caption text-pretty text-text-muted">{m.scan_no_ai_with()}</p>
			<p class="mt-2 text-body-sm text-pretty">
				{#if isOwner}
					<Button
						variant="text"
						href={resolve('/settings/ai')}
						onclick={() => (importDialog.open = false)}>{m.scan_no_ai_set_up()}</Button
					>
				{:else}
					<span class="text-text-muted">{m.scan_mode_ask_owner()}</span>
				{/if}
			</p>
		</div>
	</div>
</div>
