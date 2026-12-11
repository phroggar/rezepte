<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { entryLabel, matchedPart } from '#lib/recipe/step-references.js';
	import { CELL } from './link-list';
	import type { PickerState } from './picker-state.svelte';
	import { follow } from './popup-position';

	let {
		picker,
		stepId,
		oncancel
	}: {
		/** The step's picker, which this draws while its list is open. */
		picker: PickerState;
		/** The step's client id, which the list's ids are built from. */
		stepId: string;
		/** Escape in the manual picker's query field: close it and hand the caret back to the step. */
		oncancel: () => void;
	} = $props();

	/** The list scrolls, so the arrow keys have to bring the row they reach into view. */
	$effect(() => {
		if (!picker.list) return;
		picker.box
			?.querySelector(`#ref-picker-${stepId}-${picker.list.active}`)
			?.scrollIntoView({ block: 'nearest' });
	});

	/**
	 * Follows the caret when the page moves under it, and only then: the list
	 * changing is deliberately not a reason to re-place. The side is chosen
	 * again on the way, since a scroll or the on-screen keyboard coming up can
	 * take the room it was chosen for - the keyboard resizes only the visual
	 * viewport, so that is listened to as well.
	 */
	$effect(() => {
		if (picker.anchor === null) return;
		return follow(() => {
			if (picker.anchor) picker.openAt(picker.anchor.rect);
		});
	});

	/**
	 * The query field's keys, matching what the suggestion plugin does for the
	 * `@` flow: the arrows walk the list, Enter takes the active row, Escape
	 * gives up. Enter is prevented rather than passed on because the field
	 * sits inside the recipe form, where the default is a submit.
	 */
	function manualKeys(event: KeyboardEvent) {
		const open = picker.list;
		if (open === null) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			oncancel();
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			if (open.items.length > 0) picker.choose(open.active);
			return;
		}
		if (picker.walk(event.key)) event.preventDefault();
	}

	/**
	 * Anything that takes focus out of the query field closes the popup -
	 * clicking elsewhere, or tabbing on. Choosing a row never gets here: the
	 * rows answer to `mousedown` with the default prevented, so the field
	 * keeps focus until the link is made.
	 */
	function manualBlur() {
		if (picker.list?.word != null) picker.close();
	}
</script>

{#if picker.list}
	{@const list = picker.list}
	<!--
		The rows never take focus: in the `@` flow the caret stays in the step
		while the arrow keys walk the list, and in the manual flow the query
		field above holds it. That is why they answer to `mousedown` with the
		default prevented rather than to a click, and why they carry
		`tabindex="-1"`. Leaving them tabbable would put a row in the tab order
		that only a mouse can operate - both flows intercept the arrows and
		Enter, so the keyboard never reaches them anyway.
	-->
	<div
		bind:this={picker.box}
		class="fixed z-50 flex w-72 max-w-[calc(100%-1rem)] flex-col overflow-hidden rounded-2xl border border-popover-border bg-popover shadow-dialog [--bar-line:var(--color-popover-border)]"
		style="left: {picker.at.left}px; {picker.at.top === null
			? `bottom: ${picker.at.bottom}px`
			: `top: ${picker.at.top}px`}; max-height: {picker.at.maxHeight}px"
	>
		{#if list.word !== null}
			<!--
				The manual flow's query field. The `@` flow's query is the text
				typed after the `@` and needs no field; this one has no such
				text, and without a field the list would stop at the rows that
				fit. It names the word the link will attach to as well, so a
				caret that grew out to a word the author did not mean is
				visible before anything is linked.
			-->
			<div class="shrink-0 border-b border-border px-3.5 py-2">
				<p class="mb-1 text-caption text-text-muted">
					{m.editor_reference_link_for({ word: list.word })}
				</p>
				<input
					bind:this={picker.field}
					type="text"
					role="combobox"
					autocomplete="off"
					aria-expanded="true"
					aria-controls="ref-picker-{stepId}"
					aria-activedescendant={list.items.length > 0
						? `ref-picker-${stepId}-${list.active}`
						: undefined}
					aria-label={m.editor_reference_link_for({ word: list.word })}
					placeholder={m.editor_reference_search()}
					value={picker.query}
					oninput={(event) => picker.narrow(event.currentTarget.value)}
					onkeydown={manualKeys}
					onblur={manualBlur}
					class="h-11 w-full rounded-md border border-border bg-surface px-2 text-input focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
				/>
			</div>
		{/if}
		<div
			role="listbox"
			id="ref-picker-{stepId}"
			aria-label={m.editor_reference_picker()}
			class="m-1 grid max-h-64 min-h-0 gap-0.5 overflow-y-auto overscroll-contain rounded-[calc(var(--radius-md)-5px)]"
		>
			<!--
				Each row as the list under a step reads (`CELL`): the name with
				its group beside it - what tells two "Salz" apart - and the
				amount at the right end, dropping under the name when both do
				not fit. The active row is an inset, rounded fill inside the
				popup's own rounding, with the text left in its colors. The
				list is inset and rounded too, so a scrollbar that takes room
				(Windows, or macOS set to show them) stays inside the frame
				rather than running square over its border and corners. Both
				radii are the frame's less its border and the inset (1px + 4px),
				so the curves run parallel.
			-->
			{#each list.items as item, at (item.ingredientId)}
				{@const part = matchedPart(item.name, list.query)}
				<button
					type="button"
					role="option"
					tabindex={-1}
					id="ref-picker-{stepId}-{at}"
					aria-selected={at === list.active}
					aria-label={entryLabel(item)}
					onmousedown={(event) => {
						event.preventDefault();
						picker.choose(at);
					}}
					class="flex min-h-11 w-full items-center rounded-[calc(var(--radius-md)-5px)] px-2.5 py-1 text-left text-body-sm transition {at ===
					list.active
						? 'bg-accent'
						: 'hover:bg-surface'}"
				>
					<span class="{CELL} w-full">
						<span class="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
							<!-- The letters typed, bold and in the primary color within the name: why
							     this row matched, the same orange on every row. On the active row's
							     fill it stays under 4.5:1 (3.8 light, 4.1 dark) by the owner's
							     choice: two letters in a row the fill already marks, where a second,
							     darker orange read as another color. -->
							<span class="text-text {part ? '' : 'font-medium'}"
								>{#if part}{part.before}<b class="font-bold text-primary">{part.hit}</b
									>{part.after}{:else}{item.name}{/if}</span
							>
							{#if item.group}
								<span class="text-caption text-text-muted">{item.group}</span>
							{/if}
						</span>
						{#if item.amount}
							<span class="text-caption whitespace-nowrap text-text-muted tabular-nums"
								>{item.amount}</span
							>
						{/if}
					</span>
				</button>
			{:else}
				<p class="px-2.5 py-2 text-body-sm text-text-muted">{m.editor_reference_no_match()}</p>
			{/each}
		</div>
	</div>
{/if}
