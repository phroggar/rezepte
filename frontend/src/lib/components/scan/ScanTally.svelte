<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade, slide } from 'svelte/transition';
	import { m } from '#lib/paraglide/messages.js';
	import type { ScanMode } from '#lib/api/scan.js';

	// What a scan has found so far, counted live in one strip: the words
	// text recognition reads first, then the ingredients and the steps the
	// AI writes. A cell grows in when its phase starts; the one at work is
	// lit, warm for the words, in the AI palette for the AI's counts, with
	// the stepper's flowing line on its top edge. Photo mode counts no
	// words: none go to the AI. The strip is as wide as the photo's frame
	// above it and its cells share that width; every number keeps a fixed
	// width, so a growing count never moves its neighbors. Compact, on a
	// phone, the same cells read as one line of figures, the one at work in
	// full color. A refine counts the words of its input as the scan does
	// and, in place of the ingredients and steps, its changes by kind, each
	// once it has one; the kind of the newest change is the one at work.
	// With all three kinds the strip holds four cells, narrower each.
	let {
		compact = false,
		mode,
		words,
		ingredients,
		steps,
		changes = null,
		active
	}: {
		/** One line of figures, for a phone. */
		compact?: boolean;
		/** Null on the path without AI: the words alone. */
		mode: ScanMode | null;
		words: number;
		/** Null until the AI's part starts. */
		ingredients: number | null;
		steps: number | null;
		/** A refine's changes so far, by kind: a kind shows once it counts one. */
		changes?: { added: number; changed: number; removed: number } | null;
		/** What is being counted right now; null once the scan ended. */
		active: 'words' | 'ingredients' | 'steps' | 'added' | 'changed' | 'removed' | null;
	} = $props();

	type Cell = {
		key: 'words' | 'ingredients' | 'steps' | 'added' | 'changed' | 'removed';
		value: number;
		label: string;
		ai: boolean;
	};
	const cells = $derived(
		[
			mode !== 'photo' && { key: 'words', value: words, label: m.scan_tally_words(), ai: false },
			ingredients !== null && {
				key: 'ingredients',
				value: ingredients,
				label: m.scan_tally_ingredients(),
				ai: true
			},
			steps !== null && { key: 'steps', value: steps, label: m.scan_tally_steps(), ai: true },
			!!changes?.added && {
				key: 'added',
				value: changes.added,
				label: m.scan_tally_added(),
				ai: true
			},
			!!changes?.changed && {
				key: 'changed',
				value: changes.changed,
				label: m.scan_tally_changed(),
				ai: true
			},
			!!changes?.removed && {
				key: 'removed',
				value: changes.removed,
				label: m.scan_tally_removed(),
				ai: true
			}
		].filter(Boolean) as Cell[]
	);
	const duration = $derived(prefersReducedMotion.current ? 0 : 360);
</script>

<!-- The words rise with the sweep's tween; a written count crossfades. In
     the strip a number holds the room of its widest likely value in the
     same tabular figures, so a growing count never widens its cell. -->
{#snippet value(cell: Cell)}
	{#if cell.ai}
		{#key cell.value}<span class="[grid-area:1/1]" transition:fade={{ duration: duration / 2 }}
				>{cell.value}</span
			>{/key}
	{:else}<span class="[grid-area:1/1]">{cell.value}</span>{/if}
{/snippet}

{#if compact}
	<dl
		data-tally
		class="grid w-fit items-baseline {changes
			? 'gap-x-3'
			: 'gap-x-4'} text-caption whitespace-nowrap"
		style:grid-template-columns="repeat({cells.length}, auto)"
	>
		{#each cells as cell (cell.key)}
			<div
				class="flex items-baseline gap-1 transition-colors duration-300 {active === null ||
				cell.key === active
					? 'text-text'
					: 'text-text-muted'}"
				in:fade={{ duration }}
			>
				<dt class="order-last">{cell.label}</dt>
				<dd class="inline-grid font-bold tabular-nums">{@render value(cell)}</dd>
			</div>
		{/each}
	</dl>
{:else}
	<dl
		data-tally
		class="flex w-full min-w-fit overflow-hidden rounded-xl border border-border bg-surface-elevated"
	>
		{#each cells as cell (cell.key)}
			{@const now = cell.key === active}
			<div
				class="relative {cells.length > 3
					? 'flex-auto'
					: 'flex-1'} border-border not-first:border-s"
				class:lit={now}
				class:lit-ai={now && cell.ai}
				transition:slide={{ axis: 'x', duration }}
			>
				<!-- Four cells, a refine's words and its three kinds, take less room each. -->
				<div
					class="grid gap-1 pt-3 pb-2.5 whitespace-nowrap {cells.length > 3 ? 'px-2.5' : 'px-4'}"
				>
					<!-- Only color marks the cell at work: a bolder label would widen it. -->
					<dt class="order-last text-caption font-medium {now ? 'text-text' : 'text-text-muted'}">
						{cell.label}
					</dt>
					<dd
						class="inline-grid font-display text-heading leading-none font-medium tabular-nums {now ||
						active === null
							? 'text-text'
							: 'text-text-muted'}"
					>
						<span class="invisible [grid-area:1/1]" aria-hidden="true"
							>{cell.ai ? '00' : changes ? '000' : '0000'}</span
						>{@render value(cell)}
					</dd>
				</div>
				{#if now}
					<span
						class="absolute inset-x-0 top-0 h-[3px] flow-line {cell.ai ? 'flow-line-ai' : ''}"
						aria-hidden="true"
						transition:fade={{ duration }}
					></span>
				{/if}
			</div>
		{/each}
	</dl>
{/if}

<style>
	.lit {
		background: color-mix(in srgb, var(--color-primary) 7%, transparent);
		transition: background-color 360ms ease-out;
	}

	.lit-ai {
		background: linear-gradient(
			135deg,
			color-mix(in srgb, var(--color-ai-1) 12%, transparent),
			color-mix(in srgb, var(--color-ai-3) 14%, transparent),
			color-mix(in srgb, var(--color-ai-4) 12%, transparent)
		);
	}
</style>
