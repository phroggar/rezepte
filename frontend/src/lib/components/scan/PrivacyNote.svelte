<script lang="ts" module>
	import type { ScanMode } from '#lib/api/scan.js';
	import type { AiModelName } from '#lib/api/settings.js';
	import { m } from '#lib/paraglide/messages.js';

	type Served = { mode: ScanMode; model: AiModelName };

	/** The line itself, for a mark that says it only to screen readers. */
	export function privacyLine(
		{ mode, model }: { mode: ScanMode; model: Pick<AiModelName, 'local'> },
		alone = false
	) {
		if (alone) return model.local ? m.scan_privacy_own_local() : m.scan_privacy_own_cloud();
		return model.local
			? mode === 'text'
				? m.scan_privacy_text_local()
				: m.scan_privacy_photo_local()
			: mode === 'text'
				? m.scan_privacy_text_cloud()
				: m.scan_privacy_photo_cloud();
	}
</script>

<script lang="ts">
	import Cloud from '@lucide/svelte/icons/cloud';
	import Lock from '@lucide/svelte/icons/lock';

	// Whether what a scan sends leaves the owner's network, in one quiet line
	// under the choice that decides it. It never names the model: its chip or
	// its card is always in view. `alternate` is the other way on offer: its line is laid out unseen in the
	// same cell, so switching ways never changes the line's height.
	// The lock only stands before a line that keeps everything at home; a
	// cloud line gets the cloud, since a lock would promise safety it lacks.
	// `alone` is a text of the member's own, with no photos to speak of.
	let {
		mode,
		model,
		alternate,
		alone = false
	}: Served & { alternate?: Served; alone?: boolean } = $props();

	const Icon = $derived(model.local ? Lock : Cloud);

	const line = (served: Served) => privacyLine(served, alone);
</script>

<p class="flex items-start gap-2 px-0.5 text-caption text-pretty text-text-muted">
	<Icon class="mt-px size-[15px] shrink-0" aria-hidden="true" />
	<span class="grid">
		<span class="[grid-area:1/1]">{line({ mode, model })}</span>
		{#if alternate}
			<span class="invisible [grid-area:1/1]" aria-hidden="true">{line(alternate)}</span>
		{/if}
	</span>
</p>
