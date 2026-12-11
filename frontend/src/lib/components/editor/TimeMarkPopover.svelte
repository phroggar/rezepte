<script lang="ts">
	import { Popover } from 'bits-ui';
	import Check from '@lucide/svelte/icons/check';
	import Timer from '@lucide/svelte/icons/timer';
	import type { StepTime } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDuration, manualTime, type TimeUnit } from '#lib/recipe/times.js';
	import SegmentedControl from '#lib/components/ui/SegmentedControl.svelte';
	import ActionBar from './ActionBar.svelte';
	import { POPUP_GAP, POPUP_MARGIN } from './popup-position';

	let {
		phrase = $bindable(null),
		onset,
		onreturn
	}: {
		/** The phrase being marked while the popover is open; null closes it. */
		phrase?: string | null;
		/** "Set": the time the phrase and the chosen unit make. */
		onset: (time: StepTime) => void;
		/** Hands focus back to the step. */
		onreturn: () => void;
	} = $props();

	const UNITS: { value: TimeUnit; label: () => string }[] = [
		{ value: 'seconds', label: m.editor_time_unit_seconds },
		{ value: 'minutes', label: m.editor_time_unit_minutes },
		{ value: 'hours', label: m.editor_time_unit_hours }
	];
	let unit = $state<TimeUnit>('minutes');
	/** Where the popover hangs: the caret where the selection started. */
	let anchor = $state<{ getBoundingClientRect: () => DOMRect } | null>(null);
	let box = $state<HTMLElement | null>(null);
	/** Set when a press outside closed the popover: focus goes where that press put it. */
	let closedOutside = false;

	/** Opens the popover for `marked`, hung below `rect`, with minutes chosen. */
	export function open(marked: string, rect: () => DOMRect) {
		phrase = marked;
		unit = 'minutes';
		closedOutside = false;
		anchor = { getBoundingClientRect: rect };
	}

	function set() {
		const time = phrase === null ? null : manualTime(phrase, unit);
		if (time !== null) onset(time);
		phrase = null;
	}
</script>

<!--
	"Mark as time": the phrase, the unit, and the length the two make. Focus
	starts on the checked unit and goes back to the step when it closes,
	unless a press or Tab outside closed it and took focus elsewhere. It
	stays in place rather than in a portal and does not trap focus, so Tab
	walks on to the page after the step, as from the manual picker.
-->
<Popover.Root
	bind:open={
		() => phrase !== null,
		(open) => {
			if (!open) phrase = null;
		}
	}
>
	<Popover.Content
		bind:ref={box}
		role="dialog"
		customAnchor={anchor}
		side="bottom"
		align="start"
		sideOffset={POPUP_GAP}
		collisionPadding={POPUP_MARGIN}
		aria-label={phrase === null ? undefined : m.editor_time_card({ phrase })}
		onOpenAutoFocus={(event) => {
			event.preventDefault();
			box?.querySelector<HTMLElement>('[data-state="checked"]')?.focus();
		}}
		trapFocus={false}
		strategy="fixed"
		onInteractOutside={() => (closedOutside = true)}
		onFocusOutside={() => {
			closedOutside = true;
			phrase = null;
		}}
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			// Bits UI also reports a close when a reopen replaces the last
			// focus scope; the popover is open then, and focus stays in it.
			if (!closedOutside && phrase === null) onreturn();
		}}
		class="z-50 w-80 max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl border border-popover-border bg-popover p-3 shadow-dialog [--bar-line:var(--color-popover-border)]"
	>
		{#if phrase !== null}
			{@const preview = manualTime(phrase, unit)}
			<p class="mb-2 text-caption text-text-muted">
				{m.editor_time_card({ phrase })}
			</p>
			<SegmentedControl
				bind:value={unit}
				options={UNITS.map((o) => ({ value: o.value, label: o.label() }))}
				label={m.editor_time_unit()}
				size="sm"
				fill
			/>
			<p
				class="mt-2.5 flex min-h-5 items-center gap-1.5 text-body-sm font-medium text-time-foreground tabular-nums"
			>
				{#if preview}
					<Timer class="size-3.5 shrink-0" aria-hidden="true" />
					{formatDuration(preview)}
				{/if}
			</p>
			<ActionBar
				actions={[
					{
						label: m.editor_time_set(),
						icon: Check,
						look: 'positive',
						run: set,
						disabled: preview === null
					}
				]}
				focusable
			/>
		{/if}
	</Popover.Content>
</Popover.Root>
