import { tick } from 'svelte';
import type { SuggestionProps } from '@tiptap/suggestion';
import { m } from '#lib/paraglide/messages.js';
import { matchEntries, type PickerEntry } from '#lib/recipe/step-references.js';
import {
	PICKER_MAX_HEIGHT,
	PICKER_WIDTH,
	drawnWidth,
	pickerPlacement,
	pickerSide,
	visibleArea,
	type Placement
} from './popup-position';

/** The open ingredient picker's list. */
export type PickerList = {
	items: PickerEntry[];
	active: number;
	/** Takes the chosen entry: back to the suggestion plugin, or into a link. */
	command: (entry: PickerEntry) => void;
	/**
	 * The word a manual link will attach to, and null while `@` drives the
	 * popup - that flow inserts the ingredient's own name, so it has no
	 * word until it has chosen one. It is also what the two modes are told
	 * apart by: only the manual one carries a query field of its own.
	 */
	word: string | null;
	/** What was typed to narrow the list, whose letters each row sets bold. */
	query: string;
};

/**
 * Where the popup sits, decided when it opens and then left alone.
 *
 * `side` above all: recomputing it from the list's current height made the
 * popup flip from above the caret to below it the moment a query narrowed
 * the list, which is movement the author did not ask for while they are
 * reading. It is decided once, from the room around the caret and the
 * popup's maximum height, and holds for as long as this picker is open.
 */
type PickerAnchor = {
	/** The caret's rectangle, re-read when the window scrolls or resizes. */
	rect: () => DOMRect | null;
	side: 'above' | 'below';
};

/**
 * The ingredient picker of one step, in both its flows: `@` typed in the
 * step (the suggestion plugin drives it) and "Link word" (the manual flow,
 * with a query field of its own). `IngredientPicker` draws it.
 */
export class PickerState {
	/** The list while the picker is open, and null while it is closed. */
	list = $state<PickerList | null>(null);
	anchor = $state<PickerAnchor | null>(null);
	at = $state<Placement>({ left: 0, top: 0, bottom: null, maxHeight: PICKER_MAX_HEIGHT });
	/** What the manual picker's query field holds, and the field itself. */
	query = $state('');
	field = $state<HTMLInputElement | null>(null);
	box = $state<HTMLElement | null>(null);
	/** What the live region says while the picker is open. */
	status = $derived.by(() => {
		if (this.list === null) return '';
		if (this.list.items.length === 0) return m.editor_reference_no_match();
		return this.list.items.length === 1
			? m.editor_reference_picker_status_one()
			: m.editor_reference_picker_status({ count: this.list.items.length });
	});

	#entries: () => PickerEntry[];

	/** `entries` is every ingredient the picker may offer, read when a list is made. */
	constructor(entries: () => PickerEntry[]) {
		this.#entries = entries;
	}

	/** Opens the `@` flow's popup at the caret the suggestion plugin hands over. */
	start(props: SuggestionProps<PickerEntry, PickerEntry>) {
		if (props.clientRect == null) this.anchor = null;
		else this.openAt(props.clientRect);
		this.update(props, true);
	}

	/** Takes the `@` flow's narrowed list without touching where the popup sits. */
	update(props: SuggestionProps<PickerEntry, PickerEntry>, reset: boolean) {
		const previous = reset ? null : this.list;
		this.list = {
			items: props.items,
			active:
				previous === null ? 0 : Math.min(previous.active, Math.max(0, props.items.length - 1)),
			command: props.command,
			word: null,
			query: props.query
		};
	}

	/** Opens the manual picker for `word`, at `rect`, linking what is chosen through `command`. */
	openManual(word: string, rect: () => DOMRect | null, command: (entry: PickerEntry) => void) {
		this.query = '';
		this.list = { items: matchEntries(this.#entries(), ''), active: 0, command, word, query: '' };
		this.openAt(rect);
		void tick().then(() => this.field?.focus());
	}

	/** Narrows the manual list, leaving the popup where it sits. */
	narrow(query: string) {
		this.query = query;
		const open = this.list;
		if (open === null) return;
		open.items = matchEntries(this.#entries(), query);
		open.query = query;
		open.active = Math.min(open.active, Math.max(0, open.items.length - 1));
	}

	choose(at: number) {
		const item = this.list?.items[at];
		if (this.list && item) this.list.command(item);
	}

	/** The arrows walk the open list, around its ends; whether `key` was one of them. */
	walk(key: string): boolean {
		const open = this.list;
		const delta = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
		const count = open?.items.length ?? 0;
		if (open === null || delta === 0 || count === 0) return false;
		open.active = (open.active + delta + count) % count;
		return true;
	}

	close() {
		this.list = null;
		this.anchor = null;
	}

	/** Fixes the side the popup sits on and places it there, for whichever flow opened it. */
	openAt(rect: () => DOMRect | null) {
		const at = rect();
		if (at === null) {
			this.anchor = null;
			return;
		}
		this.anchor = { rect, side: pickerSide(at, visibleArea()) };
		this.place();
	}

	/**
	 * Puts the popup at the caret, on the side `openAt` chose. `position:
	 * fixed` takes the client rect straight from the plugin, so no offset
	 * parent is involved.
	 */
	place() {
		const rect = this.anchor?.rect() ?? null;
		if (rect === null || this.anchor === null) return;
		this.at = pickerPlacement(
			rect,
			visibleArea(),
			this.anchor.side,
			drawnWidth(this.box, PICKER_WIDTH)
		);
	}
}
