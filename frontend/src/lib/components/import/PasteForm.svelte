<script lang="ts" module>
	/**
	 * For the sheet's `onOpenAutoFocus`: the sheet would focus its handle,
	 * its first control, while the field is what someone opens it for; the
	 * dialog reaches the field on its own.
	 */
	export function focusField(id: string) {
		return (event: Event) => {
			event.preventDefault();
			document.getElementById(id)?.focus();
		};
	}
</script>

<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import { Dialog } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { cubicOut } from 'svelte/easing';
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
	import { narrow } from '#lib/ui/narrow.js';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';
	import { excessStart, shownProblem } from '#lib/validation/check.js';
	import type { FieldCopy } from '#lib/validation/messages.js';
	import type { Problem, Rule } from '#lib/validation/rule.js';

	// The paste form both imports share, the recipe's and the shopping
	// list's, inside a `ResponsiveDialog`: the title, a refusal in place of
	// the lead, the dashed field and the submit row, and the AI's part of a
	// text import: the switch in the field's foot, the submit that turns into
	// "Recipe with AI" or "List with AI", and under the field the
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
		notice = false,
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
		ai,
		children
	}: {
		value?: string;
		onsubmit: (event: SubmitEvent) => void;
		title: string;
		lead: string;
		/**
		 * On a phone the lead is for screen readers only: the scan's pages,
		 * where the add tile says the same and the choice needs the room.
		 */
		quietLead?: boolean;
		/** Shown in place of the lead. */
		error: string | null;
		/**
		 * The `error` is a calm notice, not a failure: nothing is lost and the
		 * field already holds the way on (a page's text in place of its recipe).
		 */
		notice?: boolean;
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
		/** What the text becomes: picks the AI's copy and the instruction. */
		kind: 'recipe' | 'list';
		/** The AI's choice for the text; without it, or without its model, no AI shows. */
		ai?: Pick<AiText, 'model' | 'on' | 'offered' | 'hand'>;
		/**
		 * Everything below the lead, given the field, the dialog's submit row
		 * and the instruction for another AI (or the tip) for under the field.
		 */
		children: Snippet<[field: Snippet, row: Snippet, help: Snippet]>;
	} = $props();

	const sheet = $derived(narrow.current);
	const DURATION = $derived(prefersReducedMotion.current ? 0 : 180);
	const shown = $derived(shownProblem(problem, rule, value));
	const invalid = $derived(shown?.severity === 'error');
	const marked = $derived(excessStart(value, rule) !== null);
	let area = $state<HTMLTextAreaElement>();
	const copyAi = $derived(
		kind === 'recipe'
			? { switch: m.import_ai_switch(), submit: m.import_ai(), tip: m.import_ai_tip() }
			: {
					switch: m.list_import_ai_switch(),
					submit: m.list_import_ai(),
					tip: m.list_import_ai_tip()
				}
	);
</script>

<!-- The AI's switch in the field's foot, where the text goes beside it. -->
{#snippet aiSwitch(model: { local: boolean })}
	{@const on = !!ai?.on}
	<div class="flex min-h-9 items-center gap-2 text-caption">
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
		<AiPlace
			local={model.local}
			said={privacyLine({ mode: 'text', model }, true)}
			class="ms-auto text-text-muted"
		/>
	</div>
{/snippet}

<!-- Another AI's instruction, or with the switch on a tip for writing to
     this one: both in one cell, the taller one's height, so the switch
     swaps them in place. Without a model the instruction stays. -->
{#snippet help()}
	<div class="grid">
		<div
			class="transition-[opacity,visibility] duration-200 [grid-area:1/1] motion-reduce:transition-none {ai?.on
				? 'invisible opacity-0'
				: ''}"
		>
			<AiInstruction {kind} />
		</div>
		{#if ai?.model}
			<div
				data-ai-tip
				class="flex flex-col justify-center rounded-md bg-surface px-3.5 py-3 transition-[opacity,visibility] duration-200 [grid-area:1/1] motion-reduce:transition-none md:bg-background {ai.on
					? ''
					: 'invisible opacity-0'}"
			>
				<p class="flex items-center gap-1.5 text-body-sm font-semibold text-text">
					<AiSparkle class="size-4" />{m.import_ai_tip_title()}
				</p>
				<p class="mt-1 text-caption text-text-muted">{copyAi.tip}</p>
			</div>
		{/if}
	</div>
{/snippet}

{#snippet field()}
	<label for={fieldId} class="sr-only">{fieldLabel}</label>
	<!-- Dashed like a drop area: a link dragged from the browser lands in it.
	     In the sheet, text makes it grow with its lines instead of scrolling
	     inside the sheet's scrolling body: two scrollers in one another move
	     whichever the finger lands on. Empty, it is as tall as its rows. In
	     the dialog it scrolls inside an inset, as `Textarea`: the thumb clear
	     of the corners and ending above the count, faded where text runs
	     out of sight. -->
	<div
		data-limit-box
		style:--limit-border="2px"
		style:--fade-top="4px"
		style:--fade-bottom="12px"
		class={[
			'scroll-fades relative mt-4 rounded-md border-2 border-dashed bg-surface-elevated pt-1 pr-1 pb-3 transition',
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
				class="pt-2 pr-2.5 pb-1.5 pl-3.5 text-input wrap-break-word"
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
				style:min-height={sheet && value ? `min(calc(${rows}lh + 0.875rem), 30svh)` : undefined}
				style:max-height={sheet && !value ? '30svh' : undefined}
				class="{sheet && value
					? 'field-sizing-content resize-none'
					: 'resize-y'} relative block w-full [scrollbar-gutter:stable] bg-transparent pt-2 pr-2.5 pb-1.5 pl-3.5 text-input outline-none disabled:opacity-60"
			></textarea>
		</div>
		{#if ai?.model}
			<div class="pr-2 pl-3.5">{@render aiSwitch(ai.model)}</div>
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

<!-- On a phone the sheet's handle closes it, so the submit stands alone and
     spans the sheet. In a dialog the foot sits under a hairline, as every
     form dialog's does. -->
{#snippet buttons()}
	<DialogActions class={sheet ? '' : 'mt-4 border-t border-border pt-3.5'}>
		<Button variant="cancel" onclick={oncancel} class="max-md:hidden">{cancelLabel}</Button>
		{#if submitLabel && ai?.model}
			<!-- The AI's rainbow glow around the one submit, as on the capsule and
			     the other AI actions; its 2px rim lies outside the button, so on or
			     off the button keeps its place. -->
			<span
				class="-m-0.5 flex rounded-pill p-0.5 max-md:w-[calc(100%+4px)] {ai.on && canSubmit
					? 'ai-glow [--ai-halo-blur:10px] [--ai-halo-inset:0]'
					: ''}"
			>
				<Button type="submit" {busy} disabled={!canSubmit} class="max-md:w-full">
					<span class="grid justify-items-center">
						<span class="flex items-center gap-2 [grid-area:1/1] {ai.on ? '' : 'invisible'}">
							<Sparkles class="size-4" aria-hidden="true" />{copyAi.submit}
						</span>
						<span class="[grid-area:1/1] {ai.on ? 'invisible' : ''}">{submitLabel}</span>
					</span>
				</Button>
			</span>
		{:else if submitLabel}
			<Button type="submit" {busy} disabled={!canSubmit} class="max-md:w-full">
				{submitLabel}
			</Button>
		{/if}
	</DialogActions>
{/snippet}

{#snippet row()}
	{#if !sheet && actions}{@render buttons()}{/if}
{/snippet}

<form {onsubmit} class={sheet ? 'flex min-h-0 flex-1 flex-col' : ''}>
	<div
		data-sheet-body={sheet || undefined}
		class={sheet ? 'min-h-0 flex-1 overflow-y-auto px-5 pb-4' : ''}
	>
		<div class="flex items-center gap-1">
			{#if back}
				<button
					id="scan-back"
					type="button"
					aria-label={back.label}
					onclick={back.onclick}
					class="relative -ml-2 grid size-9 shrink-0 place-items-center rounded-full text-text before:absolute before:-inset-1 hover:bg-background focus-visible:outline-2 focus-visible:outline-primary"
				>
					<ChevronLeft class="size-5" aria-hidden="true" />
				</button>
			{/if}
			<Dialog.Title class="font-display text-heading font-medium">{title}</Dialog.Title>
		</div>
		{#if error}
			<!-- A notice is still an alert: it appears with its text, which a
			     status region would not announce. It only looks calm, in the
			     accent's sand like the scan's waiting line. -->
			<p
				in:slide={{ duration: DURATION, easing: cubicOut }}
				role="alert"
				class="mt-3 rounded-md px-3 py-2.5 text-body-sm {notice
					? 'bg-accent text-accent-foreground'
					: 'bg-destructive-soft text-destructive'}"
			>
				{error}
			</p>
		{:else}
			<Dialog.Description
				class="mt-1 text-body-sm text-text-muted {quietLead ? 'max-md:sr-only' : ''}"
				>{lead}</Dialog.Description
			>
		{/if}
		{@render children(field, row, help)}
	</div>
	{#if sheet && actions && submitLabel}
		<div class="shrink-0 border-t border-border px-5 pt-3 pb-5">
			{#if note}<div class="mb-2.5">{@render note()}</div>{/if}
			{@render buttons()}
		</div>
	{/if}
</form>
