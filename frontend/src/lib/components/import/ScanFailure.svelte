<script lang="ts">
	import Camera from '@lucide/svelte/icons/camera';
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import Clock from '@lucide/svelte/icons/clock';
	import Eye from '@lucide/svelte/icons/eye';
	import FileX from '@lucide/svelte/icons/file-x';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import ScrollText from '@lucide/svelte/icons/scroll-text';
	import type { AiModelName, Settings } from '#lib/api/settings.js';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import { openScan } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { REASONS } from '#lib/scan/reasons.js';
	import type { ScanRun } from '#lib/scan/run.svelte.js';

	// A failed scan on the scan screen: what went wrong, why, and what to
	// try. On a computer it fills the recipe's box, its actions under the
	// alert; on a phone (`compact`) it is a card of its own, the actions at
	// its foot in the thumb's reach while the reason scrolls.
	let {
		run,
		ai,
		offer,
		compact = false,
		onnewphoto
	}: {
		run: ScanRun;
		ai: Settings['ai'];
		/** The image model, offered when the text held nothing to read. */
		offer: AiModelName | null;
		compact?: boolean;
		/** Back to the picker for other photos. */
		onnewphoto: () => void;
	} = $props();

	const count = $derived(run.pages.length);
	const typed = $derived(run.typed !== null);
	const photoMode = $derived(run.mode === 'photo');
	// A scan that failed can try the other way, where that model exists: a
	// photo scan with text recognized the text model, a text scan the image model.
	// A photo scan fails at once, while text recognition may still read: the
	// text model's offer holds its room from the first frame, its button
	// waiting until the text is read, its line saying so if none was found.
	const textSlot = $derived(run.outcome === 'retry' && photoMode && !run.resumed ? ai.text : null);
	const textState = $derived(!run.read ? 'reading' : run.recognized.trim() ? 'ready' : 'none');
	const photoOffer = $derived(
		run.outcome === 'retry' && run.mode === 'text' && count ? ai.image : null
	);
	// Text without a recipe stays so on a second try: the photos lead then.
	const photoFirst = $derived(!!photoOffer && run.failure === 'no-recipe-in-text');
	const busy = $derived(run.failure === 'busy');
	const own = $derived(run.busy?.own ?? null);
	const minutes = $derived(
		own ? Math.max(1, Math.round((Date.now() - Date.parse(own.startedAt)) / 60000)) : 0
	);
	const failureTitle = $derived.by(() => {
		if (run.outcome === 'no-text')
			return count > 1 ? m.scan_no_text({ count }) : m.scan_no_text_one();
		// The member's own running job may be a recipe refine: named as such.
		if (run.failure === 'busy')
			return own?.refine ? m.scan_busy_own_refine() : own ? m.scan_busy_own() : m.ai_busy();
		const title = run.failure && REASONS[run.failure].scan;
		return title ? title() : m.refine_start_title();
	});
	// A local model is slow, or still loading after a pause: worth saying.
	const failureBody = $derived.by(() => {
		const copy = run.failure ? REASONS[run.failure] : undefined;
		return [
			run.model?.local ? copy?.localHint?.() : '',
			copy?.hint?.(),
			typed ? m.import_ai_kept() : m.scan_kept()
		]
			.filter(Boolean)
			.join(' ');
	});
</script>

{#snippet body()}
	{@const other = offer ?? textSlot ?? photoOffer}
	{#if busy}
		<p class="text-caption font-semibold">
			{own
				? own.title
					? m.scan_busy_own_meta({ title: own.title, minutes })
					: m.scan_busy_own_untitled({ minutes })
				: m.scan_busy_other_meta()}
		</p>
	{/if}
	{#if run.outcome === 'no-text'}
		<p>{m.scan_no_text_cause()}</p>
		{#if !offer}<p>{m.scan_no_text_tip()}</p>{/if}
	{:else}
		<p>{failureBody}</p>
	{/if}
	{#if other}
		<div
			class="mt-3 border-t border-dashed border-accent-foreground/20 pt-3 text-accent-foreground/90"
		>
			<!-- The other model by name in its line: a second chip would read as the same one. -->
			{#if textSlot && !offer}
				<!-- Both lines in one cell: the room of the longer, whichever shows. -->
				<p class="grid" data-text-offer>
					<span class="[grid-area:1/1] {textState === 'none' ? 'invisible' : ''}"
						>{m.scan_text_offer({ name: textSlot.name })}</span
					>
					<span class="[grid-area:1/1] {textState === 'none' ? '' : 'invisible'}"
						>{count === 1 ? m.scan_no_text_one() : m.scan_no_text({ count })}</span
					>
				</p>
			{:else}
				<p>{(offer ? m.scan_no_text_offer : m.scan_photo_offer)({ name: other.name })}</p>
			{/if}
		</div>
	{/if}
{/snippet}

<!-- The model's chip heads the failure, on a phone as on a computer: the
     photo's own chip is gone once it failed. -->
{#snippet chip()}
	<div class="mb-2.5 flex max-w-full min-w-0">
		<AiModelChip name={run.model!.name} local={run.model!.local} />
	</div>
{/snippet}

<!-- What a failed scan offers: under the alert on a computer, at the
     failure card's foot on a phone, in the thumb's reach. -->
{#snippet actions()}
	{#if run.outcome === 'no-text'}
		{#if offer}
			<Button onclick={() => run.sendPhotos()}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_send_photos()}
			</Button>
			<Button variant="secondary" onclick={onnewphoto}>{m.scan_new_photo()}</Button>
		{:else}
			<Button onclick={onnewphoto}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_new_photo()}
			</Button>
			<Button variant="secondary" onclick={() => run.retry()}>
				<RotateCcw class="size-4" aria-hidden="true" />{m.scan_retry()}
			</Button>
		{/if}
	{:else}
		{#if photoFirst}
			<Button onclick={() => run.sendPhotos()}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_send_photo()}
			</Button>
		{/if}
		{#if count || typed}
			<Button variant={photoFirst ? 'secondary' : 'primary'} onclick={() => run.retry()}>
				<RotateCcw class="size-4" aria-hidden="true" />{m.scan_retry()}
			</Button>
		{:else}
			<!-- A job whose photos did not come back has nothing to try again with. -->
			<Button onclick={onnewphoto}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_new_photo()}
			</Button>
		{/if}
		{#if textSlot}
			<!-- Live once the text is read; both labels hold the button's width. -->
			<Button
				variant="secondary"
				onclick={() => run.sendText()}
				disabled={textState !== 'ready'}
				data-send-text
			>
				<ScrollText class="size-4" aria-hidden="true" /><span class="grid"
					><span class="[grid-area:1/1] {textState === 'reading' ? 'invisible' : ''}"
						>{m.scan_send_text()}</span
					><span class="[grid-area:1/1] {textState === 'reading' ? '' : 'invisible'}"
						>{m.scan_text_reading()}</span
					></span
				>
			</Button>
		{:else if photoOffer && !photoFirst}
			<Button variant="secondary" onclick={() => run.sendPhotos()}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_send_photo()}
			</Button>
		{/if}
		{#if own}
			<!-- A refine opens in its editor, never on the scan screen. -->
			<Button
				variant="secondary"
				onclick={() => (own.refine ? void openScan(own) : run.resume(own))}
			>
				<Eye class="size-4" aria-hidden="true" />{own.refine
					? m.scan_capsule_view()
					: m.scan_to_running()}
			</Button>
		{/if}
	{/if}
{/snippet}

<!-- The one notice every AI state shares; the icon is red for a real
     failure, calm for a full model. On a phone (`compact`) the actions take
     its foot in the thumb's reach while the reason scrolls. The alert is
     its words, never its buttons. -->
<Notice
	role="alert"
	icon={run.outcome === 'no-text' ? FileX : busy ? Clock : CircleAlert}
	alert={!busy}
	title={failureTitle}
	head={run.outcome !== 'no-text' && run.model ? chip : undefined}
	heading
	{actions}
	align="start"
	foot={compact}
	class={compact ? 'flex-1' : ''}
>
	{@render body()}
</Notice>
