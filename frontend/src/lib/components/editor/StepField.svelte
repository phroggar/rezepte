<script lang="ts">
	import { flushSync, tick, untrack } from 'svelte';
	import { Editor } from '@tiptap/core';
	import { Plugin, PluginKey } from '@tiptap/pm/state';
	import type { EditorView } from '@tiptap/pm/view';
	import { closeHistory } from '@tiptap/pm/history';
	import Suggestion, { exitSuggestion } from '@tiptap/suggestion';
	import { revealAbove } from '#lib/components/ui/BottomSheet.svelte';
	import type { StepTime } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';
	import {
		presentReferences,
		type FormGroup,
		type FormRef,
		type FormStep
	} from '#lib/recipe/form.js';
	import { firstWordMatch, inWord } from '#lib/recipe/references.js';
	import {
		dropAbsent,
		referenceExtension,
		STEP_WORDS,
		stepExtensions,
		stepText,
		textToDoc,
		wordsOf,
		type StepWords
	} from '#lib/recipe/step-doc.js';
	import {
		addReference,
		fitsWordLimit,
		MAX_WORD_LENGTH,
		matchEntries,
		proposals,
		removeReference,
		repeatAtCaret,
		wordAt,
		wordAtCaret,
		type Choice,
		type PickerEntry
	} from '#lib/recipe/step-references.js';
	import {
		addTime,
		caretTimePhrases,
		isMarked,
		overlapsAny,
		pendingTimes,
		presentTimes,
		removeTime
	} from '#lib/recipe/step-times.js';
	import { MAX_PHRASE_LENGTH } from '#lib/recipe/times.js';
	import {
		addPhoto,
		photoBlocker,
		removePhoto,
		withShownPhotos,
		type PhotoTile
	} from '#lib/recipe/step-photos.js';
	import { phone } from '#lib/ui/phone.svelte.js';
	import { excessStart } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';
	import FieldBubble from '../ui/FieldBubble.svelte';
	import LimitEdge from '../ui/LimitEdge.svelte';
	import IngredientPicker from './IngredientPicker.svelte';
	import { PickerState } from './picker-state.svelte';
	import {
		CARD_WIDTH,
		POPUP_MARGIN,
		cardPlacement,
		drawnWidth,
		follow,
		revealSoon,
		visibleArea,
		type Placement
	} from './popup-position';
	import { decorate, stepMarks } from './step-decorations';
	import StepLinks from './StepLinks.svelte';
	import StepPhotoPicker from './StepPhotoPicker.svelte';
	import StepRefCard from './StepRefCard.svelte';
	import { Tap } from './tap';
	import TimeMarkPopover from './TimeMarkPopover.svelte';

	let {
		step = $bindable(),
		index,
		groups,
		entries,
		tiles,
		problem,
		changed = false
	}: {
		/** The step being edited; its `text`, `references`, `times` and `photos` are written in place. */
		step: FormStep;
		/** Position in the list, for the field's label. Changes when steps are reordered. */
		index: number;
		/** The recipe's ingredient groups; the matcher and the picker read both
		 * their names and the client ids a link is anchored to. */
		groups: FormGroup[];
		/** Every ingredient the picker may offer, for the whole recipe. */
		entries: PickerEntry[];
		/** The recipe's photos a phrase may link to, as the images section shows them. */
		tiles: PhotoTile[];
		/** What the form shows on this step now, drawn as its bubble (`step-error-<id>`). */
		problem?: Problem | null;
		/** The text differs from the saved one: the box wears the changed frame (`data-changed`, app.css). */
		changed?: boolean;
	} = $props();

	const invalid = $derived(problem?.severity === 'error');
	// A fix takes its button away, so the focus goes back to the step's text.
	const shownProblem = $derived.by(() => {
		const fix = problem?.fix;
		if (!problem || !fix) return problem;
		return {
			...problem,
			fix: {
				...fix,
				apply: () => {
					fix.apply();
					editor?.commands.focus();
				}
			}
		};
	});

	/**
	 * This step's suggestion plugin. One per component instance, so `Escape`
	 * can dismiss exactly this picker; every step has its own editor state, so
	 * two of them never meet.
	 */
	const PICKER_KEY = new PluginKey('ingredientPicker');

	/**
	 * Classes for the editable itself. ProseMirror owns this element, so they
	 * are handed to it through `editorProps` rather than written in the markup -
	 * which is also why they must be one literal string: Tailwind scans source
	 * text for class names. The deeper top padding keeps the first line clear
	 * of the number pill `StepEditor` sets on the top border.
	 */
	const EDITABLE =
		'step-editable min-h-16 w-full rounded-md border border-border bg-surface-elevated px-3.5 pt-4 pb-2.5 text-input transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-[invalid=true]:border-[1.5px] aria-[invalid=true]:border-destructive aria-[invalid=true]:focus:border-destructive aria-[invalid=true]:focus:outline-2 aria-[invalid=true]:focus:outline-solid aria-[invalid=true]:focus:outline-offset-2 aria-[invalid=true]:focus:outline-destructive';

	/** A marked word and a later occurrence: what a phone's tap opens a sheet for. */
	const MARKS = '[data-ref-word], [data-repeat-word]';

	let editor = $state<Editor | null>(null);
	/** The `@` and "Link word" picker. */
	const picker = new PickerState(() => entries);
	/** Said in the live region when there was no word to link. */
	let notice = $state('');
	/** A refusal's notice: what stopped the action, then what to do instead. */
	const refusal = (why: string, how: string) => `${why}. ${how}`;
	/** Whether focus is anywhere in this step; the link button is offered only then. */
	let editing = $state(false);
	/** The caret as an offset into the plain text, while the field has focus and nothing is selected. */
	let caret = $state<number | null>(null);
	// Turned between the two while a sheet was up: the sheet goes, rather than
	// lingering as a framed word and coming back on the next turn.
	$effect(() => {
		if (!phone.value) sheet = null;
	});
	/**
	 * On a phone, the marked word a tap opened the sheet for, or its later
	 * occurrence (`repeat`). A phone shows no card at the caret: the keyboard
	 * leaves too little room, and nothing pins a popup to it reliably in
	 * every browser (iOS keeps fixed elements behind it, Android moves them
	 * with the address bar), so a tap closes the keyboard and the decision
	 * gets the app's bottom sheet, where every option has room.
	 */
	let sheet = $state<{ word: string; repeat: boolean; end: number } | null>(null);
	/** Tells a phone's tap on the step from a scroll that began there. */
	const tap = new Tap();
	/** Where the desktop card sits; a phone's sheet places itself. */
	let cardAt = $state<Placement<number | null> | null>(null);
	/** The caret at which Escape closed the card; it stays closed until the caret moves. */
	let escapedAt = $state<number | null>(null);
	$effect(() => {
		if (caret !== escapedAt) escapedAt = null;
	});
	let cardBox = $state<HTMLElement | null>(null);
	/** The card's scrolling body, whose full height is what placing it measures. */
	let cardScroll = $state<HTMLElement | null>(null);
	let sheetBody = $state<HTMLElement | null>(null);
	/** The option a choice card's radio rows were set to; until then the guess counts. */
	let picked = $state<{ word: string; id: string | null } | null>(null);

	/** The phrase "Mark as time" is marking while its popover is open. */
	let timePhrase = $state<string | null>(null);
	let timeMark: TimeMarkPopover | undefined;

	// The matcher, once per edit for both.
	const found = $derived(proposals(step, groups));
	const pending = $derived(found.pending);
	/** Words naming an ingredient in several groups; a guessed one is in `pending` too. */
	const choices = $derived(found.choices);
	/** Every word drawn as a proposal: the plain ones, and the choices with or without a guess. */
	const proposed = $derived([
		...pending.map((ref) => ref.word),
		...choices.filter((choice) => choice.guess === null).map((choice) => choice.word)
	]);
	/** Stored times whose phrase is in the text, the same rule `shown` follows for links. */
	const shownTimes = $derived(presentTimes(step.times, step.text));

	/**
	 * The links whose word stands in the text right now. Editing a word away
	 * drops its link (`dropAbsent`, undone with it); this only keeps out a
	 * link loaded with a word the text lacks.
	 */
	const shown = $derived(presentReferences(step.references, step.text));

	/**
	 * The photo links whose phrase stands in the text and whose photo is among
	 * the tiles. One to a photo removed while its undo toast is up stays in the
	 * form, unseen, and is back when the removal is undone.
	 */
	const shownStep = $derived(withShownPhotos(step, tiles));
	const shownPhotos = $derived(shownStep.photos);
	/** Time proposals and "Mark as time" go around the photo links that show. */
	const pendingTimesList = $derived(pendingTimes(shownStep));

	/** The phrase "Link photo" is picking a photo for, while its picker is open. */
	let photoPhrase = $state<string | null>(null);
	/** The button the picker was opened from, and the point below it where the picker hangs. */
	let photoTrigger: HTMLElement | null = null;
	let photoAt = $state<{ left: number; top: number } | null>(null);

	/** Links, times and proposals in the order their words appear, which is how the list reads them. */
	function byPosition<T>(items: T[], word: (item: T) => string): T[] {
		const at = (item: T) => firstWordMatch(step.text, word(item))?.from ?? 0;
		return [...items].sort((a, b) => at(a) - at(b));
	}

	/**
	 * The marked word the caret stands in, which is what the card at the word
	 * is about. Nothing while a picker or the time popover is open: that popup
	 * is the one the author is working in, and two at the same caret would
	 * cover each other.
	 */
	const markedWord = $derived(
		picker.list !== null || timePhrase !== null || caret === null
			? null
			: wordAtCaret(
					step.text,
					[
						...shown.map((ref) => ref.word),
						...proposed,
						...caretTimePhrases(shownTimes, pendingTimesList)
					],
					caret
				)
	);
	/**
	 * The word whose card "Dismiss" or an accept closed. Nothing else
	 * changes: a dismissed word stays proposed, as if the recipe were opened
	 * again, and the card comes back once the caret has left the word and
	 * returns.
	 */
	// Kept with the word's state, so an undo that turns a just accepted link
	// back into a proposal brings its card back.
	let closed = $state<{ word: string; taken: boolean } | null>(null);
	const taken = (word: string) =>
		step.references.some((ref) => ref.word === word) ||
		step.times.some((time) => time.phrase === word);
	$effect(() => {
		if (markedWord !== closed?.word) closed = null;
	});
	const cardWord = $derived(
		phone.value
			? sheet !== null && !sheet.repeat
				? sheet.word
				: null
			: markedWord !== null && markedWord === closed?.word && taken(markedWord) === closed.taken
				? null
				: markedWord
	);

	/**
	 * A linked or proposed word whose later occurrence holds the caret: its
	 * card says the link sits at the first occurrence, where the quantity is.
	 */
	const cardRepeat = $derived(
		phone.value
			? sheet?.repeat
				? sheet.word
				: null
			: cardWord !== null || picker.list !== null || timePhrase !== null || caret === null
				? null
				: repeatAtCaret(step.text, [...shown.map((ref) => ref.word), ...proposed], caret)
	);
	const cardLink = $derived(shown.find((ref) => ref.word === cardWord) ?? null);
	/**
	 * The decision at the word, a plain proposal included: one option,
	 * picked. Every card that asks looks the same, one option or four.
	 */
	const cardChoice = $derived.by<Choice | null>(() => {
		if (cardLink !== null) return null;
		const choice = choices.find((found) => found.word === cardWord);
		if (choice) return choice;
		const ref = pending.find((found) => found.word === cardWord);
		return ref ? { word: ref.word, options: [ref], guess: ref, because: [] } : null;
	});
	/** The time or time proposal at the caret, and whether it is stored. */
	const cardAnyTime = $derived(
		[...shownTimes, ...pendingTimesList].find((time) => time.phrase === cardWord) ?? null
	);
	const cardTime = $derived(cardAnyTime !== null && shownTimes.includes(cardAnyTime));
	/** The card's frame: its accessible name and the sheet's heading. */
	const cardMeta = $derived.by(() => {
		const word = cardChoice?.word ?? cardLink?.word ?? cardRepeat;
		if (word != null) {
			return {
				label: m.editor_reference_card({ word }),
				heading: cardChoice
					? m.editor_sheet_link()
					: cardLink
						? m.editor_sheet_linked()
						: m.editor_sheet_repeat()
			};
		}
		if (cardAnyTime === null) return null;
		return {
			label: m.editor_time_card({ phrase: cardAnyTime.phrase }),
			heading: cardTime ? m.editor_sheet_time() : m.editor_sheet_take_time()
		};
	});

	/**
	 * Each marked word and the class it is drawn in. Plain arrays rather than
	 * a Map and a Set: they hold a handful of entries, and
	 * `svelte/prefer-svelte-reactivity` rightly refuses a built-in collection
	 * inside a component.
	 */
	const marks = $derived(stepMarks(shown, entries, proposed, shownTimes, pendingTimesList));

	/**
	 * Everything the decorations draw: the marks, the photo phrases and the
	 * framed occurrence, as one comparable string. The editor re-draws decorations on every
	 * transaction of its own, so the only thing that has to push an update into
	 * ProseMirror is this changing - which is why the effect below keys on it
	 * rather than on the text. The class belongs in here as much as the word
	 * does: renaming an ingredient breaks a link without touching the step, and
	 * the underline has to say so.
	 */
	const decoratedWords = $derived(
		JSON.stringify([
			marks,
			shownPhotos.map((photo) => photo.phrase),
			sheet?.end ?? null,
			photoPhrase
		])
	);

	/**
	 * A ProseMirror position as an offset into the plain text the field stores.
	 * `textBetween` joins blocks with the same `\n` `stepText` does, which is
	 * what keeps the two in step in a field holding several paragraphs.
	 */
	function plainOffset(view: EditorView, pos: number): number {
		return view.state.doc.textBetween(0, pos, '\n').length;
	}

	/**
	 * From the selection's start down to the bottom of its last line, so a
	 * popover hung below it never covers a phrase that wrapped onto a second line.
	 */
	function selectionRect(view: EditorView, from: number, to: number): DOMRect | null {
		const start = caretRect(view, from);
		const end = caretRect(view, to);
		if (!start || !end) return start;
		return new DOMRect(start.left, start.top, 0, Math.max(start.bottom, end.bottom) - start.top);
	}

	/** The caret's rectangle, the same shape the `@` flow's `clientRect` hands over. */
	function caretRect(view: EditorView, pos: number): DOMRect | null {
		if (pos > view.state.doc.content.size) return null;
		const at = view.coordsAtPos(pos);
		return new DOMRect(at.left, at.top, 0, at.bottom - at.top);
	}

	/**
	 * The selection, or the word at the caret, grown to whole words: what
	 * "Link word", "Mark as time" and "Link photo" each start from. Null
	 * without an editor; `phrase` is null where there is no word.
	 */
	function selectedPhrase() {
		const view = editor?.view;
		if (!view) return null;
		const { from, to } = view.state.selection;
		const phrase = wordAt(step.text, plainOffset(view, from), plainOffset(view, to));
		return { view, from, to, phrase };
	}

	/**
	 * The third way to link, and the only one that reaches a word differing
	 * from the ingredient's name: the author selects a word - or simply leaves
	 * the caret in one - and picks what it means. "Fleisch" points at
	 * `Rinderbraten` this way, which is the whole reason `word` and
	 * `ingredient` are separate fields.
	 *
	 * Nothing is written into the document. The word is already in the
	 * sentence, so only the reference is added, and the decoration effect
	 * redraws the underline from it.
	 */
	function openManual() {
		const at = selectedPhrase();
		if (!at) return;
		const { view, from, phrase: word } = at;
		// `wordAt` already grows to whole words, so this only fails on text
		// the editor and `step.text` disagree about. Refusing is the safe half
		// of that disagreement: the API rejects a word it cannot find.
		if (word === null || firstWordMatch(step.text, word) === null) {
			notice = m.editor_reference_no_word();
			return;
		}
		// A later occurrence: the link would land on the first one, silently.
		if (plainOffset(view, from) >= (firstWordMatch(step.text, word)?.to ?? Infinity)) {
			notice = m.editor_reference_repeat({ word });
			return;
		}
		if (!fitsWordLimit(word)) {
			notice = refusal(
				m.editor_reference_too_long({ max: MAX_WORD_LENGTH }),
				m.editor_reference_too_long_how()
			);
			return;
		}
		if (
			overlapsAny(
				step.text,
				word,
				[...shownTimes, ...pendingTimesList].map((time) => time.phrase)
			)
		) {
			notice = m.editor_reference_in_time();
			return;
		}
		openManualFor(word, () => caretRect(view, from));
	}

	/**
	 * "Mark as time", for a duration the detector does not know: the selection
	 * grows to whole words the way "Link word"'s does, and only one holding a
	 * number opens the popover. The number is read from the phrase; the unit
	 * is the author's choice, so a phrase like "10 Min" in a language the
	 * catalogs lack still gets the right length.
	 */
	function openTimeMark() {
		const at = selectedPhrase();
		if (!at) return;
		const { view, from, to, phrase } = at;
		if (phrase !== null && [...phrase].length > MAX_PHRASE_LENGTH) {
			notice = refusal(
				m.editor_time_too_long({ max: MAX_PHRASE_LENGTH }),
				m.editor_time_too_long_how()
			);
			return;
		}
		// A number out of range for minutes may fit another unit: the
		// popover's disabled "Set" says so, not this refusal.
		if (phrase === null || firstWordMatch(step.text, phrase) === null || !/\p{N}/u.test(phrase)) {
			notice = m.editor_time_no_number();
			return;
		}
		if (isMarked(shownStep, phrase)) {
			notice = m.editor_time_already_marked();
			return;
		}
		// One popup at a time: the time popover takes the picker's place.
		if (picker.list?.word === null) exitSuggestion(view, PICKER_KEY);
		picker.list = null;
		notice = '';
		timeMark?.open(phrase, () => selectionRect(view, from, to) ?? new DOMRect());
	}

	/**
	 * "Link photo": the selection, or the word at the caret, grown to whole
	 * words the way "Link word" does, and refused where it overlaps a time or
	 * another photo link. Nothing is written into the document until a photo
	 * is picked.
	 */
	function openPhotoLink(trigger: HTMLElement) {
		const phrase = selectedPhrase()?.phrase;
		if (phrase === undefined) return;
		if (phrase === null || firstWordMatch(step.text, phrase) === null) {
			notice = m.editor_reference_no_word();
			return;
		}
		if (!fitsWordLimit(phrase)) {
			notice = refusal(
				m.editor_reference_too_long({ max: MAX_WORD_LENGTH }),
				m.editor_reference_too_long_how()
			);
			return;
		}
		// Each line is a paragraph of its own, which the marking cannot cross.
		if (phrase.includes('\n')) {
			notice = m.editor_photo_one_line();
			return;
		}
		// Against the links that show: one to a photo hidden for its undo is not in the way.
		const blocker = photoBlocker(shownStep, phrase);
		if (blocker !== null) {
			notice =
				blocker === 'time'
					? refusal(m.editor_photo_in_time(), m.editor_photo_in_time_how())
					: refusal(m.editor_photo_overlap(), m.editor_photo_overlap_how());
			return;
		}
		openPhotoPicker(phrase, trigger);
	}

	/** Opens the picker for `phrase` below `trigger`; the list's "Change" comes in here. */
	function openPhotoPicker(phrase: string, trigger: HTMLElement) {
		// One popup at a time.
		if (picker.list?.word === null && editor) exitSuggestion(editor.view, PICKER_KEY);
		picker.close();
		timePhrase = null;
		notice = '';
		photoTrigger = trigger;
		followPhoto();
		photoPhrase = phrase;
	}

	/** The picker hangs below the button it was opened from, wherever the page has scrolled it. */
	function followPhoto() {
		const rect = photoTrigger?.isConnected ? photoTrigger.getBoundingClientRect() : null;
		if (rect) photoAt = { left: rect.left, top: rect.bottom };
	}

	$effect(() => {
		if (photoPhrase === null || phone.value) return;
		return follow(followPhoto);
	});

	/**
	 * Links the picked photo, replacing the phrase's link if it had one. The
	 * form's change becomes one transaction (`closeHistory`, in the effect that
	 * hands the form's words to the document), so Cmd+Z takes it back.
	 */
	function pickPhoto(key: string) {
		const phrase = photoPhrase;
		photoPhrase = null;
		if (phrase === null) return;
		step.photos = addPhoto(step.photos, { phrase, imageKey: key }, step.text);
		backFromPhoto();
	}

	/**
	 * Focus after the picker: back to the step on a desktop, to the step's
	 * list toggle on a phone, where the step would raise the keyboard.
	 */
	function backFromPhoto() {
		void tick().then(() => {
			// A press outside that closed it has put focus where it wanted.
			if (document.activeElement !== document.body && document.activeElement !== null) return;
			if (phone.value) {
				document.getElementById(`step-links-toggle-${step.id}`)?.focus({ preventScroll: true });
			} else {
				editor?.commands.focus();
			}
		});
	}

	/** Opens the manual picker for `word`, at `rect`; the card's "Change" comes in here. */
	function openManualFor(word: string, rect: () => DOMRect | null) {
		timePhrase = null;
		notice = '';
		picker.openManual(word, rect, (entry) => linkWord(word, entry));
	}

	function linkWord(word: string, entry: PickerEntry) {
		step.references = addReference(step.references, {
			word,
			ingredientId: entry.ingredientId,
			groupName: entry.group,
			ingredientName: entry.name
		});
		closeManual();
	}

	/** Closes the manual picker and hands the caret back to the step. */
	function closeManual() {
		picker.close();
		editor?.commands.focus();
	}

	/**
	 * A press outside the `@` popup closes it, as the manual picker closes on
	 * blur. A press in the step itself is Tiptap's: the caret staying in the
	 * `@query` keeps the list, leaving it ends the suggestion there.
	 */
	function closePickerOutside(event: PointerEvent) {
		const view = editor?.view;
		if (picker.list?.word !== null || !view) return;
		const target = event.target as Node;
		if (picker.box?.contains(target) || view.dom.contains(target)) return;
		exitSuggestion(view, PICKER_KEY);
	}

	/**
	 * The ProseMirror plugins this step runs: `dropAbsent`, the decorations,
	 * and the `@` picker. Built per editor so the closures can see this step;
	 * a plugin is a descriptor rather than state, so that costs nothing.
	 */
	function referencePlugins(instance: Editor): Plugin[] {
		return [
			dropAbsent(),
			new Plugin({
				key: new PluginKey('ingredientDecorations'),
				// Untracked: the effect below pushes a redraw when these change.
				props: {
					decorations: (state) =>
						decorate(
							state.doc,
							untrack(() => ({
								marks,
								photos: shownPhotos.map((photo) => photo.phrase),
								picking: photoPhrase,
								active: sheet?.end ?? null
							}))
						)
				}
			}),
			Suggestion<PickerEntry, PickerEntry>({
				editor: instance,
				pluginKey: PICKER_KEY,
				char: '@',
				items: ({ query }) => untrack(() => matchEntries(entries, query)),
				/**
				 * Replaces `@Zuc` with the plain word and records the link. No
				 * mention node and no mark: the field stores a plain string, so
				 * the only trace a choice may leave in the document is the word
				 * itself.
				 *
				 * An `@` typed straight in front of a word would glue the name
				 * onto it (`ZuckerMehl`), so a space goes in between. The link is
				 * still only made if the name then stands as a whole word: the
				 * API refuses one that does not.
				 */
				command: ({ editor: chosen, range, props }) => {
					const after = chosen.state.doc.resolve(range.to).nodeAfter;
					// `inWord` on the name's last letter and what follows: a joining
					// hyphen (`-Teig`) glues as a letter does.
					const glued =
						after?.isText === true && inWord(props.name.slice(-1) + (after.text ?? ''), 1);
					const inserted = glued ? `${props.name} ` : props.name;
					// The word and its link in one transaction, so one undo takes
					// both; `onTransaction` hands the link to the form.
					chosen
						.chain()
						.focus()
						.insertContentAt(range, { type: 'text', text: inserted })
						.command(({ tr }) => {
							const text = tr.doc.textBetween(0, tr.doc.content.size, '\n');
							if (firstWordMatch(text, props.name) === null) return true;
							tr.setDocAttribute(
								'references',
								addReference(wordsOf(tr.doc).references, {
									word: props.name,
									ingredientId: props.ingredientId,
									groupName: props.group,
									ingredientName: props.name
								})
							);
							return true;
						})
						.run();
				},
				render: () => ({
					onStart: (props) => {
						notice = '';
						picker.start(props);
					},
					onUpdate: (props) => {
						notice = '';
						picker.update(props, false);
					},
					onExit: () => picker.close(),
					onKeyDown: ({ event, view }) => {
						const open = picker.list;
						if (open === null) return false;
						if (event.key === 'Escape') {
							exitSuggestion(view, PICKER_KEY);
							return true;
						}
						if (picker.walk(event.key)) return true;
						if (open.items.length === 0) return false;
						if (event.key === 'Enter' || event.key === 'Tab') {
							picker.choose(open.active);
							return true;
						}
						return false;
					}
				})
			})
		];
	}

	/**
	 * Creates the editor once, for this step, and tears it down with the
	 * element.
	 *
	 * The whole body runs untracked: an attachment re-runs when the state it
	 * reads changes, and re-running this one would throw away the editor - and
	 * the caret - on every keystroke. Everything the editor needs afterwards
	 * reaches it through the effects below instead.
	 */
	function mountEditor(node: HTMLElement) {
		return untrack(() => {
			const instance = new Editor({
				element: node,
				extensions: stepExtensions(m.editor_step_placeholder(), [
					referenceExtension(referencePlugins)
				]),
				content: textToDoc(step.text, stateWords()),
				editorProps: {
					attributes: { id: `step-${step.id}`, class: EDITABLE },
					// A reveal from the jump bar places the step with its bubble
					// (`reveal`); scrolling to the caret on focus would cut it short.
					handleScrollToSelection: (view) => 'revealing' in view.dom.dataset,
					// Escape closes the card at the caret, which no Tab reaches: it
					// stays closed until the caret moves.
					handleKeyDown: (_view, event) => {
						if (event.key !== 'Escape' || phone.value || picker.list !== null) return false;
						if (cardMeta === null || caret === null || escapedAt !== null) return false;
						escapedAt = caret;
						return true;
					},
					handleDOMEvents: {
						// A mouse or pen in the step while its sheet is up writes
						// there. The sheet goes first and at once, or its focus trap
						// would take back the focus the press gives the step. A
						// finger is answered at `touchend`, once it is a tap and not
						// a scroll that began on the step.
						pointerdown: (_view, event) => {
							if (event.pointerType === 'touch' || sheet === null) return false;
							if (!(event.target as Element | null)?.closest?.(MARKS)) {
								flushSync(() => (sheet = null));
							}
							return false;
						},
						touchstart: (_view, event) => {
							tap.start(event);
							return false;
						},
						touchmove: (_view, event) => {
							tap.move(event);
							return false;
						},
						touchcancel: () => {
							tap.cancel();
							return false;
						},
						touchend: (view, event) => tapped(view, event)
					}
				},
				// The document is where the links and times
				// change on an undo, a redo or a deleted word: they are written
				// back to the step here, the text in `onUpdate`.
				// Only a transaction that changed them: any other - a caret moved
				// back after a pick - would copy the document's words over a change
				// the form made a moment ago and the effect below has yet to push.
				// The editor's state, not `transaction.doc`: Tiptap reports the
				// root transaction, and `dropAbsent`'s appended one is only in
				// the state it ended in.
				onTransaction: ({ editor: changed, transaction }) => {
					const after = wordsOf(changed.state.doc);
					if (!same(wordsOf(transaction.before), after)) takeWords(after);
				},
				onUpdate: ({ editor: changed }) => {
					step.text = stepText(changed);
					trackCaret(changed);
				},
				onSelectionUpdate: ({ editor: changed }) => {
					trackCaret(changed);
					// A refusal answers the selection it was about; a new one starts clean.
					notice = '';
				},
				onFocus: ({ editor: changed }) => trackCaret(changed),
				onBlur: () => (caret = null)
			});
			editor = instance;
			return () => {
				instance.destroy();
				editor = null;
			};
		});
	}

	/** The step's words as the form holds them, in the shape the document carries. */
	function stateWords(): StepWords {
		return {
			references: $state.snapshot(step.references),
			times: $state.snapshot(step.times),
			photos: $state.snapshot(step.photos)
		};
	}

	const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

	/** The document's words into the form, where they differ. */
	function takeWords(words: StepWords) {
		const held = stateWords();
		if (!same(held.references, words.references)) step.references = [...words.references];
		if (!same(held.times, words.times)) step.times = [...words.times];
		if (!same(held.photos, words.photos)) step.photos = [...words.photos];
	}

	/**
	 * The form's words into the document: every change made outside the
	 * editor - a card's or the list's button, "Accept all" above the steps -
	 * becomes a transaction of its own, which is what lets Cmd+Z take it back.
	 * `closeHistory` keeps it out of the typing before it. What `takeWords`
	 * just wrote back is equal to the document already, so this cannot loop.
	 */
	$effect(() => {
		const wanted = stateWords();
		const view = editor?.view;
		if (!view) return;
		untrack(() => {
			const held = wordsOf(view.state.doc);
			let tr = null;
			for (const key of STEP_WORDS) {
				if (!same(held[key], wanted[key]))
					tr = (tr ?? view.state.tr).setDocAttribute(key, wanted[key]);
			}
			if (tr) view.dispatch(closeHistory(tr));
		});
	});

	function trackCaret(instance: Editor) {
		const { selection } = instance.state;
		caret =
			instance.isFocused && selection.empty ? plainOffset(instance.view, selection.from) : null;
	}

	/**
	 * Pushes a decoration refresh into ProseMirror when the word list changes.
	 *
	 * This is the Svelte-to-ProseMirror half of the bridge (the other half is
	 * `onUpdate` writing `step.text` back). It is needed because `onUpdate`
	 * runs AFTER the transaction that caused it, so the decorations drawn
	 * during that transaction were computed from the previous text. The
	 * transaction dispatched here carries only metadata - it changes no
	 * content, so it does not fire `onUpdate` and cannot loop.
	 */
	$effect(() => {
		void decoratedWords;
		const view = editor?.view;
		if (!view) return;
		untrack(() => view.dispatch(view.state.tr.setMeta('ingredientReferences', true)));
	});

	/**
	 * The attributes that change while the editor lives. They are set on the
	 * element rather than through `editorProps`, which ProseMirror only reads
	 * when the view is created; ProseMirror removes only the attributes it set
	 * itself, so these survive its updates.
	 */
	$effect(() => {
		const dom = editor?.view.dom;
		if (!dom) return;
		dom.setAttribute('aria-label', m.editor_step_number({ number: index + 1 }));
		dom.setAttribute('aria-multiline', 'true');
		if (invalid) dom.setAttribute('aria-invalid', 'true');
		else dom.removeAttribute('aria-invalid');
		if (problem) dom.setAttribute('aria-describedby', `step-error-${step.id}`);
		else dom.removeAttribute('aria-describedby');
	});

	/**
	 * Points the field at the row the arrow keys have walked to.
	 *
	 * `aria-controls` and `aria-activedescendant` are both supported on a
	 * textbox, which is what a contenteditable is. `aria-expanded` is NOT -
	 * that one belongs to a combobox - so the picker's open state is announced
	 * by the live region in the markup instead of by an attribute a screen
	 * reader is free to ignore. Making the field a real combobox was the other
	 * option and is the wrong one here: the field is a multi-line text area
	 * that happens to offer a completion, and every step would stop being a
	 * textbox to assistive tech and to the tests that locate it as one.
	 */
	$effect(() => {
		const dom = editor?.view.dom;
		if (!dom) return;
		const open = picker.list;
		// The manual picker owns its own query field, and that field is the
		// combobox pointing at the list; the step would then be a second
		// element claiming to control it.
		if (open === null || open.word !== null || open.items.length === 0) {
			dom.removeAttribute('aria-controls');
			dom.removeAttribute('aria-activedescendant');
			return;
		}
		dom.setAttribute('aria-controls', `ref-picker-${step.id}`);
		dom.setAttribute('aria-activedescendant', `ref-picker-${step.id}-${open.active}`);
	});

	/** The marked word's element, which the card sits against. */
	function wordElement(word: string): HTMLElement | null {
		const dom = editor?.view.dom;
		if (!dom) return null;
		for (const element of dom.querySelectorAll<HTMLElement>('[data-ref-word]')) {
			if (element.dataset.refWord === word) return element;
		}
		return null;
	}

	/**
	 * Puts the desktop card under the word, or over it where the room below
	 * is too small. A phone's sheet places itself.
	 */
	function placeCard() {
		if (phone.value) return;
		const view = editor?.view;
		const rect =
			cardWord !== null
				? (wordElement(cardWord)?.getBoundingClientRect() ?? null)
				: cardRepeat !== null && view
					? caretRect(view, view.state.selection.from)
					: null;
		if (rect === null) {
			cardAt = null;
			return;
		}
		// The whole card, not what a cap left visible of it: scrollHeight plus the
		// border. Before it is drawn there is nothing to measure; the effect on
		// `cardBox` places it again, before it is painted.
		const height = cardScroll ? cardScroll.scrollHeight + 2 : 0;
		cardAt = cardPlacement(rect, visibleArea(), drawnWidth(cardBox, CARD_WIDTH), height);
	}

	// Once drawn, the card is placed again by its measured height.
	$effect(() => {
		if (cardBox) untrack(placeCard);
	});

	// Places the card once the decoration it points at has been drawn.
	$effect(() => {
		void decoratedWords;
		if (phone.value || (cardWord === null && cardRepeat === null)) {
			cardAt = null;
			return;
		}
		void tick().then(() => untrack(placeCard));
	});

	$effect(() => {
		if (phone.value || (cardWord === null && cardRepeat === null)) return;
		return follow(placeCard);
	});

	/**
	 * "Change" on the card: the manual picker, for the word the card is about.
	 * The sheet goes and the picker comes within the tap, so its field takes
	 * the focus inside the gesture - which is what lets iOS raise the keyboard.
	 */
	function changeLink(word: string) {
		flushSync(() => {
			sheet = null;
			openManualFor(word, () => wordElement(word)?.getBoundingClientRect() ?? null);
		});
		picker.field?.focus();
	}

	/**
	 * Closes a phone's sheet after one of its actions, or its handle, Escape
	 * or a tap on the dim, and hands focus to the step's list toggle: the
	 * button it held is gone, and the step itself would raise the keyboard.
	 */
	function closeSheet() {
		if (sheet === null) return;
		flushSync(() => (sheet = null));
		document.getElementById(`step-links-toggle-${step.id}`)?.focus({ preventScroll: true });
	}

	/** Takes a proposal. Its card closes with it, as after "Dismiss": the job is done. */
	function accept(ref: FormRef) {
		step.references = addReference(step.references, ref);
		closed = { word: ref.word, taken: true };
		closeSheet();
	}

	/**
	 * A phone's tap on the step, answered when the finger lifts. On a marked
	 * word it opens that word's sheet, or swaps an open sheet's content: the
	 * default is prevented, so the caret stays and no keyboard comes, and
	 * whatever had focus lets go of it, so an open keyboard goes. Elsewhere in
	 * the step it closes an open sheet and lets the tap write there. What is
	 * no tap (`Tap`) is left to the browser.
	 */
	function tapped(view: EditorView, event: TouchEvent): boolean {
		if (!tap.end(event) || !phone.value) return false;
		const mark = (event.target as Element | null)?.closest?.(MARKS);
		if (!(mark instanceof HTMLElement)) {
			if (sheet !== null) flushSync(() => (sheet = null));
			return false;
		}
		event.preventDefault();
		(document.activeElement as HTMLElement | null)?.blur();
		const swap = sheet !== null;
		const end = view.posAtDOM(mark, mark.childNodes.length);
		sheet = mark.dataset.refWord
			? { word: mark.dataset.refWord, repeat: false, end }
			: { word: mark.dataset.repeatWord ?? '', repeat: true, end };
		if (swap) void tick().then(revealWord);
		return true;
	}

	/**
	 * The sheet's keyboard button: back to writing, with the caret at the end
	 * of the word the sheet was about - the one place a tap cannot put it, a
	 * tap on the word opening the sheet. Synchronous, so the focus lands in
	 * the tap that asked for it, which is what lets iOS raise the keyboard,
	 * and after the sheet is gone, or its focus trap would take it back.
	 */
	function editWord() {
		const at = sheet?.end;
		flushSync(() => (sheet = null));
		if (at !== undefined) editor?.chain().focus().setTextSelection(at).run();
	}

	/**
	 * Scrolls the word the sheet is about clear of the sheet where the sheet
	 * covers it, so the step stays in sight above it (`revealAbove`). The
	 * occurrence is found by its position, the fourth "Salz" as much as the
	 * first. Run again once the visual viewport settles: a keyboard still
	 * closing from the tap that opened the sheet leaves the first measure short.
	 */
	function revealWord() {
		const box = sheetBody?.closest<HTMLElement>('[role="dialog"]');
		const view = editor?.view;
		if (!box || !view || sheet === null) return;
		const end = sheet.end;
		revealAbove(
			box,
			view.dom,
			() => ({ top: view.coordsAtPos(end).top, bottom: view.coordsAtPos(end, -1).bottom }),
			POPUP_MARGIN * 2
		);
	}

	/**
	 * The phone's photo picker: the phrase it links scrolls clear of the
	 * sheet, as a word does for its sheet, so the sentence stays in sight.
	 * The phrase is marked in the step instead of selected (`decorate`): the
	 * native selection's handles and menu would sit over the sheet. A later
	 * run after a quick pick finds the picker closed and does nothing, or its
	 * padding would outlive the sheet.
	 */
	function revealPhrase(box: HTMLElement) {
		window.getSelection()?.removeAllRanges();
		revealSoon(() => {
			const view = editor?.view;
			const marks = [...(view?.dom.querySelectorAll('[data-photo-picking]') ?? [])];
			if (!view || marks.length === 0 || photoPhrase === null || !box.isConnected) return;
			revealAbove(
				box,
				view.dom,
				() => {
					const rects = marks.flatMap((mark) => [...mark.getClientRects()]);
					return { top: rects[0].top, bottom: rects.at(-1)!.bottom };
				},
				POPUP_MARGIN * 2
			);
		});
	}

	/** "Dismiss" on a card: closes it, and nothing more. */
	function dismiss(word: string) {
		closed = { word, taken: taken(word) };
		closeSheet();
	}

	/**
	 * Removes a link. The word becomes a proposal again where the matcher has
	 * one, which is safe because a save takes nothing the author did not
	 * accept.
	 */
	function unlink(word: string) {
		step.references = removeReference(step.references, word);
		closeSheet();
	}

	function acceptTime(time: StepTime) {
		step.times = addTime(step.times, time, step.text);
		closed = { word: time.phrase, taken: true };
		closeSheet();
	}

	/** Removes a time; like `unlink`, it may come back as a proposal. */
	function unmarkTime(phrase: string) {
		step.times = removeTime(step.times, phrase);
		closeSheet();
	}
</script>

<!--
	Focus anywhere in the step - the field, the link button, the list - counts
	as editing it. Leaving for something outside, the picker's own query field
	included, does not.
-->
<div
	class="relative min-w-0"
	onfocusin={() => (editing = true)}
	onfocusout={(event) => {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) editing = false;
	}}
>
	<!-- The count rides the editable's bottom border and hangs below it:
	     the field always keeps that room (app.css), so it never runs
	     into the links line under the step. -->
	<div data-limit-box data-changed={changed || undefined} class="relative">
		<div {@attach mountEditor}></div>
		<LimitEdge value={step.text} rule={rules.recipe.stepText} id="step-{step.id}" />
	</div>
	<!-- Right under the field, above the links line: that line changes height
	     as the step loses focus, and a bubble below it would move under the
	     pointer pressing its fix. What follows it - the links line, a list
	     of broken links, or with neither the next step, whose list item
	     gives back its reserve (`StepEditor`) - keeps as much room from the
	     bubble as the bubble from the field. -->
	{#if problem}
		<div data-step-bubble class="pt-2 [&:has(+[data-links-line],+ul)]:pb-3">
			<FieldBubble
				id="step-error-{step.id}"
				problem={shownProblem!}
				marked={excessStart(step.text, rules.recipe.stepText) !== null}
			/>
		</div>
	{/if}

	<StepLinks
		stepId={step.id}
		links={byPosition(shown, (ref) => ref.word)}
		pending={byPosition(
			pending.filter((ref) => !choices.some((choice) => choice.word === ref.word)),
			(ref) => ref.word
		)}
		choices={byPosition(choices, (choice) => choice.word)}
		times={byPosition(shownTimes, (time) => time.phrase)}
		pendingTimes={byPosition(pendingTimesList, (time) => time.phrase)}
		{entries}
		{editing}
		onlinkword={openManual}
		onmarktime={openTimeMark}
		onunlink={unlink}
		onaccept={accept}
		onaccepttime={acceptTime}
		onremovetime={unmarkTime}
		photos={byPosition(shownPhotos, (photo) => photo.phrase).flatMap((photo) => {
			const tile = tiles.find((candidate) => candidate.key === photo.imageKey);
			return tile ? [{ phrase: photo.phrase, tile }] : [];
		})}
		canLinkPhoto={tiles.length > 0}
		onlinkphoto={openPhotoLink}
		onchangephoto={openPhotoPicker}
		onremovephoto={(phrase) => (step.photos = removePhoto(step.photos, phrase))}
		flagged={problem?.code === 'referenceDeleted'}
	/>

	<!-- In the step's own box, so focus in the desktop popup still counts as editing it. -->
	<StepPhotoPicker
		bind:open={
			() => photoPhrase !== null,
			(open) => {
				if (!open && photoPhrase !== null) {
					photoPhrase = null;
					backFromPhoto();
				}
			}
		}
		phrase={photoPhrase ?? ''}
		{tiles}
		selected={step.photos.find((photo) => photo.phrase === photoPhrase)?.imageKey ?? null}
		phone={phone.value}
		spotlight={editor?.view.dom ?? null}
		onreveal={revealPhrase}
		anchor={photoAt}
		onpick={pickPhoto}
	/>

	<!--
		Why "Link word" or "Mark as time" did nothing, for everyone who can see
		it. The status line below says the same to a screen reader, so this
		copy is hidden from it rather than read twice.
	-->
	{#if editing && notice && cardRepeat === null}
		<p aria-hidden="true" class="mt-1 text-caption text-text-muted">{notice}</p>
	{/if}

	<!--
		The picker's open state, and what a click on the link button found. It
		lives here rather than as `aria-expanded` on the field, which is a
		textbox and does not support that attribute.
	-->
	<p role="status" class="sr-only">{notice || picker.status}</p>
</div>

{#if cardMeta !== null}
	<StepRefCard
		stepId={step.id}
		{entries}
		label={cardMeta.label}
		heading={cardMeta.heading}
		choice={cardChoice}
		link={cardLink}
		repeat={cardRepeat}
		time={cardAnyTime}
		stored={cardTime}
		bind:picked
		sheetOpen={sheet !== null}
		at={escapedAt === null ? cardAt : null}
		spotlight={editor?.view.dom ?? null}
		bind:box={cardBox}
		bind:scroll={cardScroll}
		bind:sheetBody
		onaccept={accept}
		ondismiss={dismiss}
		onunlink={unlink}
		onchange={changeLink}
		onaccepttime={acceptTime}
		onremovetime={unmarkTime}
		onclose={closeSheet}
		onedit={editWord}
		onopen={() => revealSoon(revealWord)}
	/>
{/if}

<TimeMarkPopover
	bind:this={timeMark}
	bind:phrase={timePhrase}
	onset={(time) => (step.times = addTime(step.times, time, step.text))}
	onreturn={() => editor?.commands.focus()}
/>

<svelte:document onpointerdown={closePickerOutside} />

<IngredientPicker {picker} stepId={step.id} oncancel={closeManual} />
