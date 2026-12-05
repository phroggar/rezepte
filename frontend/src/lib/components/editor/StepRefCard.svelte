<script lang="ts">
	import { Dialog, RadioGroup } from 'bits-ui';
	import BottomSheet from '#lib/components/ui/BottomSheet.svelte';
	import Check from '@lucide/svelte/icons/check';
	import Info from '@lucide/svelte/icons/info';
	import Keyboard from '@lucide/svelte/icons/keyboard';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Timer from '@lucide/svelte/icons/timer';
	import Unlink from '@lucide/svelte/icons/unlink';
	import X from '@lucide/svelte/icons/x';
	import type { StepTime } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { app, type FormRef } from '#lib/recipe/form.js';
	import {
		guessFirst,
		refLabel,
		refView,
		type Choice,
		type PickerEntry
	} from '#lib/recipe/step-references.js';
	import { formatDuration } from '#lib/recipe/times.js';
	import { phone } from '#lib/ui/phone.svelte.js';
	import FieldBubble from '../ui/FieldBubble.svelte';
	import ActionBar from './ActionBar.svelte';
	import type { Placement } from './popup-position';

	let {
		stepId,
		entries,
		label,
		heading,
		border,
		choice,
		link,
		repeat,
		time,
		stored,
		picked = $bindable(),
		sheetOpen,
		at,
		spotlight,
		box = $bindable(null),
		scroll = $bindable(null),
		sheetBody = $bindable(null),
		onaccept,
		ondismiss,
		onunlink,
		onchange,
		onaccepttime,
		onremovetime,
		onclose,
		onedit,
		onopen
	}: {
		stepId: string;
		entries: PickerEntry[];
		/** The card's accessible name. */
		label: string;
		/** The phone sheet's heading. */
		heading: string;
		/** The desktop card's border color. */
		border: string;
		/** The decision at the word, a plain proposal included as one option. */
		choice: Choice | null;
		/** The link at the word. */
		link: FormRef | null;
		/** A linked or proposed word whose later occurrence the card is about. */
		repeat: string | null;
		/** The time or time proposal at the word, and whether it is stored. */
		time: StepTime | null;
		stored: boolean;
		/** The option a choice's radio rows were set to; until then the guess counts. */
		picked: { word: string; id: string | null } | null;
		/** Whether a phone's sheet is up. */
		sheetOpen: boolean;
		/** Where the desktop card sits, and null while it is not shown. */
		at: Placement<number | null> | null;
		/** The step's editable, which the phone's sheet lights up. */
		spotlight: HTMLElement | null;
		/** The desktop card, and its scrolling body, whose full height placing it measures. */
		box?: HTMLElement | null;
		scroll?: HTMLElement | null;
		/** The phone sheet's body. */
		sheetBody?: HTMLElement | null;
		onaccept: (ref: FormRef) => void;
		ondismiss: (word: string) => void;
		onunlink: (word: string) => void;
		/** "Change" on a link: the manual picker for its word. */
		onchange: (word: string) => void;
		onaccepttime: (time: StepTime) => void;
		onremovetime: (phrase: string) => void;
		/** The sheet's handle, Escape or a tap on the dim. */
		onclose: () => void;
		/** The sheet's keyboard button: back to writing at the word. */
		onedit: () => void;
		/** The sheet has opened and taken focus. */
		onopen: () => void;
	} = $props();

	/** Why the guess: at most three words, so the card stays short. */
	function becauseLine(words: string[]): string {
		if (words.length > 3) {
			return m.editor_reference_choice_because_more({
				words: words.slice(0, 2).join(', '),
				count: words.length - 2
			});
		}
		return m.editor_reference_choice_because({
			words: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(words)
		});
	}
</script>

<!--
	A card at a marked word or time: what it stands for, and what can be done
	about it. On a desktop it is a card at the word that never takes focus -
	its buttons answer to `mousedown` with the default prevented, so the caret
	stays in the word and typing goes on where it was; the list under the step
	holds the same actions in the tab order, and Escape closes it. Every popup
	there - these cards, the ingredient picker, "Mark as time" - wears one
	frame: a solid border in the color of what it is about, primary for
	ingredients and the time color for durations.

	On a phone it is the app's bottom sheet instead, a dialog that takes
	focus, with a heading over a hairline in place of the colored frame.
	`--pad` is the action bar's bleed to the frame's edges, `--foot` the room
	it keeps below its buttons, so they do not sit on the screen's edge (the
	safe-area inset is 0: the viewport is not `viewport-fit=cover`).

	The content, whichever it is, is rendered in one frame: on a phone one
	sheet stays up while a tap on another word swaps what is in it, where a
	frame per kind closed and opened again on every switch.
-->
{#if phone.value}
	<BottomSheet
		bind:open={() => sheetOpen, (open) => !open && onclose()}
		{spotlight}
		onOpenAutoFocus={(event) => {
			// The sheet itself, so its title is read and no ring lights up on the handle.
			event.preventDefault();
			sheetBody?.focus();
			onopen();
		}}
		onCloseAutoFocus={(event) => event.preventDefault()}
	>
		<!--
			What the sheet is for, since a tap on a word is all that opened it;
			shown only, the dialog's name is the label. Beside it the way back
			to writing.
		-->
		<div
			class="-mt-2 mb-3 flex min-h-11 items-center justify-between gap-3 border-b border-border pr-3 pb-1 pl-5"
		>
			<p aria-hidden="true" class="font-display text-card font-medium text-text">{heading}</p>
			<button
				type="button"
				onclick={onedit}
				aria-label={m.editor_reference_edit_word()}
				class="flex size-11 shrink-0 items-center justify-center rounded-full text-text-muted transition hover:bg-surface hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
			>
				<Keyboard class="size-5" aria-hidden="true" />
			</button>
		</div>
		<!--
			Primary text reads in the accent's ink here: on the sheet's
			`background` the primary falls short of 4.5:1.
		-->
		<div
			bind:this={sheetBody}
			tabindex="-1"
			class="min-h-0 flex-1 overflow-y-auto bg-background px-5 pb-5 outline-none [--foot:0.75rem] [--pad:1.25rem] [&_.text-primary]:text-accent-foreground"
		>
			<Dialog.Title class="sr-only">{label}</Dialog.Title>
			{@render body()}
		</div>
	</BottomSheet>
{:else if at !== null}
	<!--
		The frame clips, the body inside it scrolls: a scrollbar that takes
		room (Windows, macOS set to show them) then ends in the frame's
		rounded corners instead of running square past them.
	-->
	<div
		bind:this={box}
		role="group"
		aria-label={label}
		class="fixed z-40 flex w-64 max-w-[calc(100%-1rem)] flex-col overflow-hidden rounded-md border bg-surface-elevated shadow-card {border}"
		style="left: {at.left}px; {at.top === null
			? `bottom: ${at.bottom}px`
			: `top: ${at.top}px`}; {at.maxHeight === null ? '' : `max-height: ${at.maxHeight}px`}"
	>
		<div
			bind:this={scroll}
			class="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-surface-elevated p-3 [--foot:0px] [--pad:0.75rem]"
		>
			{@render body()}
		</div>
	</div>
{/if}

{#snippet body()}
	{#if choice}
		{@const current = choice}
		<!--
			A word naming one ingredient in several groups: every option as a
			radio row, the one the sentence points at first, preselected and with
			why. "Accept" links the picked one, as on every other proposal, so a
			stray tap never links the wrong row; without a guess nothing is picked
			and "Accept" waits. "Dismiss" only closes the card. In a phone's
			sheet the rows are a radio group the keyboard walks with the arrows.

			The head noun is what matched, so the options may name different
			ingredients ("Salz", "grobes Salz") or share a group. What tells them
			apart is the row's title - the group, or the ingredient where they all
			share one - and the other name is the line under it when it differs.
		-->
		{@const named = new Set(current.options.map((option) => option.ingredientName)).size > 1}
		{@const groups = new Set(current.options.map((option) => option.groupName)).size}
		{@const sameGroup = groups === 1}
		<!-- A pick of a row that is gone counts for nothing: the guess stands. -->
		{@const chosen =
			current.options.find(
				(option) => picked?.word === current.word && option.ingredientId === picked.id
			) ?? current.guess}
		{@const ordered = guessFirst(current)}
		<!-- On a phone, where height is short: the word and the count share a line. -->
		<div
			class="flex flex-col max-md:flex-row max-md:items-baseline max-md:justify-between max-md:gap-3"
		>
			<p class="text-body-sm font-medium text-primary">{current.word}</p>
			{#if current.options.length > 1}
				<p class="text-caption text-text-muted">
					{groups === current.options.length
						? m.editor_reference_choice_groups({ count: current.options.length })
						: m.editor_reference_choice_options({ count: current.options.length })}
				</p>
			{/if}
		</div>
		<RadioGroup.Root
			value={chosen === null ? '' : String(ordered.indexOf(chosen))}
			onValueChange={(at) =>
				(picked = { word: current.word, id: ordered[Number(at)].ingredientId })}
			aria-label={current.word}
			class="mt-2.5 grid gap-2 max-md:mt-2"
		>
			{#each ordered as option, at (option.ingredientId)}
				{@const view = refView(option, entries)}
				{@const on = option === chosen}
				{@const group = option.groupName ?? m.editor_reference_choice_no_group()}
				{@const under =
					current.options.length === 1 ? view.group : sameGroup ? group : named ? view.name : ''}
				<RadioGroup.Item
					value={String(at)}
					aria-label={refLabel(option, entries)}
					aria-describedby={option === current.guess && current.because.length > 0
						? `choice-because-${stepId}`
						: undefined}
					onmousedown={(event) => {
						if (!phone.value) event.preventDefault();
					}}
					class="flex min-h-11 items-center gap-2.5 rounded-md border bg-surface-elevated px-2.5 py-2 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary max-md:py-1.5 {on
						? 'border-primary ring-1 ring-primary'
						: 'border-border hover:border-primary'}"
				>
					{#snippet child({ props })}
						<!-- A desktop card never takes focus; a phone's sheet roves as Bits UI sets it. -->
						<button {...props} tabindex={phone.value ? (props.tabindex as number) : -1}>
							<span
								aria-hidden="true"
								class="grid size-4.5 shrink-0 place-items-center rounded-pill border-2 {on
									? 'border-primary'
									: 'border-text-muted'}"
							>
								{#if on}<span class="size-2 rounded-pill bg-primary"></span>{/if}
							</span>
							<span class="min-w-0 flex-1">
								<span class="flex items-baseline justify-between gap-3">
									<span class="line-clamp-2 text-body-sm font-semibold text-text">
										{sameGroup ? view.name : group}
									</span>
									<span class="shrink-0 text-caption text-text-muted tabular-nums">
										{view.amount}
									</span>
								</span>
								<!-- A lone option names its group only where the recipe has several. -->
								{#if under}
									<span class="block text-caption text-text-muted">{under}</span>
								{/if}
								<!-- Why this one was guessed: on a phone too, where the sheet has the room. -->
								{#if option === current.guess && current.because.length > 0}
									<span id="choice-because-{stepId}" class="block text-caption text-text-muted">
										{becauseLine(current.because)}
									</span>
								{/if}
							</span>
						</button>
					{/snippet}
				</RadioGroup.Item>
			{/each}
		</RadioGroup.Root>
		<ActionBar
			actions={[
				{
					label: m.editor_reference_dismiss_action(),
					icon: X,
					look: 'plain',
					run: () => ondismiss(current.word)
				},
				{
					label: m.editor_reference_accept_action(),
					icon: Check,
					look: 'positive',
					run: () => chosen && onaccept(chosen),
					disabled: chosen === null
				}
			]}
		/>
	{:else if link}
		{@const ref = link}
		{@const view = refView(ref, entries)}
		<p class="flex items-baseline justify-between gap-3 text-body-sm">
			<span class="font-medium {view.resolved ? '' : 'text-destructive'}">{view.name}</span>
			{#if view.amount}
				<span class="shrink-0 text-caption text-text-muted tabular-nums">{view.amount}</span>
			{/if}
		</p>
		{#if view.group}
			<p class="text-caption text-text-muted">{view.group}</p>
		{/if}
		{#if !view.resolved}
			<div class="pt-2">
				<FieldBubble
					id="step-unresolved-{stepId}"
					arrow="none"
					problem={app(m.editor_reference_unresolved(), m.editor_reference_unresolved_how())}
				/>
			</div>
		{/if}
		<ActionBar
			actions={[
				{
					label: m.editor_reference_change(),
					icon: Pencil,
					look: 'plain',
					run: () => onchange(ref.word)
				},
				{
					label: m.editor_reference_remove_action(),
					icon: Unlink,
					look: 'danger',
					run: () => onunlink(ref.word)
				}
			]}
		/>
	{:else if repeat !== null}
		{@const word = repeat}
		<!-- Nothing to decide here, but noticed as much as the cards that ask something. -->
		<p class="flex items-center gap-1.5 text-body-sm font-medium text-primary">
			<Info class="size-3.5 shrink-0" aria-hidden="true" />
			{word}
		</p>
		<p class="mt-0.5 text-caption">{m.editor_reference_repeat({ word })}</p>
	{:else if time !== null}
		{@const shown = time}
		<!-- A time's card has no "Change": a wrong time is removed and marked again. -->
		<p class="flex items-center gap-1.5 text-body-sm font-medium text-time-foreground tabular-nums">
			<Timer class="size-3.5 shrink-0" aria-hidden="true" />
			{formatDuration(shown)}
		</p>
		{#if stored}
			<ActionBar
				actions={[
					{
						label: m.editor_reference_remove_action(),
						icon: X,
						look: 'danger',
						run: () => onremovetime(shown.phrase)
					}
				]}
			/>
		{:else}
			<ActionBar
				actions={[
					{
						label: m.editor_reference_dismiss_action(),
						icon: X,
						look: 'plain',
						run: () => ondismiss(shown.phrase)
					},
					{
						label: m.editor_reference_accept_action(),
						icon: Check,
						look: 'positive',
						run: () => onaccepttime(shown)
					}
				]}
			/>
		{/if}
	{/if}
{/snippet}
