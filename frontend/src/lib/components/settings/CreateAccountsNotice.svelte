<script lang="ts">
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import { m } from '#lib/paraglide/messages.js';
	import UnconnectedAccounts from './UnconnectedAccounts.svelte';

	// What turning on account creation means, and who it would leave behind:
	// the warning and the unconnected list, once for the dialog (inset) and
	// the card (on the letterhead's edges). The dialog shows the two parts
	// apart, the warning inside a live region.
	let { inset = false, show = 'all' }: { inset?: boolean; show?: 'all' | 'warning' | 'list' } =
		$props();
</script>

{#if show !== 'list'}
	<!-- SetupLinkDialog's failure block; the border in its own color keeps the
     edges of the bordered boxes around it. -->
	<div
		class={[
			'flex items-start gap-3 border border-destructive-soft bg-destructive-soft text-destructive',
			inset ? 'mx-3 mb-3 rounded-md px-4 py-3' : 'mt-3 rounded-lg px-5 py-3'
		]}
	>
		<TriangleAlert aria-hidden="true" class="mt-0.5 size-5 shrink-0" />
		<div class="min-w-0">
			<p class="text-body font-semibold">{m.settings_sign_in_create_warning()}</p>
			<p class="mt-0.5 text-caption">{m.settings_sign_in_create_warning_text()}</p>
			<p class="mt-1.5 text-caption">{m.settings_sign_in_create_warning_delete()}</p>
		</div>
	</div>
{/if}
{#if show !== 'warning'}
	<UnconnectedAccounts
		class={inset
			? 'mx-3 mb-3 rounded-md border border-border bg-surface px-4'
			: 'mt-3 rounded-lg border border-border bg-surface-elevated px-5'}
	/>
{/if}
