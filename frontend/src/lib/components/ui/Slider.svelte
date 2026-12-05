<script lang="ts">
	import type { Component } from 'svelte';
	import type { LucideProps } from '@lucide/svelte';
	import { Slider as BitsSlider } from 'bits-ui';

	/** A step button at one end of the track: its icon and its name. */
	type End = { icon: Component<LucideProps>; label: string };

	// A single-thumb slider. Over a small, fixed number of stops (`ticks`),
	// `value` is the position on the scale, not the quantity behind it, so
	// the stops sit evenly on the track however far apart their values are;
	// the caller maps position to meaning and hands back the text for each.
	// Over a continuum (the avatar crop's zoom) it is the quantity itself.
	// Either way this component knows the look and the mechanics, nothing
	// about minutes or zoom.
	let {
		value = $bindable(),
		min = 0,
		max,
		step = 1,
		ticks = false,
		label,
		valueText,
		less,
		more,
		jump = step,
		muted = false,
		oncommit
	}: {
		/** Position on the scale, `min` to `max`. */
		value: number;
		min?: number;
		max: number;
		step?: number;
		/** Draws a dot per step, for a scale of a few discrete choices. */
		ticks?: boolean;
		/** Accessible name of the slider. */
		label: string;
		/** What the current position means, read out in place of the bare
		 * number - "bis 1 Std 30 Min" rather than "4". */
		valueText?: string;
		/** Step buttons at the low and the high end, for a scale whose ends
		 * mean something an icon says better than a heading (zoom out, zoom
		 * in); each moves the value by `jump` and turns `aria-disabled` at
		 * its end, never `disabled`, so the button a keyboard pressed up to
		 * the end keeps the focus (like the servings stepper's at 1 and 99). */
		less?: End;
		more?: End;
		jump?: number;
		/** Leaves the track unfilled and rings the thumb in `text-muted`
		 * rather than `primary`. The filled part's length says how far along
		 * the scale the thumb sits; this says whether the setting is doing
		 * anything at all, so a scale resting at a stop that means "off" stays
		 * quiet instead of reading as a control turned all the way up. */
		muted?: boolean;
		/** Fires when the user lets go - after a drag, not during it. Filters
		 * that refetch belong here: dragging across eight stops would
		 * otherwise be eight round trips for seven results nobody read. */
		oncommit?: (value: number) => void;
	} = $props();

	function nudge(by: number) {
		const next = Math.min(max, Math.max(min, value + by));
		// At the end already: the button only looks disabled, so a key press
		// still lands here and must change nothing.
		if (next === value) return;
		value = next;
		oncommit?.(value);
	}
</script>

<!--
	The end buttons are 44px squares on phones and 36px from md, like a
	settings row's other controls, with the glyph flush to the content edge:
	the negative margin hands the padding beside the glyph back to the
	dialog's own padding. Flat and muted - they are part of the scale, not
	actions of their own.
-->
{#snippet end(button: End, by: number, disabled: boolean, edge: string)}
	<button
		type="button"
		aria-label={button.label}
		aria-disabled={disabled}
		onclick={() => nudge(by)}
		class="inline-flex size-11 shrink-0 items-center justify-center rounded-full hover-tint text-text-muted transition focus-visible:outline-2 focus-visible:outline-primary aria-disabled:pointer-events-none aria-disabled:opacity-50 md:size-9 {edge}"
	>
		<button.icon class="size-5" aria-hidden="true" />
	</button>
{/snippet}

<div class="flex w-full items-center gap-1">
	{#if less}{@render end(less, -jump, value <= min, '-ml-3 md:-ml-2')}{/if}

	<!--
		`py-2.5` is the touch target, not spacing: the visible thumb is 24px,
		and the row it sits in has to clear the 44px the design system asks
		of an action on a phone. Padding on the root grows the pointer area
		around the whole track without moving anything on screen.
	-->
	<BitsSlider.Root
		type="single"
		bind:value
		{min}
		{max}
		{step}
		onValueCommit={(next) => oncommit?.(next)}
		class="relative flex w-full min-w-0 touch-none items-center py-2.5 select-none"
	>
		{#snippet children({ tickItems })}
			<!-- The unfilled track is `text-muted` at half strength, the one
			     color that stands off both grounds a slider sits on: the
			     dialog's `surface` and the phone sheet's `background`, where a
			     `background` track used to vanish entirely. About 2:1 against
			     either in both themes, which still leaves the filled `primary`
			     part a clear step apart from it. While `muted` there is no
			     filled part at all - the track rests as it is. -->
			<span class="relative h-1.5 w-full grow rounded-pill bg-text-muted/50">
				<BitsSlider.Range class="absolute h-full rounded-pill {muted ? '' : 'bg-primary'}" />
				<!-- The stops themselves, so the scale reads as a set of choices
				     rather than a continuum the thumb happens to jump across:
				     `surface` dots, full strength on the unfilled track and half
				     strength on the filled part, so both read at about 2:1 and
				     neither shouts.

				     `top-1/2 -mt-0.5` and not `-translate-y-1/2`: see the note on
				     the thumb below. Horizontal placement is the library's own,
				     including the nudge that keeps the first and last stop inside
				     the track rather than half outside it. -->
				{#if ticks}
					{#each tickItems as tick (tick.index)}
						<BitsSlider.Tick
							index={tick.index}
							class="absolute top-1/2 -mt-0.5 size-1 rounded-pill {!muted && tick.index <= value
								? 'bg-surface/55'
								: 'bg-surface'}"
						/>
					{/each}
				{/if}
				<!-- The name and the spoken value belong here, not on the root:
				     Bits UI puts `role="slider"` and `aria-valuenow` on the thumb,
				     so that is the element a screen reader announces. On the root
				     they would sit on a plain span and the thumb would be read as
				     an unnamed slider at "4" - a position on a scale nobody said
				     the meaning of. `aria-valuetext` replaces that number with
				     what the position actually bounds. -->
				<!-- The thumb carries the same "is this doing anything" signal as
				     the filled track, because at the tightest stop there is no
				     filled track left to carry it: the range is zero wide there,
				     so a scale set as far as it goes would otherwise show less
				     color than any other setting.

				     `bg-surface-elevated`, not `bg-surface`: the panel around it
				     is `bg-surface` already, so in dark mode a `surface` thumb had
				     nothing to set it apart and read as a hole punched through
				     the track.

				     Centered with `top-1/2 -mt-3` (half of `size-6`), because Bits
				     UI positions this element with an inline `left` and an inline
				     `translate` alone and never a `top` - the vertical axis is
				     left at the static position, which for a 24px circle in a 6px
				     track is most of a thumb too low. A Tailwind `-translate-y-1/2`
				     cannot fix it either: in Tailwind v4 that utility writes the
				     very `translate` property the inline style already holds, and
				     the inline one wins. `top` and `margin` are untouched by the
				     library, so they are what is left to center it. -->
				<BitsSlider.Thumb
					index={0}
					aria-label={label}
					aria-valuetext={valueText}
					class="block size-6 rounded-full border-[1.5px] bg-surface-elevated shadow-card transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary {muted
						? 'border-text-muted'
						: 'border-primary'} top-1/2 -mt-3"
				/>
			</span>
		{/snippet}
	</BitsSlider.Root>
	{#if more}{@render end(more, jump, value >= max, '-mr-3 md:-mr-2')}{/if}
</div>
