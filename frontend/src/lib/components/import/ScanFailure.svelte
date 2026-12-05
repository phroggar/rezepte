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
	import { m } from '#lib/paraglide/messages.js';
	import type { ScanRun } from '#lib/scan/run.svelte.js';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';

	// A failed scan on the scan screen: what went wrong, why, and what to
	// try. On a computer it fills the recipe's box, its actions under the
	// alert; on a phone (`compact`) it is a card of its own, the actions at
	// its foot in the thumb's reach while the reason scrolls, its heights
	// measured for the screen to lay out the photo above it.
	let {
		run,
		ai,
		offer,
		compact = false,
		onnewphoto,
		textHeight = $bindable(0),
		actionsHeight = $bindable(0)
	}: {
		run: ScanRun;
		ai: Settings['ai'];
		/** The image model, offered when the text held nothing to read. */
		offer: AiModelName | null;
		compact?: boolean;
		/** Back to the picker for other photos. */
		onnewphoto: () => void;
		textHeight?: number;
		actionsHeight?: number;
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
	const own = $derived(run.busy?.own ?? null);
	const minutes = $derived(
		own ? Math.max(1, Math.round((Date.now() - Date.parse(own.startedAt)) / 60000)) : 0
	);
	const failureTitle = $derived.by(() => {
		if (run.outcome === 'no-text')
			return count > 1 ? m.scan_no_text({ count }) : m.scan_no_text_one();
		switch (run.failure) {
			case 'busy':
				return own ? m.scan_busy_own() : m.scan_busy_other();
			case 'unreachable':
			case 'unknown':
				return m.scan_failed_unreachable();
			case 'timeout':
				return m.scan_failed_timeout();
			case 'refused':
				return m.scan_failed_refused();
			case 'no-recipe-in-text':
				return m.scan_failed_no_recipe();
			case 'gone':
				return m.scan_failed_gone();
			default:
				return typed ? m.import_ai_failed_start() : m.scan_failed_start();
		}
	});
	// A local model is slow, or still loading after a pause: worth saying.
	const failureBody = $derived(
		[
			run.model?.local && run.failure === 'busy' ? m.scan_busy_local() : '',
			run.model?.local && run.failure === 'unreachable' ? m.scan_failed_local_hint() : '',
			run.model?.local && run.failure === 'timeout' ? m.scan_failed_timeout_hint() : '',
			typed ? m.import_ai_kept() : m.scan_kept()
		]
			.filter(Boolean)
			.join(' ')
	);
</script>

{#snippet alert()}
	{@const busy = run.failure === 'busy'}
	{@const Icon = run.outcome === 'no-text' ? FileX : busy ? Clock : CircleAlert}
	{@const other = offer ?? textSlot ?? photoOffer}
	<!-- On a phone the photo's chip is gone and the offer names the model.
         One edge for all of it: the icon stands in the title's line. -->
	<div role="alert" class="grid">
		{#if run.outcome !== 'no-text' && run.model && !compact}
			<div class="mb-3 flex max-w-full min-w-0 justify-self-start">
				<AiModelChip name={run.model.name} local={run.model.local} />
			</div>
		{/if}
		<div class="grid min-w-0 gap-1.5 text-pretty">
			<h3 class="flex items-start gap-2 text-card-sm leading-snug font-bold text-balance">
				<Icon
					class="mt-0.5 size-4.5 shrink-0 {busy ? 'text-plan-foreground' : 'text-destructive'}"
					strokeWidth={2.4}
					aria-hidden="true"
				/>{failureTitle}
			</h3>
			{#if busy}
				<p class="-mt-0.5 text-caption font-semibold">
					{own
						? own.title
							? m.scan_busy_own_meta({ title: own.title, minutes })
							: m.scan_busy_own_untitled({ minutes })
						: m.scan_busy_other_meta()}
				</p>
			{/if}
			{#if run.outcome === 'no-text'}
				<p class="text-body-sm text-text-muted">{m.scan_no_text_cause()}</p>
				{#if !offer}<p class="text-body-sm text-text-muted">{m.scan_no_text_tip()}</p>{/if}
			{:else}
				<p class="text-body-sm text-text-muted">{failureBody}</p>
			{/if}
		</div>
		{#if other}
			<div
				class="mt-3.5 grid justify-items-start gap-1.5 border-t border-dashed border-border pt-3"
			>
				<!-- The other model by name in its line: a second chip would read as the same one. -->
				{#if textSlot && !offer}
					<!-- Both lines in one cell: the room of the longer, whichever shows. -->
					<p class="grid text-body-sm text-text-muted" data-text-offer>
						<span class="[grid-area:1/1] {textState === 'none' ? 'invisible' : ''}"
							>{m.scan_text_offer({ name: textSlot.name })}</span
						>
						<span class="[grid-area:1/1] {textState === 'none' ? '' : 'invisible'}"
							>{count === 1 ? m.scan_no_text_one() : m.scan_no_text({ count })}</span
						>
					</p>
				{:else}
					<p class="text-body-sm text-text-muted">
						{(offer ? m.scan_no_text_offer : m.scan_photo_offer)({ name: other.name })}
					</p>
				{/if}
			</div>
		{/if}
		{#if !compact}
			<div class="mt-4 flex flex-wrap gap-2">{@render actions()}</div>
		{/if}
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
			<Button variant="secondary" onclick={() => run.resume(own)}>
				<Eye class="size-4" aria-hidden="true" />{m.scan_to_running()}
			</Button>
		{/if}
	{/if}
{/snippet}

{#if compact}
	<div
		class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-surface-elevated"
	>
		<div class="scroll-fades relative flex min-h-0 flex-1 flex-col">
			<div class="min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-3" {@attach scrollFades()}>
				<div bind:clientHeight={textHeight}>{@render alert()}</div>
			</div>
		</div>
		<div
			class="grid gap-2 border-t border-border p-3 [&>button]:h-11"
			bind:clientHeight={actionsHeight}
		>
			{@render actions()}
		</div>
	</div>
{:else}
	{@render alert()}
{/if}
