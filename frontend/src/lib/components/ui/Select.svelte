<script lang="ts">
	import type { Snippet } from 'svelte';
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import { Select as BitsSelect } from 'bits-ui';

	/**
	 * `hint` is a second, muted word on the same row of the open list - a
	 * language's endonym beside its translated name, say. It never reaches
	 * the trigger: the trigger has to stay one glance wide, and the hint is
	 * there to help someone *find* the entry, not to describe the choice
	 * once it is made.
	 */
	type Option = { value: string; label: string; hint?: string };

	let {
		value = $bindable(''),
		options,
		label,
		disabled = false,
		variant = 'field',
		icon,
		placeholder = '',
		align = 'start',
		onchange,
		class: className = ''
	}: {
		value?: string;
		options: Option[];
		/** Accessible name of the trigger. */
		label: string;
		disabled?: boolean;
		/**
		 * Trigger shape. `field` is a bordered control the height of `Input`,
		 * for a select that sits among form fields; `pill` is the compact
		 * chip the people table uses in a row. It decides shape only - never
		 * the background, see `class`.
		 */
		variant?: 'field' | 'pill';
		/**
		 * Optional mark ahead of the label, for a select whose subject is not
		 * obvious from the chosen value alone - the overview's sort control
		 * reads "Recently changed", which names an order without saying that
		 * ordering is what it does. It sits where FilterPanel's trigger keeps
		 * its funnel, so the two controls read as a pair.
		 */
		icon?: Snippet;
		/** Muted text of the trigger while nothing is chosen. */
		placeholder?: string;
		/**
		 * Which trigger edge the open list lines up with. `end` is for a
		 * trigger at the right end of a `SettingsRow`: aligned on its start,
		 * a list wider than the pill grows rightward past the card's edge.
		 */
		align?: 'start' | 'end';
		/** Fires when the user picks an option (not on programmatic changes). */
		onchange?: (value: string) => void;
		/**
		 * Extra trigger classes. **The ground belongs here, not in the
		 * variant.** A control sits one step above whatever it lies on, and
		 * that differs by place: `bg-surface-elevated` inside a dialog or a
		 * panel, `bg-surface` straight on the page. A default background
		 * would also collide with the caller's - there is no tailwind-merge
		 * here, so CSS source order would decide the winner.
		 */
		class?: string;
	} = $props();

	const selectedLabel = $derived(options.find((o) => o.value === value)?.label ?? '');

	// The default trigger typography steps aside when the caller passes its
	// own font-size/font-weight class (no tailwind-merge in this project,
	// same hazard as IconButton.svelte's `background`, and CSS source order
	// - not the order classes appear in this string - decides the winner,
	// so appending `className}` last is not enough on its own; measured
	// against the compiled output, the caller's classes lost). Matched
	// against the closed set of this design system's font-size tokens
	// (`app.css`) and Tailwind's font-weight keywords specifically, rather
	// than a bare `text-`/`font-` prefix: `text-` also names color
	// utilities (PersonTile.svelte's role pill passes `text-accent-foreground`
	// / `text-text-muted`, which must NOT suppress the default size here)
	// and `font-` also names this app's font-family tokens (`font-display`,
	// `font-sans`).
	const FONT_SIZE_RE =
		/\btext-(label|micro|caption|body-sm|body-lg|body|card|heading-lg|heading|display-sm|display-md|display-lg|display-xl)\b/;
	const FONT_WEIGHT_RE =
		/\bfont-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)\b/;
	// The height steps aside the same way, for a pill set in a settings row
	// beside 36px buttons.
	const height = $derived(/\bh-/.test(className) ? '' : variant === 'pill' ? 'h-8' : 'h-11');
	// The pill wears `quiet`'s faint inset ring, as every pale-fill control does.
	const shape = $derived(
		variant === 'pill'
			? `${height} rounded-pill px-3 ring-1 ring-handle ring-inset`
			: `${height} rounded-md border border-border px-4`
	);
	const size = $derived(
		FONT_SIZE_RE.test(className) ? '' : variant === 'pill' ? 'text-caption' : 'text-body-sm'
	);
	const weight = $derived(
		FONT_WEIGHT_RE.test(className) ? '' : variant === 'pill' ? 'font-semibold' : 'font-medium'
	);
</script>

<BitsSelect.Root type="single" bind:value {disabled} onValueChange={(next) => onchange?.(next)}>
	<BitsSelect.Trigger
		aria-label={label}
		class="inline-flex items-center gap-1.5 {shape} {size} {weight} transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 {className}"
	>
		{#if icon}{@render icon()}{/if}
		{#if selectedLabel}<span class="min-w-0 truncate">{selectedLabel}</span>{:else}<span
				class="font-normal text-text-muted">{placeholder}</span
			>{/if}
		<ChevronDown class="size-3.5 shrink-0" aria-hidden="true" />
	</BitsSelect.Trigger>
	<BitsSelect.Portal>
		<!--
			align="start" by default rather than the floating default: a trigger stretched
			by its container (the create-token form makes it form-wide) would
			otherwise center the list on the full width while the visible label
			sits at the left edge, putting the list beside the control it
			belongs to. Aligning on the start edge is what a select is expected
			to do at any trigger width.

			bg-popover with a border, not bg-surface: inside a dialog the card
			is already bg-surface, so a list in the same color has no visible
			edge, and shadow-dialog does not read against the dark scheme's
			surfaces. The popover tokens lift it a step above the fields in
			dark, where surface-elevated would match the fields it covers.

			The width floor is the trigger's own width, which bits-ui exposes
			as --bits-floating-anchor-width, rather than a round number: the
			list is never narrower than the control it belongs to, and
			otherwise as wide as its longest entry. A fixed floor gets both
			ends wrong - too wide under the people table's compact role chip,
			too narrow under a form-wide trigger.

			The list opens out of the trigger's side of it (bits-ui's floating
			origin, which follows a flip above) like a dialog grows in, short
			enough that a quick pick never waits on it; it closes at once.
		-->
		<BitsSelect.Content
			preventScroll={false}
			{align}
			sideOffset={6}
			collisionPadding={16}
			class="z-50 min-w-[var(--bits-floating-anchor-width)] origin-(--bits-floating-transform-origin) rounded-2xl border border-popover-border bg-popover p-1.5 shadow-dialog motion-safe:animate-drop motion-reduce:animate-appear"
		>
			{#each options as option (option.value)}
				<BitsSelect.Item
					value={option.value}
					label={option.label}
					class="flex h-11 cursor-default items-center justify-between gap-8 rounded-sm px-3 text-body-sm text-text outline-none data-highlighted:bg-popover-highlight md:h-10"
				>
					{#snippet children({ selected })}
						<span class="flex min-w-0 items-baseline gap-2">
							<span class="truncate">{option.label}</span>
							{#if option.hint}
								<span class="truncate text-caption text-text-muted">{option.hint}</span>
							{/if}
						</span>
						{#if selected}
							<Check
								class="size-[18px] shrink-0 text-primary"
								strokeWidth={1.75}
								aria-hidden="true"
							/>
						{/if}
					{/snippet}
				</BitsSelect.Item>
			{/each}
		</BitsSelect.Content>
	</BitsSelect.Portal>
</BitsSelect.Root>
