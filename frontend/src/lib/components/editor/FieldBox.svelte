<script lang="ts" module>
	/**
	 * A field's input inside its `FieldBox`, the review's edit row's too.
	 * Values in the text color; a note's muted: a remark beside the ingredient,
	 * not part of it. A value longer than its field ends in an ellipsis while
	 * the field is not focused, rather than mid-glyph.
	 */
	export const fieldControl = (tone = 'text-text') =>
		`h-10 w-full min-w-0 truncate bg-transparent px-3.25 text-input ${tone} outline-none @xl:h-9 @xl:px-2.75`;
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLFieldsetAttributes } from 'svelte/elements';

	let {
		for: forId,
		label,
		filled,
		error = false,
		class: className = '',
		children,
		...rest
	}: Omit<HTMLFieldsetAttributes, 'class' | 'children'> & {
		/** The id of the field inside, which the label names. */
		for: string;
		label: string;
		/** The field holds a value, so its label floats in the border. */
		filled: boolean;
		error?: boolean;
		/** Placement: grid cells, a counted box's margin. */
		class?: string;
		children: Snippet;
	} = $props();

	/*
	 * The ingredient row's field box, which the review's edit row shares. A
	 * <fieldset> (role none) whose <legend> holds the <label>: the browser
	 * cuts the legend's gap into the top border, so the card or a dragged copy
	 * shows through with no background to match. The content moves up by the
	 * legend's lower 6px to keep the field 44px tall.
	 *
	 * Focused the line doubles and tints with the label; in error it takes
	 * `Input`'s 1.5px destructive line and halo, the legend's upper half
	 * painted in the ground (`--limit-ring`) so the halo gaps around the label
	 * as the line does. The padding each gives up keeps the value in place. A
	 * field in error stays destructive while focused, as `Input` does. No
	 * placeholders: an empty field shows only its floating label (see the
	 * style block). In an `@xl` container (one line) the legend is `sr-only`,
	 * which drops it from the border and leaves the label to name the field;
	 * a column header names it for the eye.
	 */
	const box = $derived(
		`field relative min-w-0 rounded-md border bg-surface-elevated transition motion-reduce:transition-none *:not-[legend]:-mt-1.5 @xl:*:not-[legend]:mt-0 ${error ? 'field-invalid p-[0.5px] text-destructive [--limit-border:1.5px] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-destructive' : 'group/field border-border p-px text-field-label [--limit-border:1px] focus-within:border-2 focus-within:border-primary focus-within:p-0 focus-within:text-primary focus-within:[--limit-border:2px]'}`
	);
	const legend = $derived(
		`ml-2.5 text-label font-medium tracking-[0.01em] whitespace-nowrap @xl:sr-only ${error ? 'h-[13.5px] bg-linear-to-b from-[var(--limit-ring,var(--color-surface))] from-50% to-transparent to-50% leading-[13.5px]' : 'h-3.25 leading-3.25 group-focus-within/field:h-3.5 group-focus-within/field:leading-3.5'}`
	);
</script>

<!-- Its border is the focus ring, but in error, where an outline is. -->
<fieldset
	role="none"
	data-float={filled || error || undefined}
	data-limit-inside={!error || undefined}
	class="{box} {className}"
	{...rest}
>
	<legend class={legend}>
		<label for={forId}>{label}</label>
	</legend>
	{@render children()}
</fieldset>

<style>
	/*
	 * The floating label. Resting, it sits where the value goes and the legend
	 * is a `minmax(0, 0fr)` column, so the border runs unbroken; floated (focus,
	 * a value, an error, autofill) the column is `1fr`, exactly label wide. fr
	 * interpolates, so the notch opens from the corner, in the first half of
	 * the label's 150ms and, going back, after the word has left the line. Only
	 * the label moves, so the field never changes size. 1.34375rem is the
	 * distance from the line's middle to the value's middle. The state is in
	 * the first style a field gets, so a loaded value draws floated, no motion.
	 */
	/*
	 * The changed frame (app.css, `data-changed`) lies on the visible top
	 * line, drawn through the legend's middle: 6px under the box's top,
	 * while positioned children start under the 13px legend. With the label
	 * in its gap the top fade ends 2px before the gap. On one line the legend
	 * is `sr-only` and the line is the box's top.
	 */
	.field {
		--changed-top: -6px;
	}

	.field[data-float] {
		--changed-fade: 10px;
	}

	@container (width >= 36rem) {
		.field,
		.field[data-float] {
			--changed-top: 0px;
			--changed-fade: 16px;
		}
	}

	.field > legend {
		display: grid;
		grid-template-columns: minmax(0, 0fr);
	}

	.field > legend > label {
		min-width: 0;
		padding-inline: 0.1875rem;
		transform-origin: 0.1875rem 50%;
		translate: 0 1.34375rem;
		scale: calc(16 / 11);
		color: var(--color-text-muted);
		cursor: text;
	}

	/* Mirrors `text-input` in app.css: 16px, 15px (`--text-body`) from md up. A scale needs a number, so it is not derived. */
	@media (width >= 48rem) {
		.field > legend > label {
			scale: calc(15 / 11);
		}
	}

	.field:is(:focus-within, [data-float]) > legend {
		grid-template-columns: minmax(0, 1fr);
	}

	.field:is(:focus-within, [data-float]) > legend > label {
		translate: none;
		scale: none;
		color: inherit;
		cursor: default;
	}

	/* On its own: one unknown pseudo-class would drop a whole selector list. */
	.field:has(:global(:-webkit-autofill)) > legend {
		grid-template-columns: minmax(0, 1fr);
	}

	.field:has(:global(:-webkit-autofill)) > legend > label {
		translate: none;
		scale: none;
		color: inherit;
	}

	/* Firefox's name for it, on its own for the same reason. */
	.field:has(:global(:autofill)) > legend {
		grid-template-columns: minmax(0, 1fr);
	}

	.field:has(:global(:autofill)) > legend > label {
		translate: none;
		scale: none;
		color: inherit;
	}

	/* Each state names how the notch gets to it; reduced motion switches. */
	@media (prefers-reduced-motion: no-preference) {
		.field > legend {
			transition: grid-template-columns 75ms ease-in 75ms;
		}

		.field:is(:focus-within, [data-float]) > legend {
			transition: grid-template-columns 75ms ease-out;
		}

		.field > legend > label {
			transition:
				translate 150ms ease-out,
				scale 150ms ease-out,
				color 150ms ease-out;
		}
	}
</style>
