<script lang="ts" module>
	/**
	 * A focus the member did not tap for: field `id` takes it for a fine
	 * pointer. On a touch screen the keyboard would rise and cover the sheet,
	 * so `instead`, else the field's dialog, takes it, and a tap the field.
	 * True when the field took it.
	 */
	export function focusFieldOrDialog(id: string, instead?: HTMLElement | null): boolean {
		const field = document.getElementById(id);
		if (!matchMedia('(pointer: coarse)').matches) {
			field?.focus();
			return !!field;
		}
		(instead ?? field?.closest<HTMLElement>('[role=dialog]'))?.focus();
		return false;
	}

	/**
	 * For the sheet's `onOpenAutoFocus`: the sheet would focus its handle,
	 * its first control, while the field is what someone opens it for; the
	 * dialog reaches the field on its own. `touch: false` (the AI's inputs)
	 * opens a touch screen's dialog without the keyboard (`focusFieldOrDialog`).
	 */
	export function focusField(id: string, { touch = true } = {}) {
		return (event: Event) => {
			event.preventDefault();
			if (touch) document.getElementById(id)?.focus();
			else focusFieldOrDialog(id);
		};
	}
</script>

<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import Info from '@lucide/svelte/icons/info';
	import Mic from '@lucide/svelte/icons/mic';
	import { Dialog } from 'bits-ui';
	import type { Attachment } from 'svelte/attachments';
	import IconButton from '#lib/components/ui/IconButton.svelte';
	import type { Component, Snippet } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { MediaQuery } from 'svelte/reactivity';
	import { prefersReducedMotion } from 'svelte/motion';
	import { slide } from 'svelte/transition';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import AiInstruction from '#lib/components/import/AiInstruction.svelte';
	import type { AiText } from '#lib/components/import/ai-text.svelte.js';
	import AiPlace from '#lib/components/scan/AiPlace.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import { privacyLine } from '#lib/components/scan/PrivacyNote.svelte';
	import Switch from '#lib/components/ui/Switch.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import Button from '#lib/components/ui/Button.svelte';
	import DialogActions from '#lib/components/ui/DialogActions.svelte';
	import ExcessTwin from '#lib/components/ui/ExcessTwin.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import LimitEdge from '#lib/components/ui/LimitEdge.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import { narrow } from '#lib/ui/narrow.js';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';
	import { excessStart, shownProblem } from '#lib/validation/check.js';
	import type { FieldCopy } from '#lib/validation/messages.js';
	import type { Problem, Rule } from '#lib/validation/rule.js';

	// The paste form both imports share, the recipe's and the shopping
	// list's, inside a `ResponsiveDialog`: the title, a refusal in place of
	// the lead, the dashed field and the submit row, and the AI's part of a
	// text import: the switch in the field's foot, the submit that turns into
	// "Write recipe" or "Write list", and under the field the
	// instruction for another AI or, with the switch on, a tip. In the phone's sheet
	// the body scrolls and the row stays at its foot; in the dialog the
	// caller places the row (`children`'s second snippet).
	let {
		value = $bindable(''),
		onsubmit,
		title,
		lead,
		quietLead = false,
		error,
		notice = null,
		rule,
		problem,
		copy,
		fieldId,
		fieldLabel,
		placeholder,
		rows,
		disabled,
		cancelLabel,
		oncancel,
		submitLabel,
		canSubmit,
		busy = false,
		actions = true,
		back,
		note,
		kind,
		submitIcon = Sparkles,
		aiSubmitLabel,
		ai,
		children
	}: {
		value?: string;
		onsubmit: (event: SubmitEvent) => void;
		title: string;
		lead: string;
		/**
		 * The lead for screen readers only: on a phone (`true`), the scan's
		 * pages, where the add tile says the same and the choice needs the
		 * room; everywhere (`'always'`), where what follows says it (the
		 * import's duplicate notice). An `error` hides it too. It stays in the
		 * page, so the dialog's description never points at nothing.
		 */
		quietLead?: boolean | 'always';
		/** Shown in place of the lead. */
		error: string | null;
		/**
		 * A calm notice in place of the lead, not a failure: nothing is lost
		 * and the field already holds the way on (a link without recipe data).
		 */
		notice?: { title: string; text: string } | null;
		/** The field's schema rule: a `maxLength` draws its line and count. */
		rule?: Rule;
		/** What the field shows: a refusal of the paste, as a bubble under it. */
		problem?: Problem | null;
		/** The field's own "how" line. */
		copy?: FieldCopy;
		fieldId: string;
		fieldLabel: string;
		placeholder: string;
		rows: number;
		disabled: boolean;
		cancelLabel: string;
		oncancel: () => void;
		/** Without one the row holds only Cancel. */
		submitLabel?: string;
		canSubmit: boolean;
		busy?: boolean;
		/** False hides the submit row (the recipe import's duplicate notice has its own). */
		actions?: boolean;
		/** A back arrow before the title (the scan's pages, back to the picker). */
		back?: { label: string; onclick: () => void };
		/** A line above the phone sheet's submit (where a scan's data goes). */
		note?: Snippet;
		/**
		 * What the text becomes: picks the AI's copy and the instruction.
		 * `list-add` is more items for a list, which a preview shows first:
		 * its switch reads the text and its tip is for dictating.
		 * `refine` is a note for the AI on the open recipe: always the AI, so
		 * its row names it with no switch, and the tip is for dictating.
		 */
		kind: 'recipe' | 'list' | 'list-add' | 'refine';
		/** The AI submit's icon (a retry's arrow). */
		submitIcon?: Component<{ class?: string; 'aria-hidden'?: 'true' }>;
		/** The AI submit's label in place of the kind's (an answer kept for the same text). */
		aiSubmitLabel?: string;
		/** The AI's choice for the text; without it, or without its model, no AI shows. */
		ai?: Pick<AiText, 'model' | 'on' | 'offered' | 'hand'>;
		/**
		 * Everything below the lead, given the field, the dialog's submit row
		 * and the instruction for another AI (or the tip) for under the field.
		 */
		children: Snippet<[field: Snippet, row: Snippet<[bare?: boolean]>, help: Snippet]>;
	} = $props();

	const sheet = $derived(narrow.current);
	// The dictation tips name the keyboard's microphone only where there is one.
	const coarse = new MediaQuery('pointer: coarse');
	// On a phone the switch's 44px hit takes the text area's last 4px of
	// foot padding, handed to its row: no hit lies on the text area and
	// nothing moves.
	const lift = $derived(sheet && !!ai?.model);
	const foot = $derived(lift ? 'pb-0.5' : 'pb-1.5');
	const SubmitIcon = $derived(submitIcon);
	const DURATION = $derived(prefersReducedMotion.current ? 0 : 180);
	const shown = $derived(shownProblem(problem, rule, value));
	const invalid = $derived(shown?.severity === 'error');
	const marked = $derived(excessStart(value, rule) !== null);
	let area = $state<HTMLTextAreaElement>();

	/** Text runs on below the scroller's foot: the fades over the pinned foot show. */
	let below = $state(false);
	/** Watches the scroller around `node` (the sheet's body, the dialog's) for `below`. */
	const watchBelow: Attachment<HTMLElement> = (node) => {
		const scroller = node.closest<HTMLElement>('.overflow-y-auto');
		if (!scroller) return;
		const measure = () =>
			(below = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1);
		measure();
		scroller.addEventListener('scroll', measure, { passive: true });
		const observer = new ResizeObserver(measure);
		observer.observe(scroller);
		for (const child of scroller.children) observer.observe(child);
		return () => {
			scroller.removeEventListener('scroll', measure);
			observer.disconnect();
		};
	};
	const fade = $derived(
		`pointer-events-none transition-opacity motion-reduce:transition-none ${below ? 'opacity-100' : 'opacity-0'}`
	);

	function showProblem() {
		document
			.getElementById(`${fieldId}-error`)
			?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
	}
	const copyAi = $derived(
		kind === 'recipe'
			? {
					switch: m.import_ai_switch(),
					submit: m.import_ai(),
					tipTitle: m.import_ai_tip_title(),
					tip: m.import_ai_tip()
				}
			: kind === 'list'
				? {
						switch: m.list_import_ai_switch(),
						submit: m.list_import_ai(),
						tipTitle: m.import_ai_tip_title(),
						tip: m.list_import_ai_tip()
					}
				: kind === 'refine'
					? {
							switch: m.refine_entry(),
							submit: submitLabel ?? '',
							tipTitle: m.import_ai_tip_title(),
							tip: coarse.current ? m.refine_input_tip() : m.refine_input_tip_mouse()
						}
					: {
							switch: m.list_add_ai_switch(),
							submit: m.list_add_ai_submit(),
							tipTitle: m.import_ai_tip_title(),
							tip: coarse.current ? m.list_add_tip() : m.list_add_tip_mouse()
						}
	);
</script>

<!-- The AI's switch in the field's foot, where the text goes beside it. -->
{#snippet aiSwitch(model: { local: boolean })}
	{@const on = !!ai?.on}
	<div class="flex min-h-9 items-center gap-2 text-caption">
		<!-- A refine is always the AI, which its title says: only where it runs. -->
		{#if kind !== 'refine'}
			<Switch
				ai
				checked={on}
				label={copyAi.switch}
				disabled={!ai?.offered || disabled}
				onchange={(next) => {
					if (ai) ai.hand = next;
				}}
			/>
			<span
				aria-hidden="true"
				class="flex items-center gap-1.5 font-semibold transition-colors {on
					? 'text-text'
					: 'text-text-muted'}"
			>
				<AiSparkle class="size-3.5 {on ? '' : 'opacity-50 grayscale'}" />{copyAi.switch}
			</span>
		{/if}
		<!-- Only while the AI gets the text: off, it stays home, and says nothing. -->
		{#if on}
			<AiPlace
				local={model.local}
				said={privacyLine({ mode: 'text', model }, true)}
				class="ms-auto text-text-muted"
			/>
		{/if}
	</div>
{/snippet}

<!-- Another AI's instruction, or with the switch on a tip for writing to
     this one: both in one cell, the taller one's height, so the switch
     swaps them in place; the tip sits at the cell's top, its title where
     the card's starts. The list's add and a refine, on by default, take the
     tip's height instead of keeping room for the instruction. Without a
     model the instruction stays. -->
{#snippet help()}
	<div class="grid">
		<div
			class="transition-[opacity,visibility] duration-200 [grid-area:1/1] motion-reduce:transition-none {ai?.on
				? kind === 'list-add' || kind === 'refine'
					? 'hidden'
					: 'invisible opacity-0'
				: ''}"
		>
			<AiInstruction kind={kind === 'recipe' ? 'recipe' : 'list'} />
		</div>
		{#if ai?.model}
			<div
				data-ai-tip
				class="self-start rounded-md bg-surface px-3.5 py-3 transition-[opacity,visibility] duration-200 [grid-area:1/1] motion-reduce:transition-none md:bg-background {ai.on
					? ''
					: 'invisible opacity-0'}"
			>
				<p class="flex items-center gap-1.5 text-body-sm font-semibold text-text">
					{#if kind === 'list-add' || kind === 'refine'}
						<Mic class="size-4 text-primary" aria-hidden="true" />
					{:else}
						<AiSparkle class="size-4" />
					{/if}{copyAi.tipTitle}
				</p>
				<p class="mt-1 text-caption text-text-muted">{copyAi.tip}</p>
			</div>
		{/if}
	</div>
{/snippet}

{#snippet field()}
	<label for={fieldId} class="sr-only">{fieldLabel}</label>
	<!-- Dashed like a drop area from md, where a link dragged from the
	     browser lands in it; solid on a phone, where nothing is dragged.
	     In the sheet, text makes it grow with its lines instead of scrolling
	     inside the sheet's scrolling body: two scrollers in one another move
	     whichever the finger lands on. Empty, it is as tall as its rows. In
	     the dialog it scrolls inside an inset, as `Textarea`: the thumb clear
	     of the corners and ending above the count, faded where text runs
	     out of sight. A word longer than the line (a pasted link) breaks
	     anywhere: `field-sizing` would otherwise widen the sheet to fit it. -->
	<div
		data-limit-box
		style:--limit-border="2px"
		style:--fade-top="4px"
		style:--fade-bottom="12px"
		class={[
			'scroll-fades relative mt-4 rounded-md border-2 border-solid bg-surface-elevated pt-1 pr-1 pb-3 transition md:border-dashed',
			invalid
				? 'border-destructive shadow-[0_0_0_3px_var(--color-destructive-soft)]'
				: 'border-handle has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-primary'
		]}
	>
		<div class="relative">
			<ExcessTwin
				{value}
				{rule}
				{area}
				class="pt-2 pr-2.5 {foot} pl-3.5 text-input wrap-anywhere"
			/>
			<textarea
				id={fieldId}
				bind:this={area}
				bind:value
				{@attach scrollFades(() => value)}
				{rows}
				{placeholder}
				{disabled}
				aria-invalid={invalid ? 'true' : undefined}
				aria-describedby={shown ? `${fieldId}-error` : undefined}
				style:min-height={sheet && value
					? `min(calc(${rows}lh + ${lift ? '0.625rem' : '0.875rem'}), 30svh)`
					: undefined}
				style:max-height={sheet && !value ? '30svh' : undefined}
				class="{sheet && value
					? 'field-sizing-content resize-none'
					: 'resize-y'} relative block w-full [scrollbar-gutter:stable] bg-transparent pt-2 pr-2.5 {foot} pl-3.5 text-input wrap-anywhere outline-none placeholder:text-text-muted disabled:opacity-60"
			></textarea>
		</div>
		{#if ai?.model}
			<div class={['pr-2 pl-3.5', lift && 'pt-1']}>{@render aiSwitch(ai.model)}</div>
		{/if}
		{#if rule}
			<LimitEdge {value} {rule} id={fieldId} />
		{/if}
	</div>
	{#if shown}
		<div class="pt-2">
			<FieldBubble id="{fieldId}-error" problem={shown} field={fieldLabel} {copy} {marked} />
		</div>
	{/if}
{/snippet}

<!-- Cancel before the submit, in the sheet too: the handle is no visible
     way out. In a dialog the foot sits under a hairline, as every form
     dialog's does, pinned to the scroller's foot (`row`) as
     `ResponsiveDialog`'s footer is: a card or pages taller than the window
     scroll under it. -->
{#snippet buttons()}
	<!-- In the sheet a field grown past the screen takes its bubble along,
	     so the foot says what is wrong and "Show" scrolls to it. -->
	<DialogActions
		problems={sheet ? { count: invalid ? 1 : 0, onnext: showProblem, secondary: true } : undefined}
	>
		<Button variant="cancel" onclick={oncancel}>{cancelLabel}</Button>
		{#if submitLabel && ai?.model}
			<!-- Flat as every control: the AI's glow marks the work (the quote,
			     the stage), never the button that starts it. -->
			<Button type="submit" {busy} disabled={!canSubmit}>
				<span class="grid justify-items-center">
					<span class="flex items-center gap-2 [grid-area:1/1] {ai.on ? '' : 'invisible'}">
						<SubmitIcon class="size-4" aria-hidden="true" />{aiSubmitLabel ?? copyAi.submit}
					</span>
					<span class="[grid-area:1/1] {ai.on ? 'invisible' : ''}">{submitLabel}</span>
				</span>
			</Button>
		{:else if submitLabel}
			<Button type="submit" {busy} disabled={!canSubmit}>
				{submitLabel}
			</Button>
		{/if}
	</DialogActions>
{/snippet}

<!-- As wide as the dialog, under a hairline edge to edge, as
     `ResponsiveDialog`'s footer is, so nothing scrolled under it peeks out
     at its sides. `bare` (the photo side's column beside the pages) has no
     line and no inset: the buttons end on the pages' bottom edge. -->
{#snippet row(bare = false)}
	{#if !sheet && actions}
		<div
			class="sticky -bottom-(--dialog-pad) z-10 mt-4 -mb-(--dialog-pad) bg-surface {bare
				? 'pb-(--dialog-pad)'
				: '-mx-7 border-t border-border px-7 pt-5 pb-2'} [@media(max-height:32rem)]:static [@media(max-height:32rem)]:mb-0"
		>
			<div
				aria-hidden="true"
				class="absolute inset-x-0 bottom-full h-6 bg-linear-to-b from-transparent to-surface {fade}"
			></div>
			{@render buttons()}
		</div>
	{/if}
{/snippet}

<form {onsubmit} class={sheet ? 'flex min-h-0 flex-1 flex-col' : ''}>
	<div
		data-sheet-body={sheet || undefined}
		class={sheet ? 'min-h-0 flex-1 overflow-y-auto px-5 pb-4' : ''}
	>
		<div class="flex items-center gap-1">
			{#if back}
				<IconButton
					variant="bare"
					id="scan-back"
					label={back.label}
					onclick={back.onclick}
					class="-ml-2"
				>
					<ChevronLeft class="size-5" aria-hidden="true" />
				</IconButton>
			{/if}
			<Dialog.Title class="font-display text-heading font-medium">{title}</Dialog.Title>
		</div>
		<!-- A notice is still an alert: it appears with its text, which a
		     status region would not announce. It only looks calm, as every
		     AI's notice does. -->
		{#if notice}
			<div in:slide={{ duration: DURATION, easing: cubicOut }} role="alert" class="mt-3">
				<Notice icon={Info} title={notice.title} text={notice.text} />
			</div>
		{:else if error}
			<p
				in:slide={{ duration: DURATION, easing: cubicOut }}
				role="alert"
				class="mt-3 rounded-md bg-destructive-soft px-3 py-2.5 text-body-sm text-destructive"
			>
				{error}
			</p>
		{/if}
		<Dialog.Description
			class="mt-1 text-body-sm text-pretty text-text-muted {error ||
			notice ||
			quietLead === 'always'
				? 'sr-only'
				: quietLead
					? 'max-md:sr-only'
					: ''}">{lead}</Dialog.Description
		>
		{@render children(field, row, help)}
		<!-- What runs on under the foot fades out instead of being cut mid-line.
		     In the dialog a strip also covers the scroller's bottom padding, so
		     a column beside a pinned row (the photo side's pages) ends clear of
		     the rounded edge; the row lies over it. -->
		{#if sheet}
			<div
				aria-hidden="true"
				{@attach watchBelow}
				class="sticky -bottom-4 -mt-10 h-10 bg-linear-to-b from-transparent to-background {fade}"
			></div>
		{:else}
			<div
				aria-hidden="true"
				{@attach watchBelow}
				class="pointer-events-none sticky -bottom-(--dialog-pad) -mx-7 -mb-(--dialog-pad) h-(--dialog-pad) bg-surface [@media(max-height:32rem)]:hidden"
			>
				<div
					class="absolute inset-x-0 bottom-full h-6 bg-linear-to-b from-transparent to-surface {fade}"
				></div>
			</div>
		{/if}
	</div>
	{#if sheet && actions && submitLabel}
		<div class="shrink-0 border-t border-border px-5 pt-5 pb-5">
			{#if note}<div class="mb-2.5">{@render note()}</div>{/if}
			{@render buttons()}
		</div>
	{/if}
</form>
