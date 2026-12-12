<script lang="ts">
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import Info from '@lucide/svelte/icons/info';
	import { m } from '#lib/paraglide/messages.js';
	import { describe, type FieldCopy } from '#lib/validation/messages.js';
	import type { Problem } from '#lib/validation/rule.js';
	import Button from './Button.svelte';

	/**
	 * A field's problem as a speech bubble under it: why in bold, how muted,
	 * and a fix button when the fix is mechanical. `id` is what the field's
	 * `aria-describedby` points at. An `info` problem (a list is full) wears
	 * the plan stripe and icon instead of the destructive ones. The stripe is
	 * painted in the card's background, so its corners clip it cleanly. The
	 * card is as wide as its wrapper: its field, or a row's fields. Only the
	 * text stops at a reading measure.
	 */
	let {
		id,
		problem,
		arrow = '22px',
		copy,
		marked = false,
		name,
		field = name
	}: {
		id: string;
		problem: Problem;
		/** CSS `left` of the arrow, or `none` for a bubble that points at no one field. */
		arrow?: string;
		copy?: FieldCopy;
		/** The field marks its excess, so a length's how points at the marked part. */
		marked?: boolean;
		/**
		 * The field's name, leading the first line in bold, for a bubble that
		 * sits away from its field (a narrow row's, spanning the row). The
		 * lead is `data-bubble-name`, so a layout can hide it where the bubble
		 * stands under its own field.
		 */
		name?: string;
		/**
		 * The field's name for the fix button, which a screen reader may reach
		 * away from its field ("Servings: Enter 99"); `name` when not given.
		 */
		field?: string;
	} = $props();

	const text = $derived(describe(problem, copy, marked));
	const info = $derived(problem.severity === 'info');
</script>

<div
	{id}
	data-field-bubble
	data-severity={problem.severity}
	class={[
		'bubble relative flex items-start gap-2.5 rounded-md border border-popover-border bg-surface-elevated py-2.75 pr-3 pl-3.75 shadow-card motion-safe:animate-error-in',
		info ? '[--stripe:var(--color-plan-foreground)]' : '[--stripe:var(--color-destructive)]'
	]}
	data-arrow={arrow === 'none' ? 'none' : undefined}
	style:--arrow={arrow}
>
	{#if info}
		<Info class="mt-px size-4 shrink-0 text-plan-foreground" aria-hidden="true" />
	{:else}
		<CircleAlert class="mt-px size-4 shrink-0 text-destructive" aria-hidden="true" />
	{/if}
	<div class="max-w-prose min-w-0 flex-1 wrap-break-word">
		<p class="text-body-sm leading-snug font-bold text-balance text-text">
			{#if name}<span data-bubble-name>{m.validation_field_lead({ name })}</span>{/if}{text.why}
		</p>
		{#if text.how}
			<p class="mt-0.5 text-caption leading-snug text-balance text-text-muted">{text.how}</p>
		{/if}
		{#if problem.fix}
			<!-- In a bubble as narrow as a phone's row of two fields the label
			     may need two lines; the button grows with them, never spilling. -->
			<!-- eslint-disable-next-line design/button-geometry -- the fix label may wrap to two lines, so the button grows past the size's fixed height -->
			<Button
				size="sm"
				class="mt-2 h-auto min-h-11 max-w-full py-1.5 text-center leading-tight text-balance whitespace-normal! md:h-auto md:min-h-9"
				label={field ? m.validation_field_lead({ name: field }) + problem.fix.label : undefined}
				onclick={problem.fix.apply}>{problem.fix.label}</Button
			>
		{/if}
	</div>
</div>

<style>
	.bubble {
		background-image: linear-gradient(to right, var(--stripe) 4px, transparent 4px);
	}

	.bubble::before {
		content: '';
		position: absolute;
		top: -7px;
		left: var(--arrow);
		width: 12px;
		height: 12px;
		background: var(--color-surface-elevated);
		border-left: 1px solid var(--color-popover-border);
		border-top: 1px solid var(--color-popover-border);
		transform: rotate(45deg);
	}

	.bubble[data-arrow='none']::before {
		display: none;
	}
</style>
