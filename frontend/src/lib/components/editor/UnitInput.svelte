<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { m } from '#lib/paraglide/messages.js';
	import { keepFocus } from '#lib/ui/keep-focus.js';
	import { unitOptions, unitSuggestions } from '#lib/recipe/units.js';

	// Free text with a list of suggestions, drawn by the app rather than the
	// browser: a native datalist cannot be styled, shows nothing over a value
	// that already matches, does not reopen on a second tap and on iOS lives
	// in the keyboard bar. The listbox follows TagInput's pattern.
	let {
		value = $bindable(''),
		id,
		class: fieldClass = '',
		labeled = false,
		enterkeyhint,
		onkeydown,
		oninput,
		...aria
	}: {
		value?: string;
		/** Id of the text field; also the prefix for the listbox and its options. */
		id: string;
		/** The row's field classes, so the unit looks like its neighbors. */
		class?: string;
		/**
		 * Set inside the ingredient row: a visible `<label for={id}>` names the
		 * field (no `aria-label`, no placeholder), and the chevron is narrow until
		 * the row's `@container` is `@xl`, so "Stück" and "Prise" show whole in the
		 * ~92px a phone leaves the unit.
		 */
		labeled?: boolean;
		/** What a phone keyboard's Enter key shows. */
		enterkeyhint?: 'next' | 'done' | 'enter';
		/** The row's own keys (Backspace in an empty row), for whatever the list does not take. */
		onkeydown?: (event: KeyboardEvent) => void;
		/** The unit changed, typed or picked from the list. */
		oninput?: () => void;
	} & Pick<HTMLInputAttributes, 'aria-invalid' | 'aria-describedby'> = $props();

	let input = $state<HTMLInputElement>();
	let open = $state(false);
	/** False right after opening, so the list starts complete; typing narrows it. */
	let typed = $state(false);
	/** -1 means "nothing chosen yet", so Enter keeps what was typed. */
	let highlighted = $state(-1);

	// The chevron stands at the bottom right of the counted box the field
	// sits in: the box's line ends where the chevron begins
	// (`--limit-tip-inset`, see LimitEdge), measured, as the toggle's width
	// follows the row's container.
	let toggle = $state<HTMLButtonElement>();
	let toggleWidth = $state(0);
	$effect(() => {
		const box = input?.closest<HTMLElement>('[data-limit-box]');
		const chevron = toggle?.querySelector('svg');
		if (!box || !chevron || toggleWidth === 0) return;
		const inset = box.getBoundingClientRect().right - chevron.getBoundingClientRect().left;
		box.style.setProperty('--limit-tip-inset', `${Math.round(inset)}px`);
		return () => box.style.removeProperty('--limit-tip-inset');
	});

	const units = unitSuggestions();
	const options = $derived(unitOptions(units, value, typed));
	const listboxOpen = $derived(open && options.length > 0);

	$effect(() => {
		if (!listboxOpen || highlighted < 0) {
			return;
		}
		document.getElementById(`${id}-option-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
	});

	/** Every way in opens the whole list, with the current unit marked. */
	function openList() {
		open = true;
		typed = false;
		const current = value.trim().toLowerCase();
		highlighted = units.findIndex((unit) => unit.toLowerCase() === current);
	}

	function close() {
		open = false;
		highlighted = -1;
	}

	// A pick is an edit like typing: it goes through the field's own input
	// event, so whatever listens on the form (a refusal leaving the field)
	// hears it too.
	function pick(unit: string) {
		if (input) {
			input.value = unit;
			input.dispatchEvent(new Event('input', { bubbles: true }));
		}
		close();
	}

	function handleKeydown(event: KeyboardEvent) {
		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				if (!listboxOpen) {
					openList();
				} else {
					highlighted = (highlighted + 1) % options.length;
				}
				return;
			case 'ArrowUp':
				event.preventDefault();
				if (!listboxOpen) {
					openList();
				} else {
					highlighted = (highlighted - 1 + options.length) % options.length;
				}
				return;
			case 'Enter':
				if (listboxOpen && highlighted >= 0) {
					event.preventDefault();
					pick(options[highlighted]);
					return;
				}
				close();
				break;
			case 'Escape':
				if (listboxOpen) {
					// Only dismisses the list; swallowed so it does not also reach
					// the editor's discard guard.
					event.preventDefault();
					event.stopPropagation();
					close();
					return;
				}
				break;
			case 'Tab':
				close();
				break;
		}
		onkeydown?.(event);
	}
</script>

<div class="relative min-w-0">
	<input
		{id}
		bind:this={input}
		bind:value
		oninput={() => {
			open = true;
			typed = true;
			highlighted = -1;
			oninput?.();
		}}
		onfocus={() => {
			// A field the editor reveals (a save pointing at it) is focused
			// with `data-quiet`: the list would cover the bubble explaining it.
			if (input?.dataset.quiet !== undefined) {
				delete input.dataset.quiet;
				return;
			}
			openList();
		}}
		onclick={() => {
			// A second tap on a field that kept its focus fires no focus event.
			if (!listboxOpen) {
				openList();
			}
		}}
		onblur={close}
		onkeydown={handleKeydown}
		type="text"
		autocomplete="off"
		autocapitalize="off"
		{enterkeyhint}
		spellcheck="false"
		role="combobox"
		aria-expanded={listboxOpen}
		aria-controls="{id}-listbox"
		aria-autocomplete="list"
		aria-activedescendant={listboxOpen && highlighted >= 0
			? `${id}-option-${highlighted}`
			: undefined}
		aria-label={labeled ? undefined : m.editor_ingredient_unit()}
		placeholder={labeled ? undefined : m.editor_ingredient_unit()}
		class="{fieldClass} {labeled ? 'pr-5.5 @xl:pr-9' : 'pr-9 max-md:pr-11'}"
		{...aria}
	/>
	<button
		type="button"
		tabindex="-1"
		bind:this={toggle}
		bind:offsetWidth={toggleWidth}
		aria-label={m.editor_unit_show_suggestions()}
		{@attach keepFocus()}
		onclick={() => {
			// Not on pointerdown: a finger that lands here may be starting a
			// scroll, and only a tap ends in a click.
			if (document.activeElement !== input) {
				input?.focus();
			} else if (listboxOpen) {
				close();
			} else {
				openList();
			}
		}}
		class="absolute inset-y-0 right-0 flex items-center justify-center text-text-muted {labeled
			? 'w-4.5 @xl:w-9'
			: 'w-9 max-md:w-11'}"
	>
		<ChevronDown
			class="size-4 transition-transform motion-reduce:transition-none {listboxOpen
				? 'rotate-180'
				: ''}"
			aria-hidden="true"
		/>
	</button>
	{#if listboxOpen}
		<!-- The frame is rounded and clips; the list scrolls inside its padding,
		     so its scrollbar runs on the straight part of the edge (as SearchBar).
		     A labeled field sits 2px inside its fieldset (border plus padding,
		     whether resting or focused), so the list reaches out by that much to
		     share the visible edges, and sits the 6px below them that popovers use. The options' text starts
		     where the field's value does: 15px in for a labeled field, 13px from @xl (2px
		     inset plus its 13px padding), 13px for a plain one, less the
		     frame's 7px of border and padding. In a counted box the list
		     opens below the count's room (see the styles). -->
		<div
			class="list absolute z-30 overflow-hidden rounded-2xl border border-popover-border bg-popover px-1.5 py-2 shadow-dialog {labeled
				? '-inset-x-0.5 top-full mt-2'
				: 'inset-x-0 top-full mt-1.5'}"
		>
			<ul
				id="{id}-listbox"
				role="listbox"
				aria-label={m.editor_unit_suggestions()}
				{@attach keepFocus()}
				class="max-h-60 overflow-y-auto overscroll-contain"
			>
				{#each options as unit, index (unit)}
					<!-- The keys belong to the field, which drives the options through
					     aria-activedescendant; the click is the pointer's way in. -->
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<li
						id="{id}-option-{index}"
						role="option"
						aria-selected={index === highlighted}
						onclick={() => pick(unit)}
						class="flex h-10 cursor-pointer items-center rounded-sm text-body-sm {labeled
							? 'px-2 @xl:px-1.5'
							: 'px-1.5'} {index === highlighted ? 'bg-popover-highlight font-semibold' : ''}"
					>
						{unit}
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>

<style>
	/* The count hangs about 12px below the box's edge, ring included. */
	:global([data-limit-box]:has(> [data-limit-pill])) .list {
		margin-top: 1rem;
	}
</style>
