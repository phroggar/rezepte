<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { Label } from 'bits-ui';
	import Plus from '@lucide/svelte/icons/plus';
	import TagIcon from '@lucide/svelte/icons/tag';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import LimitEdge from '#lib/components/ui/LimitEdge.svelte';
	import { backOut, cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fly, scale } from 'svelte/transition';
	import { listTags } from '#lib/api/recipes.js';
	import TagChip from '#lib/components/ui/TagChip.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { MAX_TAGS, normalizeTag } from '#lib/recipe/form.js';
	import { matchedPart } from '#lib/recipe/step-references.js';
	import { tagSuggestions, tagToCommit } from '#lib/recipe/tag-suggestions.js';
	import { check, checkCount } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { fitAboveKeyboard, softKeyboard } from '#lib/visible-area.js';

	let {
		tags = $bindable([]),
		problem = null,
		problemName,
		changed = false,
		id = 'editor-tags'
	}: {
		tags?: string[];
		/** What the form shows on the tags now: the list, or one tag (`problemName`). */
		problem?: Problem | null;
		/** The tag `problem` is about, leading its bubble. */
		problemName?: string;
		/** The tags differ from the saved ones: the box wears the changed frame (`data-changed`, app.css). */
		changed?: boolean;
		/** Id of the text field; also the prefix for the listbox and its options. */
		id?: string;
	} = $props();

	let query = $state('');
	let known = $state<string[]>([]);
	/** How many recipes carry each known tag, shown at the end of its row. */
	let counts = $state(new Map<string, number>());
	let open = $state(false);
	/** -1 means "no row highlighted", so Enter and a comma commit nothing. */
	let highlighted = $state(-1);
	/** Read out by the live region when a tag goes on or comes off. */
	let announcement = $state('');

	// Wherever a software keyboard comes up (`softKeyboard`: a phone, or a
	// touch screen at any width): on focus the label scrolls up to just
	// under the 60px editor bar (the bar's `scroll-padding-top`, and
	// `scroll-mt-2` puts its box 8px below), so the suggestions get the room
	// above the keyboard and the whole field stays in sight.
	let wrapper = $state<HTMLDivElement>();

	const atLimit = $derived(tags.length >= MAX_TAGS);
	// A typed tag over its length shows at once and is not taken; a full
	// list says so beside a field that stays, so the focus has somewhere to
	// be and Backspace can still take the last tag off.
	const typed = $derived(check(normalizeTag(query), { maxLength: rules.recipe.tag.maxLength }));
	const full = $derived.by((): Problem | null => {
		const count = checkCount(tags.length, rules.recipe.tags);
		return count && { ...count, why: m.editor_tag_limit_reached({ count: MAX_TAGS }) };
	});
	const shown = $derived(typed ?? problem ?? full);
	const shownName = $derived(typed ? undefined : problem ? problemName : undefined);
	const invalid = $derived(shown?.severity === 'error');
	const CHIP_DURATION = $derived(prefersReducedMotion.current ? 0 : 200);
	const suggestions = $derived(tagSuggestions({ query, known, selected: tags }));

	/** The existing tags first, creating one last (see `tagSuggestions`). */
	const rows = $derived(suggestions.options);
	// Closed while the typed tag is over its length: none of its rows could
	// be taken, and the list would cover the bubble saying why.
	const listboxOpen = $derived(open && rows.length > 0 && !atLimit && !typed);

	// Set by a pointer's highlight, which must not scroll the list: the row
	// would slide away under a still pointer. Not `$state`: nothing renders
	// from it.
	let pointed = false;
	/** Where the pointer last moved, so a scroll under a still pointer
	 * (which some browsers answer with a pointermove) moves no highlight. */
	let lastPointer = '';

	// The list scrolls once it outgrows its height, so arrowing past the
	// visible rows has to bring the chosen one along.
	$effect(() => {
		if (!listboxOpen || highlighted < 0 || pointed) {
			pointed = false;
			return;
		}
		document.getElementById(`${id}-option-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
	});

	// Suggestions are a convenience - if the tag list can't be fetched the
	// field still takes free text, so the error is swallowed rather than
	// turned into a toast the user can do nothing about.
	onMount(() => {
		void listTags()
			.then((items) => {
				known = items.map((tag) => normalizeTag(tag.name));
				counts = new Map(items.map((tag) => [normalizeTag(tag.name), tag.count]));
			})
			.catch(() => {});
	});

	// After a pick the focus stays in the field and the list stays open on
	// the tags still left, the first one highlighted, so the next can be
	// browsed and taken without typing. A tag over its length is not taken:
	// its bubble is already showing why.
	function add(candidate: string) {
		const tag = normalizeTag(candidate);
		if (check(tag, { maxLength: rules.recipe.tag.maxLength }) !== null) {
			return;
		}
		query = '';
		if (tag !== '' && !tags.includes(tag) && !atLimit) {
			tags = [...tags, tag];
			announcement = m.editor_tag_added({ tag });
		}
		open = !atLimit;
		highlighted = open && rows.length > 0 ? 0 : -1;
	}

	// The pointer moves the same highlight the keys do, as in any listbox;
	// leaving the list keeps it where it was, as a menu does. Only a real
	// move counts (see `lastPointer`).
	function point(event: PointerEvent, index: number) {
		const at = `${event.clientX},${event.clientY}`;
		if (event.pointerType !== 'mouse' || at === lastPointer || index === highlighted) {
			lastPointer = at;
			return;
		}
		lastPointer = at;
		pointed = true;
		highlighted = index;
	}

	function remove(tag: string) {
		tags = tags.filter((entry) => entry !== tag);
		announcement = m.editor_tag_removed({ tag });
	}

	// Typing highlights what Enter takes - the first existing tag that
	// matches, creating only when none does - so the list shows what the
	// key does. Creating is the last row, reached by arrow or tap.
	function handleInput() {
		open = true;
		highlighted = suggestions.preferred;
	}

	function handleFocus() {
		open = true;
		highlighted = suggestions.preferred;
		if (softKeyboard.current) {
			wrapper?.scrollIntoView({
				block: 'start',
				behavior: prefersReducedMotion.current ? 'auto' : 'smooth'
			});
		}
	}

	// On a computer the field can sit low in the window, the list then
	// running past its bottom: the page scrolls just far enough to show it.
	// Not over a software keyboard, where the focus scroll has already made the room and
	// an instant scroll here would cut its smooth one short.
	function revealList(node: HTMLElement) {
		if (!softKeyboard.current) {
			node.scrollIntoView({ block: 'nearest' });
		}
	}

	// Over a software keyboard the list ends 12px above it, cut through a row so
	// it shows that it scrolls (`fitAboveKeyboard`), and never over `max-h-48`.
	function fit(node: HTMLElement) {
		if (!softKeyboard.current) {
			return;
		}
		// Read so the list is fitted again when a chip goes on (a new row of
		// chips moves the list down without a scroll or a resize) and when
		// the rows change; after the DOM has them.
		void tags.length;
		void rows;
		let stop: (() => void) | undefined;
		let gone = false;
		tick().then(() => {
			// 12rem, `max-h-48`, at the reader's text size.
			const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
			if (!gone) stop = fitAboveKeyboard(node, 12 * rem);
		});
		return () => {
			gone = true;
			stop?.();
		};
	}

	// Leaving the field - Tab, a tap elsewhere, closing the keyboard, or
	// Save - commits nothing (`tagToCommit`): a tag goes on only when it is
	// chosen. The typed text stays in the field, uncommitted, so nothing is
	// lost and nothing is created behind the user's back; coming back opens
	// the list on it again. Save reads only `tags`, never this text.
	function leave() {
		open = false;
		highlighted = -1;
	}

	// A click on the field while it already has focus opens or closes the
	// list, as in the WAI-ARIA editable combobox pattern: the way to close it
	// on a phone without leaving the field. The click that focuses the field
	// only opens it (`handleFocus`). Typing opens it again.
	let focusedBeforePress = false;

	function toggle() {
		if (!focusedBeforePress) {
			return;
		}
		open = !open;
		highlighted = open ? suggestions.preferred : -1;
	}

	function handleKeydown(event: KeyboardEvent) {
		switch (event.key) {
			case 'ArrowDown':
				if (rows.length > 0) {
					event.preventDefault();
					open = true;
					highlighted = (highlighted + 1) % rows.length;
				}
				break;
			case 'ArrowUp':
				if (rows.length > 0) {
					event.preventDefault();
					open = true;
					highlighted = (highlighted - 1 + rows.length) % rows.length;
				}
				break;
			case 'Enter':
			case ',': {
				event.preventDefault();
				// A comma does what Enter does: it takes the highlighted row, so
				// the two keys never disagree about which tag goes on. With no
				// row highlighted it takes nothing - creating is a choice too.
				const tag = tagToCommit(event.key === ',' ? 'comma' : 'enter', rows, highlighted);
				if (tag !== null) {
					add(tag);
				}
				break;
			}
			case 'Escape':
				if (listboxOpen) {
					// The first Escape only dismisses the suggestions and clears
					// the typed text; swallowed so it doesn't also reach the
					// editor's discard guard.
					event.preventDefault();
					event.stopPropagation();
					query = '';
					open = false;
					highlighted = -1;
				}
				break;
			case 'Backspace':
				if (query === '' && tags.length > 0) {
					event.preventDefault();
					remove(tags[tags.length - 1]);
				}
				break;
		}
	}
</script>

<div bind:this={wrapper} class="scroll-mt-2 space-y-1.5" data-error-key="tags">
	<Label.Root for={id} class="block text-caption font-semibold"
		>{m.editor_section_tags()}</Label.Root
	>
	<!-- A flow root, so the room the field keeps for its count (app.css)
	     stays inside and the list opens below the count. -->
	<div class="relative flow-root">
		<!-- Focused, the field looks like `ui/Input` focused: the border turns
		     primary (destructive with an error) and the 2px ring sits 2px
		     outside. Keyed to the text field, not to `focus-within`, so a
		     chip's × keeps its own focus ring and leaves the field quiet. -->
		<div
			data-limit-box
			data-changed={changed || undefined}
			class="relative flex min-h-11 flex-wrap items-center gap-3 rounded-md border bg-surface-elevated px-2 py-1.5 transition has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 md:gap-1.5 {invalid
				? 'field-invalid has-[input:focus]:border-destructive has-[input:focus-visible]:outline-destructive'
				: 'border-border has-[input:focus]:border-primary has-[input:focus-visible]:outline-primary'}"
			style:--limit-border={invalid ? '1.5px' : '1px'}
		>
			<!-- A chip springs in when it is added. No flip when one goes: the
			     field after the chips reflows at once, and chips sliding after
			     it ran over its placeholder. The tags the recipe came with are
			     simply there: a local intro does not play on the first render.
			     Chips stand 12px apart both ways on a phone, room for each ×'s
			     hit area without reaching a neighbor (see `TagChip`), 6px from md. -->
			{#each tags as tag (tag)}
				<span
					in:scale={{ start: 0.9, duration: CHIP_DURATION, easing: backOut }}
					class="inline-flex"
				>
					<TagChip
						label={tag}
						removable
						removeLabel={m.editor_tag_remove({ tag })}
						onremove={() => remove(tag)}
					/>
				</span>
			{/each}
			<!-- Full, the field leaves the flow and takes no room: the chips are the
			     field, and it stays focusable, Backspace taking the last tag. On a
			     phone the text field is a 44px target that reaches into the box's
			     padding, so the box keeps its neighbors' height. -->
			<input
				{id}
				bind:value={query}
				oninput={handleInput}
				onkeydown={handleKeydown}
				onfocus={handleFocus}
				onblur={leave}
				onpointerdown={(event) =>
					(focusedBeforePress = document.activeElement === event.currentTarget)}
				onclick={toggle}
				type="text"
				autocomplete="off"
				autocapitalize="none"
				enterkeyhint="done"
				spellcheck="false"
				role="combobox"
				aria-expanded={listboxOpen}
				aria-controls="{id}-listbox"
				aria-autocomplete="list"
				aria-activedescendant={listboxOpen && highlighted >= 0
					? `${id}-option-${highlighted}`
					: undefined}
				readonly={atLimit}
				aria-disabled={atLimit ? 'true' : undefined}
				aria-invalid={invalid ? 'true' : undefined}
				aria-describedby={shown ? `${id}-error` : `${id}-hint`}
				placeholder={atLimit ? undefined : m.editor_tag_add_placeholder()}
				class="bg-transparent text-input text-text outline-none placeholder:text-text-muted {atLimit
					? 'absolute size-0 p-0'
					: '-my-1.5 min-h-11 min-w-32 flex-1 px-2 py-1 md:my-0 md:min-h-0'}"
			/>
			<LimitEdge value={normalizeTag(query)} rule={rules.recipe.tag} {id} />
		</div>
		{#if listboxOpen}
			<!-- Read like the overview's search (SearchBar): an existing tag is a
			     tag icon, its name with the typed part bold, a dotted leader and
			     how many recipes carry it. Creating one is an action, not a pick,
			     and looks it: the last row, under a rule (a ::before above the
			     row, so the highlight keeps its round corners), a filled
			     `primary` plus, the verb in `accent-foreground` (`primary` text
			     fell below 4.5:1 on the highlight) and the new tag drawn as the
			     chip it will become. The highlight is `background` in light and a
			     7% tint of the text in dark, where `background` lies below the
			     popover and read as a hole rather than a lift. Icons and text line
			     up with the field's text: 1px border, 6px frame and 10px row
			     padding match the field's 1px border and 2 x 8px padding.
			     The frame is rounded and clips; the list scrolls inside its
			     padding, so its scrollbar runs on the straight part of the edge.
			     It drops into place as it opens and goes at once, as SearchBar's
			     does; under reduced motion it only fades. -->
			<div
				{@attach revealList}
				in:fly={{
					y: prefersReducedMotion.current ? 0 : -4,
					duration: prefersReducedMotion.current ? 0 : 140,
					easing: cubicOut
				}}
				class="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-2xl border border-popover-border bg-popover px-1.5 py-2 shadow-dialog"
			>
				<!-- Out of the tab order: Chromium makes a scrolling box a Tab stop
				     of its own, so Tab left the field for the list, the field's
				     blur closed it, and the focus fell to <body>. -->
				<ul
					id="{id}-listbox"
					role="listbox"
					tabindex="-1"
					aria-label={m.editor_tag_suggestions()}
					onpointerdown={(event) => {
						// Keeps focus in the field so `onblur` doesn't close the
						// list before the option's handler runs. On the list
						// itself, so its scrollbar is covered too.
						event.preventDefault();
					}}
					{@attach fit}
					class="max-h-48 overflow-y-auto overscroll-contain md:max-h-64"
				>
					{#each rows as row, index (row.isNew ? `new:${row.name}` : row.name)}
						<!-- The keys belong to the field, which drives the options through
						     aria-activedescendant; the click is the pointer's way in. It
						     waits for the click because a swipe through the list never
						     produces one. -->
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<li
							id="{id}-option-{index}"
							role="option"
							aria-selected={index === highlighted}
							aria-label={row.isNew ? m.editor_tag_create_label({ name: row.name }) : undefined}
							onclick={() => add(row.name)}
							onpointermove={(event) => point(event, index)}
							class="flex min-h-11 cursor-pointer gap-2.5 rounded-lg px-2.5 text-body {index ===
							highlighted
								? 'bg-popover-highlight'
								: ''} {row.isNew ? 'items-center py-2' : 'items-start py-2.5'} {row.isNew &&
							rows.length > 1
								? 'relative mt-2 before:absolute before:inset-x-2.5 before:-top-1 before:h-px before:bg-popover-border'
								: ''}"
						>
							{#if row.isNew}
								<span
									aria-hidden="true"
									class="grid size-5 shrink-0 place-items-center rounded-pill bg-primary text-primary-foreground"
								>
									<Plus class="size-3.5" strokeWidth={3} />
								</span>
								<span class="shrink-0 font-semibold text-accent-foreground"
									>{m.editor_tag_create()}</span
								>
								<span class="flex min-w-0"><TagChip label={row.name} /></span>
							{:else}
								{@const parts = matchedPart(row.name, query) ?? {
									before: row.name,
									hit: '',
									after: ''
								}}
								<span class="mt-0.5 grid size-5 shrink-0 place-items-center">
									<TagIcon class="size-4 text-text-muted" aria-hidden="true" />
								</span>
								<span class="line-clamp-2 min-w-0 [overflow-wrap:anywhere]"
									>{parts.before}<b class="font-bold">{parts.hit}</b>{parts.after}</span
								>
								{#if counts.has(row.name)}
									<span
										aria-hidden="true"
										class="mb-1.5 min-w-4 flex-1 self-end border-b-2 border-dotted border-handle"
									></span>
									<span class="self-end text-body-sm text-text-muted">{counts.get(row.name)}</span>
								{/if}
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</div>
	<p class="sr-only" aria-live="polite">{announcement}</p>
	{#if shown}
		<div class="pt-0.5">
			<FieldBubble
				id="{id}-error"
				problem={shown}
				name={shownName}
				copy={{ tooLong: m.editor_tag_too_long_how() }}
			/>
		</div>
	{:else}
		<p id="{id}-hint" class="text-micro text-text-muted">{m.editor_tag_hint()}</p>
	{/if}
</div>
