<script lang="ts" module>
	import { ruleLength } from '#lib/validation/check.js';
	import type { Rule } from '#lib/validation/rule.js';

	/**
	 * Whether the count shows: from two thirds of the limit. The box keeps
	 * the room it hangs into from the first render (app.css), not from here.
	 */
	function countShows(value: string, rule: Rule): boolean {
		return ruleLength(value, rule) / (rule.maxLength ?? Infinity) >= 2 / 3;
	}
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { announce } from '#lib/validation/messages.js';

	/**
	 * A field's fill line and remaining count, drawn on the bottom edge of the
	 * nearest `position: relative` box marked `data-limit-box`. The line is
	 * clipped to that box's radius. Four custom properties, read from the box
	 * or any ancestor:
	 * - `--limit-border`: the border width, when the border is the box's own
	 *   rather than the control's, so the line covers it (default 0px);
	 * - `--limit-radius`: the box's corner radius (default `--radius-md`), for
	 *   a rounder field such as a pill;
	 * - `--limit-ring`: the background the field sits on, which the count's
	 *   ring is drawn in (default `--color-surface`). Shared containers set it
	 *   once (BottomSheet, popovers in app.css); a caller sets it only on a
	 *   field over another background;
	 * - `--limit-tip-inset`: how far from the box's right edge the line's
	 *   track ends (default 14px, clear of a `radius-md` corner), for a
	 *   rounder box or one with a control at its bottom right. The count's
	 *   right edge is always the line's tip, so over the limit both end there.
	 *
	 * A box whose own border turns into its focus ring (`FieldBox`, the
	 * group tab) carries `data-limit-inside`: focused, the line keeps inside
	 * the border, so the ring stays whole.
	 *
	 * The idle line hides while the box holds an invalid control: a format
	 * or server problem is not about length. The box keeps the room the count
	 * hangs into below it (`app.css`, `[data-limit-box]`).
	 *
	 * `quiet`, for a field repeated in every row of a list (the ingredient
	 * rows): only the focused box shows its line, and its count only over
	 * the limit; over the limit line and count show whether focused or not.
	 */
	let {
		value,
		rule,
		id,
		quiet = false
	}: { value: string; rule: Rule; id: string; quiet?: boolean } = $props();

	const max = $derived(rule.maxLength ?? Infinity);
	const n = $derived(ruleLength(value, rule));
	const left = $derived(max - n);
	const fill = $derived(Math.min(n / max, 1));
	// Two thirds is where the count grows out of the line; a short limit (a
	// name) shows its line only from there too, so it is not decorated forever.
	const level = $derived(
		left < 0 ? 'over' : n / max >= 0.9 ? 'warn' : countShows(value, rule) ? 'neutral' : 'idle'
	);
	const lineShown = $derived(n > 0 && (max >= 100 || level !== 'idle'));

	// Said once on reaching 90% and once on going over, never per keystroke.
	let said = $state('');
	// A field opened with a value already near or over its limit says nothing.
	let last = untrack(() => level);
	$effect(() => {
		const now = level;
		if (now !== last && (now === 'over' || (now === 'warn' && last !== 'over'))) {
			said = announce(left);
		}
		last = now;
	});
</script>

<span class="clip" aria-hidden="true">
	<span
		data-limit-line
		data-state={level}
		data-quiet={quiet || undefined}
		class="line"
		style:width="calc(var(--limit-out) + {fill} * (100% - 2 * var(--limit-out) - var(--limit-tip-inset,
		14px)))"
		style:opacity={lineShown ? undefined : 0}
	></span>
</span>
<span
	data-limit-pill
	data-state={level}
	data-quiet={quiet || undefined}
	aria-hidden="true"
	class="pill"
	style:--tip="max(44px, {fill} * (100% - var(--limit-tip-inset, 14px)))"
>
	{left < 0 ? `−${(-left).toLocaleString(getLocale())}` : left.toLocaleString(getLocale())}
</span>
<span id="{id}-limit" role="status" class="sr-only">{said}</span>

<style>
	/* Chromium draws a 1.5px border 1px wide; rounded down the same way, the
	   line never pokes past the box's edge. `--limit-out` is how far the
	   clip reaches out over the border; the line's track spans it. */
	.clip {
		--limit-out: var(--limit-border, 0px);
		position: absolute;
		inset: calc(-1 * round(down, var(--limit-out), 1px));
		border-radius: var(--limit-radius, var(--radius-md));
		overflow: hidden;
		pointer-events: none;
	}

	/* `data-limit-inside`, focused: the clip keeps to the padding box, its
	   radius the border's inner curve, so the line never lies on the ring. */
	:global([data-limit-box][data-limit-inside]:focus-within) .clip {
		--limit-out: 0px;
		border-radius: calc(var(--limit-radius, var(--radius-md)) - var(--limit-border, 0px));
	}

	/* Above a changed field's frame (app.css, `data-changed`, z-index 2);
	   only there, so no line rises over a sticky footer elsewhere. */
	:global([data-changed]) .clip {
		z-index: 3;
	}

	.line {
		position: absolute;
		left: 0;
		bottom: 0;
		height: 3px;
		background: var(--color-text-muted);
		opacity: 0.4;
	}

	:global([data-limit-box]:has([aria-invalid='true'])) .line[data-state='idle'] {
		opacity: 0;
	}

	/* Quiet: no line on a box without the focus until it is over; the
	   selector outweighs the states below. */
	:global([data-limit-box]:not(:focus-within)) .line[data-quiet]:not([data-state='over']) {
		opacity: 0;
	}

	.line[data-state='warn'] {
		background: var(--color-primary);
		opacity: 1;
	}

	.line[data-state='over'] {
		background: var(--color-destructive);
		opacity: 1;
	}

	/* The line's end: its right edge sits on the tip, so the line runs into
	   it and it travels with the text. The ring in the card's color notches
	   it through the field's border and focus outline. */
	.pill {
		position: absolute;
		z-index: 1;
		bottom: calc(-10px - var(--limit-border, 0px));
		right: calc(100% - var(--tip));
		height: 19px;
		min-width: 26px;
		padding: 0 7px;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: var(--radius-pill);
		font-size: var(--text-micro);
		font-weight: 800;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		box-shadow: 0 0 0 2px var(--limit-ring, var(--color-surface));
		pointer-events: none;
		background: var(--color-surface-elevated);
		color: var(--color-text-muted);
		border: 1.5px solid color-mix(in srgb, var(--color-text-muted) 55%, transparent);
		opacity: 0;
		transform: scale(0.55);
		transform-origin: right center;
	}

	.pill:not([data-state='idle']) {
		opacity: 1;
		transform: none;
	}

	/* Quiet: the count only over the limit, focused or not. */
	.pill[data-quiet]:not([data-state='over']) {
		opacity: 0;
		transform: scale(0.55);
	}

	.pill[data-state='warn'] {
		background: var(--color-primary);
		color: var(--color-primary-foreground);
		border-color: transparent;
	}

	.pill[data-state='over'] {
		background: var(--color-destructive);
		color: var(--color-destructive-foreground);
		border-color: transparent;
	}

	@media (prefers-reduced-motion: no-preference) {
		.line {
			transition:
				width 120ms linear,
				background-color 150ms,
				opacity 150ms;
		}

		.pill {
			transition:
				right 120ms linear,
				transform 280ms var(--ease-spring),
				opacity 160ms,
				background-color 150ms,
				color 150ms,
				border-color 150ms;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.pill {
			transform: none;
			transition: opacity 160ms;
		}
	}
</style>
