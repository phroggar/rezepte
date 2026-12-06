<script lang="ts">
	import { Dialog } from 'bits-ui';
	import ClipboardCopy from '@lucide/svelte/icons/clipboard-copy';
	import Download from '@lucide/svelte/icons/download';
	import FileText from '@lucide/svelte/icons/file-text';
	import ImageIcon from '@lucide/svelte/icons/image';
	import Link from '@lucide/svelte/icons/link';
	import Share from '@lucide/svelte/icons/share';
	import X from '@lucide/svelte/icons/x';
	import { tick, untrack, type ComponentProps } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { MediaQuery } from 'svelte/reactivity';
	import { fade } from 'svelte/transition';
	import type { Recipe } from '#lib/api/recipes.js';
	import type { Settings } from '#lib/api/settings.js';
	import BaseDialog from '#lib/components/ui/BaseDialog.svelte';
	import BottomSheet from '#lib/components/ui/BottomSheet.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SegmentedControl from '#lib/components/ui/SegmentedControl.svelte';
	import Skeleton from '#lib/components/ui/Skeleton.svelte';
	import { formatMinutes } from '#lib/recipe/format.js';
	import { createServings } from '#lib/recipe/servings.svelte.js';
	import {
		canCopyImage,
		canShareFiles,
		copyImage,
		downloadImage,
		shareImage
	} from '#lib/recipe/share.svelte.js';
	import { renderShareImage } from '#lib/recipe/share-image.js';
	import { m } from '#lib/paraglide/messages.js';
	import { load, save } from '#lib/storage.js';
	import { narrow as phone } from '#lib/ui/narrow.js';
	import Perforation from './Perforation.svelte';
	import ShareCard from './ShareCard.svelte';
	import ShareLinkPanel from './ShareLinkPanel.svelte';
	import SharePdfPanel from './SharePdfPanel.svelte';

	type Tab = 'image' | 'link' | 'pdf';

	// Passing a recipe on, in three tabs: as the recipe card - a picture of the
	// whole recipe - as a link, drawn as a ticket, or as a PDF. The card is drawn as
	// soon as the sheet opens, whichever tab shows, and every picture action
	// waits for it, so a tap never spends Safari's user activation on a
	// picture that is not there yet. The preview is the drawn picture itself,
	// not a second rendering of it. The Link tab is `ShareLinkPanel`, the PDF
	// tab `SharePdfPanel`.
	let {
		open = $bindable(false),
		recipe,
		attribution,
		settings,
		share = $bindable(null),
		initialTab,
		...link
	}: {
		open?: boolean;
		recipe: Recipe;
		/** The instance's "name Rezepte when sharing" setting. */
		attribution: boolean;
		/** The instance settings: PDF availability, the template, the public URL. */
		settings: Settings | null;
		/** The tab to open on; without one, the tab this device used last. */
		initialTab?: Tab;
	} & Pick<
		ComponentProps<typeof ShareLinkPanel>,
		'linkUrl' | 'share' | 'canCreateShare' | 'sharingOff' | 'defaultDays' | 'maxDays'
	> = $props();

	// Press and hold is a touch gesture: a narrow desktop window gets the
	// phone sheet, but nothing to hold.
	const touch = new MediaQuery('pointer: coarse');
	const uid = $props.id();
	// Read afresh on every opening: the page's stepper stores its choice.
	const servings = $derived(
		open ? createServings(recipe.id, recipe.servings).value : recipe.servings
	);
	const fileName = $derived(`${recipe.slug}.png`);
	// What the picture holds, said beside it in the dialog.
	const ingredientCount = $derived(
		recipe.ingredientGroups.reduce((sum, group) => sum + group.ingredients.length, 0)
	);
	const facts = $derived(
		[
			[m.share_fact_servings(), String(servings)],
			ingredientCount ? [m.share_fact_ingredients(), String(ingredientCount)] : null,
			recipe.steps.length ? [m.share_fact_steps(), String(recipe.steps.length)] : null,
			recipe.totalMinutes ? [m.share_fact_time(), formatMinutes(recipe.totalMinutes)] : null
		].filter((fact) => fact !== null)
	);
	const label = 'eyebrow text-text-muted';

	const TAB_KEY = 'rezepte-share-tab';
	// Without PDFs there is no PDF tab. Unknown settings (they failed to
	// load) offer it: a failed request says so with a toast.
	const pdf = $derived(settings?.pdf.available !== false);
	const tabs = $derived([
		{ value: 'image' as const, label: m.share_tab_image(), icon: ImageIcon },
		{ value: 'link' as const, label: m.share_tab_link(), icon: Link },
		...(pdf ? [{ value: 'pdf' as const, label: m.share_tab_pdf(), icon: FileText }] : [])
	]);

	// Decided as the sheet opens - the page's choice, else the tab this
	// device used last - then the switch's. Only `open` is tracked, and on
	// closing the derived gives back the tab on screen, so the sheet keeps
	// it while it slides away.
	let onScreen: Tab = 'image';
	let tab: Tab = $derived.by(() => {
		if (open)
			onScreen = untrack(() => {
				const want = initialTab ?? load(TAB_KEY);
				return want === 'link' || (want === 'pdf' && pdf) ? want : 'image';
			});
		return onScreen;
	});

	// From 768px each tab draws its own switch, so the one a key or a click
	// just focused goes with its tab: focus follows to the new tab's switch,
	// or it fell to the dialog's Close and the next Enter closed the dialog.
	async function pickTab(next: Tab) {
		const group = `[aria-label="${m.share_tabs_label()}"]`;
		const held = Boolean(document.activeElement?.closest(group));
		onScreen = next;
		save(TAB_KEY, next);
		if (!held) return;
		await tick();
		document.querySelector<HTMLElement>(`[role=dialog] ${group} [aria-checked="true"]`)?.focus();
	}

	let blob = $state<Blob | null>(null);
	let preview = $state<string | null>(null);
	let failed = $state(false);
	let lifting = $state(false);
	// The picture leans by at most 2.5deg, and by less as it grows taller, so
	// its edges drift about as far on a long recipe as on a short one.
	let previewHeight = $state(0);
	const tilt = $derived(
		previewHeight
			? Math.min(2.5, (Math.asin(Math.min(1, 14 / previewHeight)) * 180) / Math.PI)
			: 2.5
	);
	// A share sheet is up: a second tap would only be refused by the browser.
	let sending = $state(false);

	// Attached to the off-screen host, which mounts with the sheet and goes
	// with it: one drawing per opening, dropped on closing.
	function draw(node: HTMLDivElement) {
		let canceled = false;
		let url: string | null = null;
		renderShareImage(node)
			.then((drawn) => {
				if (canceled) return;
				url = URL.createObjectURL(drawn);
				blob = drawn;
				preview = url;
			})
			.catch((error: unknown) => {
				if (canceled) return;
				console.error(error);
				failed = true;
			});
		return () => {
			canceled = true;
			if (url) URL.revokeObjectURL(url);
			blob = null;
			preview = null;
			failed = false;
			lifting = false;
		};
	}

	async function sendCard() {
		if (!blob || sending) return;
		sending = true;
		const result = await shareImage(blob, fileName, recipe.title).finally(() => (sending = false));
		if (result === 'aborted') return;
		lifting = true;
		setTimeout(() => (open = false), prefersReducedMotion.current ? 0 : 320);
	}

	function saveCard() {
		if (blob) downloadImage(blob, fileName);
	}
</script>

{#snippet switcher()}
	<SegmentedControl
		bind:value={tab}
		options={tabs}
		label={m.share_tabs_label()}
		track="surface"
		onchange={pickTab}
	/>
{/snippet}

{#snippet card(frame: string)}
	<div
		class="flex justify-center overflow-y-auto overscroll-contain mask-b-from-80% px-8 pt-3 pb-8 {frame}"
	>
		{#if preview}
			<img
				src={preview}
				alt={m.share_preview_alt({ title: recipe.title })}
				bind:clientHeight={previewHeight}
				style:rotate="{-tilt}deg"
				in:fade={{ duration: prefersReducedMotion.current ? 0 : 150 }}
				class="h-max w-[220px] shrink-0 rounded-lg shadow-lift transition duration-300 ease-spring motion-reduce:transition-none {lifting
					? '-translate-y-24 opacity-0'
					: ''}"
			/>
		{:else if failed}
			<p class="self-center text-center text-body-sm text-text-muted">{m.share_render_error()}</p>
		{:else}
			<Skeleton class="h-[320px] w-[220px] -rotate-[2.5deg] rounded-lg" />
		{/if}
	</div>
{/snippet}

<!-- The card itself, drawn from here: laid out, never seen, out of reach of
     focus and screen readers. Not `display: none` - a hidden node has no
     layout to draw. Inherits the page's theme from <html>. -->
{#if open}
	<!-- Keyed on the recipe: a reload of the page's data while the sheet is
	     open draws the picture again instead of keeping the old one. -->
	{#key recipe}
		<div
			{@attach draw}
			aria-hidden="true"
			inert
			data-testid="share-card"
			class="pointer-events-none fixed top-0 left-[-10000px]"
		>
			<ShareCard {recipe} {servings} {attribution} />
		</div>
	{/key}
{/if}

{#snippet heading()}
	<Dialog.Title class={label}>{m.share_sheet_title()}</Dialog.Title>
	<p class="mt-1.5 font-display text-heading font-medium">{recipe.title}</p>
{/snippet}

{#snippet panel(onPhone: boolean)}
	<ShareLinkPanel
		{...link}
		{recipe}
		bind:share
		phone={onPhone}
		shown={tab === 'link'}
		{switcher}
		{heading}
	/>
	{#if pdf}
		<SharePdfPanel {recipe} {servings} phone={onPhone} shown={tab === 'pdf'} {switcher} {heading} />
	{/if}
{/snippet}

{#if phone.current}
	<BottomSheet bind:open>
		<Dialog.Title class="sr-only">{m.share_sheet_title()}</Dialog.Title>
		<div class="px-5 pb-1">{@render switcher()}</div>
		<!-- Both tabs are laid out in one cell, the other one invisible, so the
		     sheet keeps the taller one's height and neither the switch nor the
		     buttons move on a switch. The cell gives way below the sheet's cap:
		     the card's frame scrolls, the Link tab's preview steps down. -->
		<div class="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
			<div
				class="col-start-1 row-start-1 flex min-h-0 flex-col {tab === 'image' ? '' : 'invisible'}"
			>
				{@render card('h-[340px] flex-auto')}
				{#if !canShareFiles() && touch.current}
					<!-- No share sheet for files (plain http is not a secure context):
					     the phone's own long-press menu on the preview still shares it. -->
					<p class="px-5 pb-3 text-center text-caption text-text-muted">{m.share_hold_hint()}</p>
				{/if}
				<Perforation />
				<!-- The primary says what this browser will do: share where there is a
				     share sheet for files, else copy where the clipboard takes an
				     image, else save - and Save stays beside it while it is not Save. -->
				<div class="flex gap-2.5 px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
					{#if canShareFiles()}
						<Button
							size="lg"
							class="flex-1 px-3! whitespace-nowrap"
							disabled={!blob || sending}
							onclick={sendCard}
						>
							<Share class="size-4" aria-hidden="true" />
							{m.share_share_image()}
						</Button>
					{:else if canCopyImage()}
						<Button
							size="lg"
							class="flex-1 px-3! whitespace-nowrap"
							disabled={!blob}
							onclick={() => blob && copyImage(blob)}
						>
							<ClipboardCopy class="size-4" aria-hidden="true" />
							{m.share_copy_image()}
						</Button>
					{/if}
					{#if canShareFiles() || canCopyImage()}
						<Button
							variant="secondary"
							size="lg"
							class="aspect-square shrink-0 px-0!"
							label={m.share_save_image()}
							disabled={!blob}
							onclick={saveCard}
						>
							<Download class="size-5" aria-hidden="true" />
						</Button>
					{:else}
						<Button
							size="lg"
							class="flex-1 px-3! whitespace-nowrap"
							disabled={!blob}
							onclick={saveCard}
						>
							<Download class="size-4" aria-hidden="true" />
							{m.share_save_image()}
						</Button>
					{/if}
				</div>
			</div>
			{@render panel(true)}
		</div>
	</BottomSheet>
{:else}
	<BaseDialog bind:open wide bleed>
		<Dialog.Close
			aria-label={m.share_sheet_close()}
			class="absolute top-4 right-4 flex size-9 items-center justify-center rounded-full text-text-muted transition hover:bg-background focus-visible:outline-2 focus-visible:outline-primary"
		>
			<X class="size-5" aria-hidden="true" />
		</Dialog.Close>
		<div class="grid grid-cols-[300px_1fr] gap-7">
			{#if tab === 'image'}
				<!-- At least as tall as the card's frame was alone, so switching tabs
				     keeps the dialog's size under a one-line title (a longer one
				     grows the Link tab's column a little); the card scrolls in what
				     is left. -->
				<div class="-my-7 -ml-7 flex min-h-[480px] flex-col bg-background">
					<div class="px-5.5 pt-7 pb-1.5">{@render switcher()}</div>
					<div class="relative flex-1">{@render card('absolute inset-0')}</div>
				</div>
				<!-- Heading at the top, what the picture holds in the room between,
				     the actions on the stage's bottom edge. The room is a size
				     container, so the card never makes the column taller than the
				     stage - the dialog keeps its size on a switch to Link. Where a
				     long title leaves it too little room, one line says the same.
				     10.47rem is the card's height with all four facts. -->
				<div class="flex flex-col py-1">
					{@render heading()}
					<p class="mt-1 text-body-sm text-text-muted">{m.share_image_dialog_hint()}</p>
					<div class="@container-size flex min-h-0 flex-1 flex-col justify-center py-5">
						<div
							class="rounded-lg border border-border bg-surface px-4 pt-2.5 pb-1 [@container_(max-height:10.47rem)]:hidden"
						>
							<p id="{uid}-facts" class="text-caption font-semibold text-text-muted">
								{m.share_facts_label()}
							</p>
							<dl class="mt-1" aria-labelledby="{uid}-facts">
								{#each facts as [term, value] (term)}
									<div class="flex items-baseline py-1">
										<!-- The dotted leader is the term's own tail, so the
										     group holds only a term and its value. -->
										<dt
											class="flex flex-1 items-baseline gap-2 text-body-sm text-text-muted after:mr-2 after:flex-1 after:-translate-y-0.75 after:border-b-2 after:border-dotted after:border-border after:content-['']"
										>
											{term}
										</dt>
										<dd class="font-display text-body-lg/tight font-medium">{value}</dd>
									</div>
								{/each}
							</dl>
						</div>
						<!-- Where the card does not fit, the same facts in one line. -->
						<p
							class="hidden text-center text-body-sm text-pretty text-text-muted [@container_(max-height:10.47rem)]:block"
						>
							{facts.map(([term, value]) => `${term} ${value}`).join(' · ')}
						</p>
					</div>
					<!-- Save and Share side by side under the primary, as on the Link
					     tab: a third full-width row left the card no room. -->
					<div class="flex flex-col gap-1.5">
						{#if canCopyImage()}
							<Button disabled={!blob} onclick={() => blob && copyImage(blob)}>
								<ClipboardCopy class="size-4" aria-hidden="true" />
								{m.share_copy_image()}
							</Button>
						{/if}
						<div class="flex gap-1.5">
							<!-- The primary while nothing copies an image (plain http, older
							     Firefox), so the dialog always leads with one action. -->
							<Button
								variant={canCopyImage() ? 'secondary' : 'primary'}
								class="flex-1"
								disabled={!blob}
								onclick={saveCard}
							>
								<Download class="size-4" aria-hidden="true" />
								{m.share_save_image()}
							</Button>
							{#if canShareFiles()}
								<Button
									variant="secondary"
									class="flex-1"
									disabled={!blob || sending}
									onclick={sendCard}
								>
									<Share class="size-4" aria-hidden="true" />
									{m.share_share()}
								</Button>
							{/if}
						</div>
					</div>
					{#if !canShareFiles() && touch.current}
						<!-- A tablet over plain http gets the dialog, and its own long-press
						     menu on the preview still shares the image. -->
						<p class="mt-3 text-caption text-text-muted">{m.share_hold_hint()}</p>
					{/if}
				</div>
			{/if}
			<!-- Kept on both tabs, so a choice made on Link outlasts a look at the image. -->
			{@render panel(false)}
		</div>
	</BaseDialog>
{/if}
