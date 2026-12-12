<script lang="ts" module>
	import type { Pick } from '#lib/refine/bulk.js';

	export type Tone = 'off' | 'neutral' | 'accent' | 'destructive';

	/**
	 * How a tile shows its value's state. A preselected "Before" or "Keep"
	 * stays on the surface with its mark filled; a tile chosen by hand, or
	 * "New" taken without the member's hand (an empty current value, "Take
	 * all"), gets the sand; a chosen "Remove" speaks in the destructive tone.
	 */
	export function tone(value: Pick, pick: Pick, touched: boolean): Tone {
		if (value !== pick) return 'off';
		if (value === 'remove') return 'destructive';
		if ((value === 'old' || value === 'keep') && !touched) return 'neutral';
		return 'accent';
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import Pencil from '@lucide/svelte/icons/pencil';
	import { m } from '#lib/paraglide/messages.js';
	import { focusReturn, pencilClass } from './ProposalAdd.svelte';
	import ProposalVerb from './ProposalVerb.svelte';
	import RadioMark from '#lib/components/ui/RadioMark.svelte';

	let {
		label,
		before,
		after,
		both,
		pick = $bindable(),
		touched = $bindable(false),
		kind,
		long = false,
		edited = false,
		editing = false,
		onedit,
		edit,
		children
	}: {
		/** The block's verb: "Change: Mustard", "Remove: Carrot". */
		label: string;
		/** The current value. */
		before: Snippet | string;
		/** The proposed value, or what goes, struck ("~~Carrot 2~~"). */
		after: Snippet | string;
		/** A change's third tile, for a line that may replace a row: the current value and the proposed one, both kept. */
		both?: Snippet | string;
		/** 'old' or 'new' for a change ('both' with `both`), 'keep' or 'remove' for a delete. */
		pick: Pick;
		/**
		 * The member chose on this pair by hand. Any tap on a tile counts, a
		 * deliberate tap on the already chosen "Before" too (owner's ruling):
		 * it gets the accent and leaves the footer's "as before". So it
		 * is set on `click`, which a checked radio fires and `change` does not.
		 */
		touched?: boolean;
		kind: 'change' | 'delete';
		/** Values that read as text (a step): caption above the value at every width. */
		long?: boolean;
		/** The member adjusted "New" ("· adjusted"). */
		edited?: boolean;
		/** The edit is open under the tiles. */
		editing?: boolean;
		/** Given, a pencil in the "New" tile's corner opens the edit. */
		onedit?: () => void;
		edit?: Snippet;
		/** Lines under the choice: links that would go, the servings switch. */
		children?: Snippet;
	} = $props();

	const id = $props.id();
	const verbId = `${id}-verb`;
	/** The options, one tile each; only "New" takes the pencil. */
	const tiles = $derived<{ value: Pick; caption: string; content: Snippet | string }[]>(
		kind === 'delete'
			? [
					{ value: 'keep', caption: m.refine_review_keep(), content: before },
					{ value: 'remove', caption: m.refine_review_remove(), content: after }
				]
			: [
					{ value: 'old', caption: m.refine_review_before(), content: before },
					{ value: 'new', caption: m.refine_review_after(), content: after },
					...(both
						? [{ value: 'both' as const, caption: m.refine_review_both(), content: both }]
						: [])
				]
	);

	const returnFocus = focusReturn(() => editing);

	/**
	 * A short value stands beside its caption, but a choice reads as one: when
	 * any tile's value would wrap under its caption, all stack. Each value
	 * is `w-fit`, as wide as its text up to the tile's, in either layout, so
	 * the measure never flips the layout it decides.
	 */
	let stacked = $state(false);
	const measure = (group: HTMLElement) => {
		if (long) return;
		const wraps = (label: HTMLElement) => {
			const cs = getComputedStyle(label);
			const room = label.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
			const [caption, value] = label.querySelectorAll<HTMLElement>('[data-part]');
			return caption.offsetWidth + parseFloat(cs.columnGap) + value.offsetWidth > room + 0.5;
		};
		const check = () => {
			stacked = [...group.querySelectorAll<HTMLElement>('label')].some(wraps);
		};
		const observer = new ResizeObserver(check);
		for (const el of group.querySelectorAll('label, [data-part]')) observer.observe(el);
		return () => observer.disconnect();
	};

	// A chosen tile is sand, as every chosen option, a chosen "Remove" the
	// quiet red; as every pale fill, its edge takes its own tint, since in
	// dark the sand's brown barely parts from the card. A preselected
	// "Before" or "Keep" stays on the surface with its mark filled.
	const fill: Record<Tone, string> = {
		off: 'border-border bg-surface',
		neutral: 'border-border bg-surface',
		accent: 'border-accent-foreground/35 bg-accent',
		destructive: 'border-destructive/35 bg-destructive-soft'
	};
	const ink: Record<Tone, string> = {
		off: 'text-text-muted',
		neutral: 'text-text',
		accent: 'text-text',
		destructive: 'font-semibold text-destructive'
	};
</script>

{#snippet tile(value: Pick, caption: string, content: Snippet | string, pen: boolean)}
	{@const t = tone(value, pick, touched)}
	<div class="relative grid min-w-0">
		<label
			data-tone={t}
			class="flex min-h-11 min-w-0 cursor-pointer flex-col rounded-sm border px-3 py-2 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary md:min-h-10 md:py-1.5 {long
				? ''
				: `gap-x-2 ${stacked ? '' : 'flex-row flex-wrap items-center'}`} {pen
				? long
					? 'md:pr-10'
					: 'pr-10'
				: ''} {fill[t]}"
		>
			<input
				type="radio"
				name={id}
				{value}
				bind:group={pick}
				onclick={() => (touched = true)}
				class="sr-only"
			/>
			<!-- A short value stands beside its caption; text (`long`) has the
			     tile's width under it, and on a phone only the caption's line
			     leaves the pencil its room. -->
			<span
				data-part
				class="flex items-center gap-2 text-micro leading-6 font-semibold whitespace-nowrap {pen &&
				long
					? 'max-md:pr-8'
					: ''} {t === 'off' ? 'text-text-muted' : 'text-text'}"
			>
				<span data-choice class="flex"
					><RadioMark checked={t !== 'off'} destructive={t === 'destructive'} /></span
				>
				{caption}
			</span>
			<span
				data-part
				class="{long ? '' : 'w-fit max-w-full'} min-w-0 text-body leading-6 break-words {ink[t]}"
			>
				{#if typeof content !== 'string'}{@render content()}{:else if value === 'remove'}<del
						>{content}</del
					>{:else}{content}{/if}
			</span>
		</label>
		{#if pen && onedit}
			<button
				data-pencil
				type="button"
				onclick={onedit}
				aria-label={m.refine_edit_new()}
				aria-describedby={verbId}
				title={m.refine_edit_new()}
				aria-expanded={editing}
				class="absolute top-0 right-0 {pencilClass}"
			>
				<Pencil class="size-4.25" aria-hidden="true" />
			</button>
		{/if}
	</div>
{/snippet}

<div class="pt-2 pb-2.5" {@attach returnFocus}>
	<ProposalVerb {kind} text={label} id={verbId} {edited} />
	<!-- Side by side from the small breakpoint, every option in one row. -->
	<div
		role="radiogroup"
		aria-labelledby={verbId}
		{@attach measure}
		class="grid grid-cols-1 gap-2 {tiles.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}"
	>
		{#each tiles as t (t.value)}{@render tile(
				t.value,
				t.caption,
				t.content,
				t.value === 'new' && !!onedit
			)}{/each}
	</div>
	<!-- The lines stay under the tiles they qualify, above an open edit. -->
	{#if children}
		<div class="mt-1.5 flex flex-col gap-1 text-caption text-pretty text-text-muted">
			{@render children()}
		</div>
	{/if}
	{#if editing && edit}
		<div class="mt-3">{@render edit()}</div>
	{/if}
</div>
