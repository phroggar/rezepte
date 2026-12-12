<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Label } from 'bits-ui';
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { shownProblem } from '#lib/validation/check.js';
	import type { FieldCopy } from '#lib/validation/messages.js';
	import type { Problem, Rule } from '#lib/validation/rule.js';
	import FieldBubble from './FieldBubble.svelte';
	import LimitEdge from './LimitEdge.svelte';
	import RequiredMark, { requiredState } from './RequiredMark.svelte';

	let {
		id,
		label,
		rule,
		problem,
		copy,
		arrow,
		bubble = true,
		hint,
		prefix,
		suffix,
		aside,
		required = false,
		satisfied,
		floating = false,
		changed = false,
		value = $bindable(''),
		class: className = '',
		...rest
	}: {
		id: string;
		label: string;
		/**
		 * The field's schema rule (`rules.*` in `#lib/validation/fields`). A
		 * `maxLength` draws the fill line and count, and a value over it
		 * shows its bubble at once, whatever the form passes as `problem`.
		 */
		rule?: Rule;
		/** What the form shows on this field now (`FormValidation.problem`). */
		problem?: Problem | null;
		/** The field's own "how" line, where it knows a better fix. */
		copy?: FieldCopy;
		/** CSS `left` of the bubble's arrow (see `FieldBubble`). */
		arrow?: string;
		/**
		 * Draws the bubble under the field. A row of narrow fields passes
		 * false and renders one `FieldBubble` for the row itself, with the
		 * id `<id>-error` the field's `aria-describedby` points at.
		 */
		bubble?: boolean;
		/** Helper text below the field, hidden while an error takes its place. */
		hint?: string;
		/**
		 * Words rendered inside the field, left, before whatever is typed - the
		 * start of a sentence the value completes ("Adapted from …").
		 */
		prefix?: string;
		/**
		 * Unit rendered inside the field, right-aligned (e.g. "Min"). The
		 * field keeps 44px clear for it: a short unit at its 16px inset plus
		 * a breath, and not a pixel more - every one is taken from the value.
		 */
		suffix?: string;
		/** Small text or links at the end of the label's line ("set · remove"). */
		aside?: Snippet;
		/**
		 * Marks the field as one the form cannot be saved without: a star on
		 * the label and a stroke in the margin while it is empty, a check on
		 * the label once it is satisfied. Deliberately
		 * not the native attribute, which would have the browser stop the
		 * submit with its own bubble instead of the form's error on save.
		 */
		required?: boolean;
		/**
		 * Whether a required field holds what it needs, which turns its star
		 * into a check. Defaults to "not blank"; pass the form's own rule
		 * where a typed value can still be wrong (servings "0").
		 */
		satisfied?: boolean;
		/**
		 * The sign-in pages' field (AuthScene): the label sits inside it and
		 * floats up on focus or once it holds a value, and a field marked
		 * `aria-invalid` (a `problem`, or the attribute passed straight
		 * through for one message under several fields) has its outline
		 * traced in red. Its moves wait for `data-ready` on an ancestor, so
		 * whatever is focused or filled when the page opens is simply there.
		 */
		floating?: boolean;
		/** The value differs from the saved one: the box wears the changed frame (`data-changed`, app.css). */
		changed?: boolean;
		value?: string;
		class?: string;
	} & Omit<HTMLInputAttributes, 'id' | 'value' | 'class'> = $props();

	const shown = $derived(shownProblem(problem, rule, value));
	const invalid = $derived(shown?.severity === 'error');

	const status = $derived(requiredState(satisfied ?? value.trim() !== '', invalid));

	// Measured, not fixed: the prefix is a word in the reader's language,
	// "Nach" in one and "Adapted from" in another, and typed text must never
	// start underneath it.
	let prefixWidth = $state(0);

	// The floating field keeps its own soft ring (see the styles below).
	const classes = $derived(
		`${floating ? 'h-14.5 border-border pt-5.5 pb-1.5 outline-none' : `h-11 transition focus-visible:outline-2 focus-visible:outline-offset-2 ${invalid ? 'field-invalid focus-visible:outline-destructive' : 'border-border focus-visible:outline-primary'}`} block w-full rounded-md border bg-surface-elevated px-4 text-input text-text placeholder:text-text-muted ${invalid ? 'focus:border-destructive' : ''} ${suffix ? 'pr-11' : ''} ${className}`
	);

	// Prefix and suffix are part of what the field means ("30" is 30 minutes,
	// "Grandma's cookbook" is what it was adapted from), so they are described rather
	// than hidden from assistive tech.
	const describedBy = $derived(
		[
			prefix ? `${id}-prefix` : null,
			shown ? `${id}-error` : hint ? `${id}-hint` : null,
			suffix ? `${id}-suffix` : null
		]
			.filter(Boolean)
			.join(' ') || undefined
	);
</script>

<div class={['space-y-1.5', { floating }]}>
	<!-- The star stands beside the label, not inside it: the label's text is
	     what `getByLabel`, password managers and autofill match the field
	     by, and "Password *" is not the field's name. -->
	{#snippet name()}
		<Label.Root for={id}>{label}</Label.Root>
		{#if required}
			<RequiredMark state={status} />
		{/if}
	{/snippet}
	{#if !floating}
		<div class="flex items-baseline gap-1 text-caption font-semibold">
			{@render name()}
			{#if aside}
				<span class="ml-auto font-normal text-text-muted">{@render aside()}</span>
			{/if}
		</div>
	{/if}
	<!-- Wraps only the field, so an absolutely positioned suffix lines up
	     with it regardless of the label above or the error below. -->
	<!-- A counted field keeps the room its count hangs into below the
	     edge (app.css), so a tight row or the next line never runs under it. -->
	<div class="relative" data-limit-box data-changed={changed || undefined}>
		<input
			{id}
			bind:value
			aria-invalid={invalid ? 'true' : undefined}
			aria-required={required ? 'true' : undefined}
			aria-describedby={describedBy}
			class={classes}
			style:padding-left={prefix ? `calc(${prefixWidth}px + 1.5rem)` : undefined}
			placeholder={floating ? ' ' : undefined}
			{...rest}
		/>
		{#if floating}
			<!-- After the field, so its focus and its value can move it. The
			     label stays the field's real `<label for>`: it is what
			     `getByLabel`, password managers and autofill go by. -->
			<span
				data-float-label
				class="pointer-events-none absolute top-4.5 left-4.25 flex origin-top-left items-baseline gap-1 text-body text-text-muted"
			>
				{@render name()}
			</span>
			<!-- The outline drawn from the top-left corner round on an error;
			     it lies on the field's own border, which turns red as it closes. -->
			<svg
				aria-hidden="true"
				class="pointer-events-none absolute inset-[0.75px] size-[calc(100%-1.5px)] overflow-visible"
			>
				<rect width="100%" height="100%" pathLength="100" />
			</svg>
		{/if}
		{#if required}
			<!--
				A pencil tick in the margin, the way a cook marks the line still to
				do. It says one thing - this still needs filling - so it leaves
				once the field is satisfied (the star beside the label turns
				into a check then, which says it), and also once a save has failed:
				the red border and message say it louder then, and a third red
				mark would only shout. It sits outside the field, so it needs
				free space on the left; the containers that hold required fields
				all have at least 24px of padding there.
			-->
			<span
				aria-hidden="true"
				data-required-stroke
				data-state={status}
				class="pointer-events-none absolute inset-y-2 -left-2.5 w-0.75 rounded-pill bg-primary transition-opacity motion-reduce:transition-none {status ===
				'empty'
					? 'opacity-100'
					: 'opacity-0'}"
			></span>
		{/if}
		{#if prefix}
			<span
				id="{id}-prefix"
				bind:offsetWidth={prefixWidth}
				class="pointer-events-none absolute inset-y-0 left-4 flex items-center font-display text-body-sm text-text-muted italic"
				>{prefix}</span
			>
		{/if}
		{#if suffix}
			<span
				id="{id}-suffix"
				class="pointer-events-none absolute inset-y-0 right-4 flex items-center text-caption text-text-muted"
			>
				{suffix}
			</span>
		{/if}
		{#if rule?.maxLength !== undefined}
			<LimitEdge {value} {rule} {id} />
		{/if}
	</div>
	<!-- The bubble keeps room above it for its arrow. -->
	{#if shown}
		{#if bubble}
			<div class="pt-2">
				<FieldBubble id="{id}-error" problem={shown} field={label} {arrow} {copy} />
			</div>
		{/if}
	{:else if hint}
		<p id="{id}-hint" class="min-w-0 text-micro text-text-muted">{hint}</p>
	{/if}
</div>

<style>
	/* The floating field. A value the browser filled in itself matches no
	   `:placeholder-shown`, so autofill is asked on its own: one unsupported
	   pseudo-class in a list would drop the whole rule. */
	.floating input:focus ~ [data-float-label],
	.floating input:not(:placeholder-shown) ~ [data-float-label] {
		translate: 0 -10px;
		scale: 0.78;
		font-weight: 600;
	}

	.floating input:-webkit-autofill ~ [data-float-label] {
		translate: 0 -10px;
		scale: 0.78;
		font-weight: 600;
	}

	.floating input:focus {
		box-shadow: 0 0 0 4px color-mix(in oklab, var(--color-primary) 14%, transparent);
	}

	.floating input:focus ~ [data-float-label] {
		color: var(--color-primary);
	}

	.floating rect {
		rx: calc(var(--radius-md) - 0.75px);
		fill: none;
		stroke: var(--color-destructive);
		stroke-width: 1.5px;
		/* One dash the path's length, then a gap longer than it: with a gap
		   of exactly 100 the next dash starts right where the closed path
		   ends, and pathLength's rounding lets a sliver of it show at the
		   top-left start on high-density screens, red on a field at rest. */
		stroke-dasharray: 100 101;
		stroke-dashoffset: 100;
	}

	/* A wrong field is red all through: the traced outline, then its border,
	   and refocused its ring and its label too. */
	.floating:has(input[aria-invalid='true']) rect {
		stroke-dashoffset: 0;
	}

	.floating input[aria-invalid='true'] {
		border-color: var(--color-destructive);
	}

	.floating input[aria-invalid='true']:focus {
		box-shadow: 0 0 0 4px color-mix(in oklab, var(--color-destructive) 14%, transparent);
	}

	.floating input[aria-invalid='true']:focus ~ [data-float-label] {
		color: var(--color-destructive);
	}

	/* Only the way in moves (and only once the page is ready): the trace
	   runs 320ms, the border turns as it closes, and a second wrong field
	   follows 60ms later. Typing takes the error away at once. */
	@media (prefers-reduced-motion: no-preference) {
		:global([data-ready]) .floating [data-float-label] {
			transition:
				translate 300ms var(--ease-spring),
				scale 300ms var(--ease-spring),
				color 160ms;
		}

		:global([data-ready]) .floating input {
			transition:
				border-color 160ms,
				box-shadow 220ms var(--ease-glide);
		}

		:global([data-ready]) .floating:has(input[aria-invalid='true']) rect {
			transition: stroke-dashoffset 320ms cubic-bezier(0.5, 0, 0.3, 1);
		}

		:global([data-ready]) .floating input[aria-invalid='true'] {
			transition:
				border-color 0ms 320ms,
				box-shadow 220ms var(--ease-glide);
		}

		:global([data-ready] .floating) ~ .floating:has(input[aria-invalid='true']) rect {
			transition-delay: 60ms;
		}

		:global([data-ready] .floating) ~ .floating input[aria-invalid='true'] {
			transition-delay: 380ms, 0ms;
		}
	}
</style>
