<script module lang="ts">
	// Each cover's last `--lift-room` and `--lightbox-h`, so a card mounted
	// again (back to the list) has its length and ground from the first
	// frame: the page change measures the card before `placeCover` runs, and
	// a card that grew a moment later glid its photo to the wrong place
	// (Firefox) and restored the scroll short. Keyed by the photo; a new
	// width corrects it in the first pass.
	const rooms: Record<string, { room: number; lightbox: string }> = {};
</script>

<script lang="ts">
	import { resolve } from '$app/paths';
	import { untrack, type Snippet } from 'svelte';
	import Clock from '@lucide/svelte/icons/clock';
	import Heart from '@lucide/svelte/icons/heart';
	import { m } from '#lib/paraglide/messages.js';
	import {
		imageUrl,
		type PantryItem,
		type RecipeCard as RecipeCardData
	} from '#lib/api/recipes.js';
	import { session } from '#lib/auth.svelte.js';
	import { dedupeTextFinds, missingAfterTicks } from '#lib/recipe/finds.js';
	import { formatMinutes } from '#lib/recipe/format.js';
	import { CENTER, liftPhoto, MAX_LIFT_ZOOM, TILE_MAX, tileRatio } from '#lib/images/focus.js';
	import { look, measuringCopy, watch } from '#lib/layout-pass.js';
	import { coverMotifs, type Motif } from '#lib/recipe/motif.js';
	import { tintFor } from '#lib/recipe/placeholder.js';
	import StarIcon from '#lib/components/icons/StarIcon.svelte';
	import AuthorInitials from './AuthorInitials.svelte';
	import CoverArt from './CoverArt.svelte';
	import SearchFinds from './SearchFinds.svelte';
	import PantryFinds from './PantryFinds.svelte';
	import PantryStamp from './PantryStamp.svelte';

	let {
		recipe,
		motif,
		rise = null,
		ticked = [],
		focused = false,
		onfocuspantry,
		highlightKey = null,
		src,
		onheight
	}: {
		recipe: RecipeCardData;
		/** The drawing on a text card's cover, decided by the list so that
		 * neighbors differ (`coverMotifs`); the recipe's own pick without one. */
		motif?: Motif;
		/** Set on a card "Load more" brought: its place in that batch, which
		 * staggers its rise into the list. */
		rise?: number | null;
		/** The ingredient search's ticks, which cover what they serve. */
		ticked?: PantryItem[];
		/** The tick row shows this card's missing ingredients alone. */
		focused?: boolean;
		/** Makes the pantry stamp a button that focuses the tick row here. */
		onfocuspantry?: () => void;
		/** The ingredient the tick row's hovered pill names, marked in the missing line. */
		highlightKey?: string | null;
		/** The cover's address, for one not stored yet (the photo dialog's preview). */
		src?: string;
		/** The card's height without the room it grew (`liftRoom`), which
		 * the photo dialog's preview adds its most to, so its slot holds
		 * the tallest the card can grow to. */
		onheight?: (px: number) => void;
	} = $props();

	const time = $derived(formatMinutes(recipe.totalMinutes));
	// The card's time as a clock ("2:30 Std"), so it fits one line beside the
	// marks on a phone's small tile; a screen reader still hears it whole.
	const shortTime = $derived(formatMinutes(recipe.totalMinutes, true));
	// `$props.id()` only runs as its own top-level declaration.
	const uid = $props.id();
	const titleId = `${uid}-title`;

	// Handed to the initials' popover as its anchor, so the panel lines up
	// with the card rather than with the two small circles inside it.
	let cardEl = $state<HTMLElement | null>(null);

	// A cover that fails to load turns the card into a text card rather than
	// leaving a broken picture. Keyed by the image id, so a new cover gets its
	// own chance without an effect resetting a flag.
	let failed = $state<string | null>(null);
	const photo = $derived(recipe.coverImageId !== null && failed !== recipe.coverImageId);
	// A card whose photo failed was a photo card to the list, so it draws
	// its own pick.
	const drawing = $derived(
		motif ?? coverMotifs([{ ...recipe, coverImageId: null }]).get(recipe.id)!
	);
	// With ingredient chips: what the recipe still needs once the ticks
	// have covered what they serve, and the text finds without the
	// ingredients its pantry lines already name.
	const missing = $derived(recipe.pantry ? missingAfterTicks(recipe.pantry.missing, ticked) : []);
	const finds = $derived(
		recipe.pantry && recipe.match
			? dedupeTextFinds(recipe.match.finds, [
					...recipe.pantry.used,
					...missing.map((item) => item.name)
				])
			: (recipe.match?.finds ?? [])
	);
	const hasFinds = $derived(finds.length > 0 || recipe.pantry !== undefined);
	// The tag line leaves out the tags a find already names, so a search for
	// "brot" does not show "brotzeit" twice, one line apart.
	const tags = $derived.by(() => {
		const named = new Set(
			recipe.match?.finds
				.filter((find) => find.field === 'tags')
				.flatMap((find) => find.items.map((item) => item.parts.map((part) => part.text).join('')))
		);
		return recipe.tags.filter((tag) => !named.has(tag));
	});
	// The photo fades in once it has loaded, over the skeleton's tint that
	// holds its place, rather than popping in as the list scrolls. One the
	// browser already has (a way back from the recipe) is there at once and
	// never fades. Keyed by the image id, as `failed` is.
	let loaded = $state<string | null>(null);
	function seeLoaded(img: HTMLImageElement) {
		if (img.complete && img.naturalWidth > 0) {
			loaded = recipe.coverImageId;
		}
	}

	// The photo's own shape, between 4:5 portrait and 16:9 landscape, from
	// the size that comes with the card, so the tile has its height before
	// the picture loads and the grid places the card once. Square when the
	// service does not know the size. On every width the tile keeps that
	// shape up to 8:7 (`tileRatio`), so a portrait photo stands tall and a
	// landscape one lies a little wider, and the masonry keeps its loose
	// rhythm. Text past the photo's lower third lengthens the card below it
	// (see the photo block).
	const tile = $derived(
		recipe.coverWidth && recipe.coverHeight ? tileRatio(recipe.coverWidth / recipe.coverHeight) : 1
	);

	// The title covers the lower part of the photo, so every card puts the
	// photo's focus (the dish) in the middle of the open part above the
	// title, zooming in by the least that gets it there and `MAX_LIFT_ZOOM`
	// at most (`liftPhoto`): one rule for every card size. The photo is
	// zoomed inside its own clipping box (`data-cover`), which a page change
	// glides, so the glide never shows the zoomed photo spilling out of the
	// card. The shade (`data-shade`) reaches from `--fade` above the title
	// to the photo's foot, so its height follows the text; the room below
	// (`--lift-room`, padding above the title) is left out, so a lengthened
	// card's scrim starts no higher than any other's. When even
	// `MAX_LIFT_ZOOM` leaves the dish under the title, the card grows by the
	// rest (`--lift-room`, a third of the flattest tile at most, so a tall
	// photo grows no more than a wide one) and the text moves down; the
	// photo grows with the card (see the photo block).
	// Read once: `placeCover` owns the room after the first frame.
	const remembered = untrack(() =>
		recipe.coverImageId && !src ? rooms[recipe.coverImageId] : undefined
	);
	let liftRoom = $state(untrack(() => remembered?.room ?? 0));
	// A measure in the page's layout pass, which observes the title alone:
	// its size never follows the room, while the photo's box and the text's
	// grow with it, and an observed box this measure grows in its own pass is
	// a "ResizeObserver loop". So a new room is written as state, which
	// attaches afresh and places the photo again once the card has its new
	// length, before the frame paints; so does a row of marks or tags that
	// comes or goes (`marksDown`, `marksFit`, `tagsShown`) and moves the
	// title without resizing it.
	function placeCover(img: HTMLImageElement) {
		void liftRoom;
		void marksDown;
		void marksFit;
		void tagsShown;
		// A cover without a stored size is placed by its own once loaded.
		if (!recipe.coverWidth || !recipe.coverHeight) void loaded;
		const focus = recipe.coverFocus ?? CENTER;
		const imageRatio =
			recipe.coverWidth && recipe.coverHeight
				? recipe.coverWidth / recipe.coverHeight
				: img.naturalWidth && img.naturalHeight
					? img.naturalWidth / img.naturalHeight
					: null;
		const box = img.parentElement;
		const article = img.closest('article');
		const title = article?.querySelector('h3');
		const text = article?.querySelector<HTMLElement>('[data-cover-over]');
		return watch(() => {
			// The used size, not `clientWidth`: that one is rounded, and a zoom
			// placed in a box a fraction too small left a sliver at the foot.
			const size = getComputedStyle(img);
			const w = parseFloat(size.width) || 0;
			const h = parseFloat(size.height) || 0;
			// Offsets, not client rects: they ignore the hover's scale.
			const shade =
				box && text ? `${box.offsetTop + box.offsetHeight - text.offsetTop}px` : undefined;
			// The room adds to the card's height exactly: it pads the text,
			// and the text's row grows by it.
			const height = article ? article.offsetHeight - liftRoom : 0;
			const setShade = () => {
				if (shade) box?.style.setProperty('--shade', shade);
				if (height) onheight?.(height);
			};
			if (!w || !h || !imageRatio)
				return {
					write: () => {
						setShade();
						img.style.objectPosition = img.style.transform = img.style.transformOrigin = '';
					}
				};
			// The tile's own height: the box grows past it with the card, while
			// the room and the focus's place are worked out in the tile, so the
			// growth never feeds itself and the crop stays the tile's.
			const tileH = w / tile;
			let top = tileH / 2;
			let room = liftRoom;
			if (title && box) {
				// The title's place without the room, so the room is worked out
				// from one fixed start and never feeds itself. Offsets too (both
				// from the article): client rects would follow the hover's scale
				// and a scaled-down card (the photo dialog's).
				const titleTop = title.offsetTop - box.offsetTop - liftRoom;
				top = Math.min(top, titleTop / 2);
				const { rect } = liftPhoto(focus, imageRatio, w, tileH, top, MAX_LIFT_ZOOM);
				const short = ((focus.y - rect.y) / rect.h) * tileH - top;
				room = top < tileH / 2 && short > 1 ? Math.round(Math.min(2 * short, w / TILE_MAX / 3)) : 0;
				top = Math.min(tileH / 2, (titleTop + room) / 2);
			}
			// A box grown past its tile keeps the dish where the tile shows it,
			// zooming by the least that holds it there with the photo reaching
			// the foot. The zoom stays within `MAX_LIFT_ZOOM` of the tile's plain
			// cover, so at the cap the dish slides down instead. A tile-sized
			// box gets the tile's crop. Placed in the box as it is: a new room
			// places it again in the box it makes.
			const tileCrop = liftPhoto(focus, imageRatio, w, tileH, top, MAX_LIFT_ZOOM).rect;
			const { position, transform, origin } = liftPhoto(
				focus,
				imageRatio,
				w,
				h,
				((focus.y - tileCrop.y) / tileCrop.h) * tileH,
				(MAX_LIFT_ZOOM * Math.max(w, tileH * imageRatio)) / Math.max(w, h * imageRatio)
			);
			// A card longer than the box's cap runs on below the photo: its foot
			// fades into the ground. The ground is painted only from where that
			// fade starts; above, and on a card the photo fills, the card is
			// lightbox (`.photo-card`), so its rounded corners show no seam of
			// ground. A search's finds below sit on their own surface.
			const fade = !!box?.parentElement && box.parentElement.offsetHeight > box.offsetHeight + 1;
			const lightbox = fade && box ? `calc(${box.offsetHeight}px - 3rem)` : '100%';
			return {
				write: () => {
					setShade();
					img.style.objectPosition = position;
					img.style.transform = transform;
					img.style.transformOrigin = origin;
					box?.toggleAttribute('data-fade', fade);
					article?.style.setProperty('--lightbox-h', lightbox);
					liftRoom = room;
					// Not the photo dialog's preview: it has a width of its own.
					if (!src && recipe.coverImageId) rooms[recipe.coverImageId] = { room, lightbox };
				}
			};
		}, title ?? img);
	}

	// The heart is filled when the viewer stands behind the count: their own
	// mark, or their own recipe, which only others can mark. An outline
	// when the marks are only others' on somebody else's recipe.
	const filled = $derived(recipe.tasty || session.user?.id === recipe.createdBy.id);

	const tastyLabel = $derived(
		recipe.tastyCount === 1
			? m.recipe_tasty_count_one()
			: m.recipe_tasty_count({ count: recipe.tastyCount })
	);

	// One title size for photo and text cards alike, so the list reads as one
	// set and the hover wave (em-based) keeps one ratio to its title: one step
	// smaller on a 320px phone's narrow card, so words like "Rinderrouladen"
	// fit a line, and one step down for a long title, which past 40
	// characters needs its third line on most cards.
	const LONG_TITLE = 40;
	const long = $derived(recipe.title.length > LONG_TITLE);
	const oneWord = $derived(!/\s/.test(recipe.title.trim()));
	const size = $derived(
		long
			? 'text-body-sm leading-snug desk:text-card-sm'
			: 'text-body leading-snug narrow-card:text-body-sm desk:text-card'
	);

	// Three lines at most on every card, and the "…" never follows a hyphen.
	// Every title hyphenates (`hyphenate-words`); only a fragment that cannot
	// hyphenate at all breaks anywhere (`wrap-break-word`, `wrap-anywhere`
	// for a single word) rather than run out of the card unseen. A title
	// that needs more than three lines is cut by hand (`cut`, see
	// `watchCut`): the clamp's own "…" would follow the third line's hyphen,
	// or a letter.
	let cut = $state<string | null>(null);
	const titleType = $derived(
		`line-clamp-3 font-display font-medium text-pretty hyphenate-words [grid-area:1/1] ${size} ${
			oneWord ? 'wrap-anywhere' : 'wrap-break-word'
		}`
	);

	// Every measure below runs in the page's one layout pass (`watch`,
	// `#lib/layout-pass`): it reads the card and returns what to write, so
	// every card is read before any of them changes. Whatever a measure reads
	// is not tracked: an attachment that depends on state reads it itself.

	// The tags show whole or not at all: as many as fit the line, then "+n"
	// for the rest; when not even the first fits, no line. Every tag stays in
	// the DOM to be measured; the ones that do not fit are laid out of flow
	// and invisible.
	let shownTags = $state(Infinity);
	// Whether the tags line shows at all (a phone's photo card hides it): the
	// marks then sit at its end, so they always close the card at the bottom right.
	let tagsShown = $state(false);
	function fitTags(line: HTMLElement) {
		// Read, so the attachment runs again for a new set of tags.
		void tags;
		return watch(() => {
			const showing = line.offsetParent !== null;
			const widths = [...line.querySelectorAll<HTMLElement>('[data-tag]')].map(
				(tag) => tag.offsetWidth
			);
			// The widest "+n" there can be, so the count never outgrows the
			// room it was measured into.
			const more = line.querySelector<HTMLElement>('[data-more-widest]')!.offsetWidth;
			let used = 0;
			let shown = 0;
			for (const [i, width] of widths.entries()) {
				const rest = i < widths.length - 1 ? more : 0;
				if (used + width + rest > line.clientWidth) break;
				used += width;
				shown = i + 1;
			}
			return {
				write: () => {
					tagsShown = showing;
					shownTags = shown;
				}
			};
		}, line);
	}

	// A card with neither time nor tags sets its marks beside the title, so
	// no line is left holding them alone.
	const bare = $derived(!time && tags.length === 0);
	// A text card's subtitle (see `body`); the service sends "" without a
	// description. A search's finds take its place: they are what was asked
	// for, and both together made the tallest card in the results.
	const summary = $derived(photo || hasFinds ? '' : recipe.summary);
	// It hyphenates and is cut like the title.
	let summaryCut = $state<string | null>(null);
	// A phone's small tile leaves the subtitle out in CSS (`desk:grid`), so
	// whether it shows is measured, as the tags' line is (`tagsShown`): a
	// bare card's marks end the subtitle where it shows, else the title.
	// Measured from the title, which always shows and whose width follows
	// the card's across that change.
	let summaryShown = $state(false);
	const subtitled = $derived(!!summary && summaryShown);
	function seeSummary(box: HTMLElement) {
		return watch(
			() => {
				const shown = getComputedStyle(box).display !== 'none';
				return { write: () => (summaryShown = shown) };
			},
			box.closest('article')?.querySelector('h3') ?? null
		);
	}
	const subtitleType =
		'line-clamp-2 font-display text-caption leading-snug text-pretty wrap-break-word hyphenate-words italic [grid-area:1/1] desk:text-body-sm';
	const ink = $derived(
		photo ? 'text-lightbox-foreground' : 'text-accent-foreground desk:text-primary'
	);

	// A text may also break after a comma, slash, semicolon or underscore a
	// letter follows without a space ("Sahne,Knoblauch"), so a run of words
	// typed without spaces breaks where a reader would, not between two
	// letters: the pieces between those places, laid out with a `<wbr>`.
	const pieces = (text: string) => text.split(/(?<=[,;/_])(?=\p{L})/u);

	// Where to cut a text that needs more lines than its clamp - the title
	// three, the subtitle two. The cut is the longest start of the text that
	// fits with a "…", found by halving, without the punctuation it would
	// end on; it goes back to the last whole word when that still fills
	// every line, so a long word does not leave a line empty. Measured on a
	// hidden copy of the element in the off-flow measurer (`measuringCopy`),
	// so the halving lays out the measurer, never the list: measuring the
	// text itself would bring the whole text back, and the cut, back and
	// forth. A cut text keeps the whole text in place, transparent, which
	// sets its height and is what assistive tech reads; the cut is the layer
	// drawn over it (see `body`). So a cut measured at an old width never
	// changes the card's height while it lasts. The copy takes the text's
	// room for the marks (`pad`, see `fitLastLine`), so a cut leaves them
	// room after its "…". That room is read from state, not from the
	// element: `fitLastLine` sets it in the same pass, after this measure
	// has read. Reading it attaches afresh, and the cut is measured again
	// once that update is done, before the frame paints.
	function watchCut(full: () => string, set: (cut: string | null) => void, pad: () => string) {
		return (element: HTMLElement) => {
			const whole = full().trim();
			const room = pad();
			const fits = (copy: HTMLElement, text: string) => {
				copy.replaceChildren(
					...pieces(text).flatMap((piece, i) =>
						i ? [document.createElement('wbr'), piece] : [piece]
					)
				);
				return copy.scrollHeight <= copy.clientHeight + 1;
			};
			const cutAt = (end: number) => `${whole.slice(0, end).replace(/[\s,;:./_\-–—]+$/, '')}…`;
			const cut = (layout: string) =>
				measuringCopy(element, false, (copy) => {
					copy.style.cssText = layout;
					if (fits(copy, whole)) return null;
					// A cut fills its lines up to the "…", so it breaks plainly:
					// `text-pretty` laid one cut out on three lines here and on
					// two in the drawn layer (WebKit), which left a line empty.
					copy.style.textWrap = 'wrap';
					const lines = copy.clientHeight;
					let low = 1;
					let high = whole.length - 1;
					while (low < high) {
						const mid = Math.ceil((low + high) / 2);
						if (fits(copy, cutAt(mid))) low = mid;
						else high = mid - 1;
					}
					const word = whole.lastIndexOf(' ', low);
					return word > 0 && fits(copy, cutAt(word)) && copy.clientHeight === lines
						? cutAt(word)
						: cutAt(low);
				});
			return watch(() => {
				// The used width, not `clientWidth` (`look`): that one is
				// rounded, and a copy half a pixel wider than the text fits a
				// line the text does not.
				const layout = look(element, room);
				let shortened: string | null = null;
				return { probe: () => (shortened = cut(layout)), write: () => set(shortened) };
			}, element);
		};
	}

	// With no facts the marks sit at the right end of the last line - the
	// subtitle's, or the title's without one - in its grid cell. When that
	// line leaves them no room, the text reserves their width at its end
	// (`marksPad`), so it breaks earlier and the marks end its new last line.
	// A text that is cut with the padding is cut to make that room too
	// (`watchCut`), so the marks follow its "…" and the clamp holds its
	// height. Only when the padding costs more than the one line the marks
	// would take below, without a cut, do they take the line below. Measured
	// against the whole text's own line boxes, never the cut, so it follows
	// the browser's line breaks and hyphens and does not depend on the cut
	// it sets. Both layouts are measured on one copy of the whole text in
	// the measurer, without the padding and with it: measuring the text in
	// the layout it was given flipped the answer every time. Inline, the
	// marks are centered on the last line (`marksShift`): taller than a
	// subtitle's line, they would otherwise reach up into the line above it,
	// and hang a little below instead (CSS cannot: aligned by their baseline
	// they still reached into it). The fit is measured in physical px
	// (`right`) while the padding is logical (`inline-end`): right to left,
	// this would need `left`.
	let inlineMarks = $state<HTMLElement | null>(null);
	let marksFit = $state(true);
	let marksShift = $state(0);
	let marksPad = $state(0);
	// The room on the title's layers, or on the subtitle's (see `body`).
	const titlePad = $derived(bare && !subtitled && marksPad ? `${marksPad}px` : undefined);
	const summaryPad = $derived(bare && subtitled && marksPad ? `${marksPad}px` : undefined);
	function fitLastLine(text: HTMLElement) {
		const marks = inlineMarks;
		// Read, so a new text is measured even when its size stays.
		void recipe.title;
		void subtitled;
		// The marks stand at the last line's right end, clear of its last glyph.
		const CLEAR = 6;
		const lastLine = (layout: string, width: number, lineHeight: number) =>
			measuringCopy(text, true, (copy) => {
				copy.style.cssText = layout;
				const overflows = () => copy.scrollHeight > copy.clientHeight + 1;
				// A text cut without the padding ends in a full line and a "…".
				if (!overflows()) {
					const range = document.createRange();
					range.selectNodeContents(copy);
					const lines = [...range.getClientRects()].filter((line) => line.width > 0);
					const last = Math.max(...lines.map((line) => line.bottom));
					const left = copy.getBoundingClientRect().right - width;
					const fit = lines
						.filter((line) => line.bottom > last - lineHeight / 2)
						.every((line) => line.right <= left);
					if (fit) return { fit, pad: 0 };
				}
				const height = copy.scrollHeight;
				copy.style.paddingInlineEnd = `${width}px`;
				const fit = overflows() || copy.scrollHeight <= height + lineHeight + 1;
				return { fit, pad: fit ? width : 0 };
			});
		return watch(
			() => {
				const width = (marks?.offsetWidth ?? 0) + CLEAR;
				const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
				const shift = ((marks?.offsetHeight ?? 0) - lineHeight) / 2;
				const layout = look(text, '0px');
				let found = { fit: true, pad: 0 };
				return {
					probe: () => (found = lastLine(layout, width, lineHeight)),
					write: () => {
						marksFit = found.fit;
						marksPad = found.pad;
						marksShift = shift;
					}
				};
			},
			text,
			marks
		);
	}

	// Whether the marks leave the time's line (see the facts in `body`). The
	// line's width does not depend on where the marks sit, so measuring them
	// in either place cannot flip back and forth. The marks are watched too,
	// since they grow on their own (a tasty count from 9 to 10); reading
	// `marksDown` attaches afresh once they have moved, to watch them where
	// they are now.
	// Where the author's and the editor's circles do not both fit beside the
	// time, the author's shows alone (`authorOnly`) before the marks leave
	// the line: on a 360px phone "2 Std 10 Min" and two circles did not fit.
	// The editor's circle stays measurable (`data-editor`), so the choice is
	// worked out from both widths and never flips back and forth.
	let marksDown = $state(false);
	let authorOnly = $state(false);
	function fitMarks(line: HTMLElement) {
		// Read, so the attachment runs again when the marks move or the tags
		// line comes or goes: both make a new marks element to watch.
		void marksDown;
		void tagsShown;
		const marks = line.closest('article')!.querySelector<HTMLElement>('[data-marks]');
		return watch(
			() => {
				const time = line.querySelector<HTMLElement>('[data-time]')!.offsetWidth;
				const gap = parseFloat(getComputedStyle(line).columnGap) || 0;
				// The marks' negative right margin (`desk:-mr-px`) gives room back.
				const givenBack = marks ? -parseFloat(getComputedStyle(marks).marginRight) || 0 : 0;
				const room = line.clientWidth + givenBack - time - gap;
				const editor = marks?.querySelector<HTMLElement>('[data-editor]');
				const shown = marks?.offsetWidth ?? 0;
				const extra = editor
					? editor.offsetWidth + (parseFloat(getComputedStyle(editor).marginLeft) || 0)
					: 0;
				const one = authorOnly ? shown : shown - extra;
				// On a line of their own both fit again, so both show there.
				// Beside the tags (desktop) the tags give way instead (`fitTags`).
				const alone =
					!!editor && !(tagsShown && tags.length > 0) && one + extra > room && one <= room;
				const down = one + (alone ? 0 : extra) > room;
				return {
					write: () => {
						authorOnly = alone;
						marksDown = down;
					}
				};
			},
			line,
			marks
		);
	}

	// The drawing's band starts below the top corners' marks wherever the
	// marks could reach over it: on a two-column phone always, since the
	// narrow card centers the drawing under the star's place, so a card
	// keeps its height whether it is a favorite or not; in the desktop look,
	// whose wide side padding clears the star, only when the top-left corner
	// holds a mark (see `corner`): the pantry stamp or a count. Exactly one
	// class per width, so none of them compete.
	const marked = $derived(recipe.pantry !== undefined || recipe.tastyCount > 0);
	const band = $derived(marked ? 'desk:pt-12' : 'desk:pt-4.5');

	// The cloth under a text card follows its tint: diagonal gingham,
	// ticking or dots.
	const cloth = $derived(tintFor(recipe.id).replace('bg-tint-', 'cloth-'));
</script>

<!--
	The star and the tasty mark are one pair of chips, one in each top corner:
	as tall as each other, concentric with their corners, on the same ground.
	Over a photo that ground is the card's own scrim (`photo-chip`), so the
	marks read as part of the card rather than laid over it; on a text card
	it is the surface, outlined and raised. Both only show what is: nothing
	on a card writes, so a mis-tap while scrolling opens the recipe and
	never sets a mark the household sees. The star and the heart are set on
	the recipe page, the heart as a verdict after cooking.
-->
{#snippet star()}
	<span
		data-card-star
		role="img"
		aria-label={m.recipe_favorite()}
		class="flex size-6 items-center justify-center desk:size-7.5 roomy:size-9"
	>
		<StarIcon class="size-3.5 fill-primary text-primary desk:size-4.5 roomy:size-5" />
	</span>
{/snippet}

<!-- The caller gives the chip its display and its place. A chip lets a
     tap through to the card's link under it. -->
{#snippet chip(extra: string, content: Snippet)}
	<div
		data-cover-chip
		class="pointer-events-none rounded-pill {photo
			? 'photo-chip'
			: 'bg-surface text-text shadow-card ring-1 ring-border forced-colors:outline forced-colors:-outline-offset-1'} {extra}"
	>
		{@render content()}
	</div>
{/snippet}

<!-- The tasty mark, mirroring the star: the count, once somebody finds the
     recipe tasty, its heart filled or an outline (`filled`). -->
{#snippet tastyCount()}
	<span
		title={tastyLabel}
		data-filled={filled || undefined}
		class="inline-flex h-6 items-center gap-1 pr-2 pl-1.5 text-micro font-semibold whitespace-nowrap desk:h-7.5 desk:pr-2.5 desk:text-caption roomy:h-9 roomy:gap-1.5 roomy:pr-3 roomy:pl-2 roomy:text-body-sm"
	>
		<Heart
			class="size-3.5 desk:size-4.5 roomy:size-5 {filled
				? 'fill-primary text-primary'
				: 'text-text-muted'}"
			aria-hidden="true"
		/>
		<span aria-hidden="true">{recipe.tastyCount}</span>
		<span class="sr-only">{tastyLabel}</span>
	</span>
{/snippet}

<!-- The initials at the end of the card's facts. `relative` lifts them out
     of the link's `::after`, so a tap reaches their popover instead of
     opening the recipe. They close the card's bottom-right corner as the
     star opens its top-right one: as far in from the side and the foot as
     the star is from the side and the top (12px; 15px in the desktop look, 16px in the large size),
     whose padding the margin evens out. -->
{#snippet marks()}
	<div data-marks class="flex shrink-0 items-center desk:-mr-px roomy:mr-0 narrow-card:mr-0.5">
		<div class="relative">
			<AuthorInitials
				createdBy={recipe.createdBy}
				updatedBy={recipe.updatedBy}
				anchor={cardEl}
				fresh={recipe.newComments}
				scrim={photo}
				{authorOnly}
			/>
		</div>
	</div>
{/snippet}

<!-- The marks on the last line of a card without facts (see `fitLastLine`). -->
{#snippet lastLineMarks()}
	<div
		bind:this={inlineMarks}
		class="flex justify-self-end text-caption leading-snug {marksFit
			? 'self-end [grid-area:1/1]'
			: 'mt-1'}"
		style:translate={marksFit ? `0 ${marksShift}px` : undefined}
	>
		{@render marks()}
	</div>
{/snippet}

<!-- The top-left corner, mirroring the star: in an ingredient search the
     pantry stamp (how much the recipe still needs; see PantryStamp), then
     the tasty mark. A phone's two-column card has no room for the mark, nor
     has a phone's card beside the stamp, so it shows in the desktop look
     (`desk:`), beside the stamp from md up. Before the link in the
     document, so Tab reaches the stamp first as the eye does; `z-10` lifts
     the corner over the link's `::after`, which comes later, and the corner
     lets a tap through to it everywhere but on the stamp. -->
{#snippet corner()}
	<div
		class="pointer-events-none absolute top-3 left-3 z-10 flex gap-1.5 desk:top-3.75 desk:left-3.75 roomy:top-4 roomy:left-4"
	>
		{#if recipe.pantry}
			<span data-cover-chip class="pointer-events-auto flex">
				<PantryStamp
					title={recipe.title}
					missing={missing.length}
					pressed={focused}
					onpress={onfocuspantry}
				/>
			</span>
		{/if}
		{#if recipe.tastyCount > 0}
			{@render chip(recipe.pantry ? 'hidden md:flex' : 'hidden desk:flex', tastyCount)}
		{/if}
	</div>
{/snippet}

<!-- On a search's results: where each word the title does not show was
     found. Below the photo on a photo card, on the elevated surface. -->
{#snippet findsBlock()}
	{#if recipe.pantry}
		<PantryFinds used={recipe.pantry.used} {missing} finds={recipe.match?.finds} {highlightKey} />
	{/if}
	{#if finds.length > 0}
		<SearchFinds {finds} pantry={recipe.pantry !== undefined} />
	{/if}
{/snippet}

<!-- A text laid out with a `<wbr>` between its pieces (see `pieces`). -->
{#snippet broken(text: string)}
	{#each pieces(text) as piece, i (i)}{#if i}<wbr />{/if}{piece}{/each}
{/snippet}

<!-- Title, then the facts: one line of time and marks, the tags under it. -->
{#snippet body()}
	<!--
		The title is what you recognize the card by, so it wraps, up to three
		lines (see `titleType`); `hyphens-auto` follows the document's
		language, the account's locale.

		The clamp cuts below the third line, and what it lets through is a
		narrow band: the display face's descenders reach below the line box
		and a fourth line's accents (Ä, Ö, Ü) reach above it
		(`clamp-descenders`). The hover line hangs lower than that band, so it
		lives on a layer of its own in the same grid cell: the title again,
		hidden from assistive tech, whose clamp leaves 0.35em for the wave. It
		is transparent, unless the title is cut: then it shows the cut and the
		title under it turns transparent (see `watchCut`). One `minmax(0, 1fr)`
		column gives both exactly the same width, so a line never breaks in
		one and not the other. Forced colors (Windows High Contrast) override
		`text-transparent`, so there both layers would paint the title twice:
		the layer is hidden and the title itself shows, clamped by the browser.

		With no facts at all the marks share the grid cell of the last line -
		the subtitle's, or the title's without one - at its end. When it
		leaves them no room, the text makes room by breaking earlier, or by
		a cut that ends sooner, both layers alike so they still break the
		same; only when that costs more than the one line the marks would
		take below, without a cut, do they take the line below (see
		`fitLastLine`).
	-->
	<!-- Inline marks hang `marksShift` below the last line; the padding makes
	     room for that, so they keep the corner's inset. -->
	<div
		class="grid grid-cols-1"
		style:padding-bottom={bare && !subtitled && marksFit ? `${marksShift}px` : undefined}
	>
		<h3
			id={titleId}
			{@attach watchCut(
				() => recipe.title,
				(text) => (cut = text),
				() => titlePad ?? '0px'
			)}
			{@attach (title) => (bare && !subtitled ? fitLastLine(title) : undefined)}
			class="clamp-descenders {titleType} {cut === null
				? ink
				: 'text-transparent [text-shadow:none]'}"
			style:padding-inline-end={titlePad}
		>
			<!-- The anchor must not be positioned itself, or its `::after` would
			     stretch over the title instead of over the card. It breaks its
			     decoration per line like the drawn layer's `squiggle`: WebKit's
			     `text-pretty` breaks a `clone` box differently, which set the
			     wave under other lines than the title's. -->
			<a
				href={resolve('/recipes/[slug]', { slug: recipe.slug })}
				class="box-decoration-clone outline-none after:absolute after:inset-0 after:content-['']"
			>
				{@render broken(recipe.title)}
			</a>
		</h3>
		<p
			aria-hidden="true"
			data-cut={cut}
			style:padding-inline-end={titlePad}
			class="pointer-events-none -mb-[0.35em] pb-[0.35em] select-none forced-colors:hidden {titleType} {cut ===
			null
				? 'text-transparent [text-shadow:none]'
				: `${ink} text-wrap!`}"
		>
			<span class="squiggle">{@render broken(cut ?? recipe.title)}</span>
		</p>
		{#if bare && !subtitled}
			{@render lastLineMarks()}
		{/if}
	</div>
	<!-- A text card's subtitle, like a menu's line under the dish: the
	     recipe's summary in the display face's italic, two lines at most. A
	     photo card leaves it out, so the scrim does not grow over the dish,
	     and so does a search's result, which shows its finds instead, and a
	     phone's small tile (below `desk`), where it made a text card twice as
	     tall as its photo neighbors. A cut
	     subtitle is drawn like a cut title (see `watchCut`). -->
	{#if summary}
		<div
			{@attach seeSummary}
			class="mt-1.5 hidden grid-cols-1 desk:mt-2 desk:grid"
			style:padding-bottom={bare && marksFit ? `${marksShift}px` : undefined}
		>
			<p
				{@attach watchCut(
					() => summary,
					(text) => (summaryCut = text),
					() => summaryPad ?? '0px'
				)}
				{@attach (text) => (bare && subtitled ? fitLastLine(text) : undefined)}
				style:padding-inline-end={summaryPad}
				class="{subtitleType} {summaryCut === null ? 'text-text/80' : 'text-transparent'}"
			>
				{@render broken(summary)}
			</p>
			{#if summaryCut !== null}
				<p
					aria-hidden="true"
					data-cut={summaryCut}
					style:padding-inline-end={summaryPad}
					class="pointer-events-none text-wrap! text-text/80 select-none forced-colors:hidden {subtitleType}"
				>
					{@render broken(summaryCut)}
				</p>
			{/if}
			{#if bare && subtitled}
				{@render lastLineMarks()}
			{/if}
		</div>
	{/if}
	{#if !photo && hasFinds}
		{@render findsBlock()}
	{/if}
	<!-- The facts: the time, whole and with its clock - "2 Std 1…" would read
	     as wrong data - and the marks at the right end of the last line, so
	     they always close the card at its bottom right: the tags' line when
	     it shows, which gives way to "+n", else the time's. When they do not
	     fit beside the time, they take the line below on their own. -->
	{#if time}
		<div
			{@attach fitMarks}
			class="mt-1 flex items-center text-caption leading-snug desk:mt-1.5 desk:gap-2 {photo
				? 'gap-1 text-lightbox-foreground'
				: 'gap-1 text-accent-foreground'}"
		>
			<p data-time class="flex shrink-0 items-center gap-1 font-semibold whitespace-nowrap">
				<Clock
					class="size-3.5 shrink-0"
					aria-hidden="true"
				/>{#if shortTime === time}{time}{:else}<span aria-hidden="true">{shortTime}</span><span
						class="sr-only">{time}</span
					>{/if}
			</p>
			{#if !marksDown && !(tagsShown && tags.length > 0)}
				<div class="ml-auto flex">{@render marks()}</div>
			{/if}
		</div>
	{/if}
	{#if !bare && (tags.length > 0 || marksDown || !time)}
		<!-- The gap above sits on what the line shows, not on the line: a phone's
		     photo card hides its tags, and an empty line's margin lifted the
		     marks 2px off the corner. -->
		<div class="flex items-center gap-2 text-caption leading-snug">
			{#if tags.length > 0}
				<p
					{@attach fitTags}
					class="flex min-w-0 flex-1 overflow-hidden whitespace-pre {photo
						? 'hidden text-lightbox-foreground/85 desk:flex'
						: 'text-text'} {shownTags === 0 ? 'h-0' : 'mt-0.5'}"
				>
					{#each tags as tag, i (tag)}
						<span data-tag class="shrink-0 {i < shownTags ? '' : 'invisible absolute'}"
							>{i > 0 ? ', ' : ''}{tag}</span
						>
					{/each}
					<span
						data-more
						class="shrink-0 ps-1 {shownTags > 0 && shownTags < tags.length
							? ''
							: 'invisible absolute'}">+{tags.length - Math.min(shownTags, tags.length)}</span
					>
					<span data-more-widest aria-hidden="true" class="invisible absolute ps-1"
						>+{tags.length}</span
					>
				</p>
			{/if}
			{#if marksDown || !time || (tagsShown && tags.length > 0)}
				<div class="ml-auto flex {marksDown ? 'mt-1' : 'mt-0.5'}">{@render marks()}</div>
			{/if}
		</div>
	{/if}
{/snippet}

<!--
	The card is a stretched link, not a link wrapped around the card: the
	anchor holds the title alone and grows an `::after` over the whole card
	for the click target. Everything else - the author initials, the pantry
	stamp, and the star and tasty marks shown over them - is then a sibling
	of the link rather than content inside it, which is what lets the first
	two be buttons at all
	(interactive content inside an `<a>` is invalid HTML and a focus trap),
	while Tab still finds one stop per interactive thing. Nothing between the
	anchor and the article may be positioned, or the `::after` stretches
	over that instead: the photo and the scrim stack in a grid, and the
	text's grid item takes `z-1`, which a grid item honors unpositioned, to
	paint over them.

	Two shapes, each as tall as its content, since the grid is a masonry. A
	photo card is the photo: its title, facts and marks sit on a scrim over
	the photo's lower part. A recipe without a photo is a cover in its tint,
	a line drawing over a cloth above the title in the display face.

	Hover and focus live on this wrapper through `has-[a:…]` and the
	`card-hover` variant, not on the anchor, so an effect covers the whole
	card while still answering to the link alone: pointing at the initials
	leaves the card at rest. Hovered, the card is picked up
	like an index card off a pile: it rises, tips a little and its shadow
	deepens, while the `squiggle` line draws itself under the title. Every
	card tips the same way, and arriving and leaving are timed apart on
	purpose - the tip springs in 90ms late, the return is quick and flat.
	With both moving at once and mirrored, running the pointer across a row
	read as one seesaw rocking two cards. Reduced motion keeps the shadow
	and the line and drops the movement.

	The card the tick row works on (`focused`) wears the focus outline.

	`<article>` labeled by the title, rather than a bare `<div>`: the title
	is the only thing that names it, and this gives the whole card a name a
	screen reader can announce and a test can address.

	A card "Load more" brought rises into place from a little below,
	staggered through its batch (50ms each, the ninth on together). The
	place in the batch is `--rise`, so the overview's arrival after a
	sign-in (`data-arrival`, app.css) can retime the same rise. Only the
	`transform` animates: placement is `left`/`top` and the hover tilt uses
	`translate` and `rotate`, which compose with it. Reduced motion drops
	it. `isolate` makes the card its own stacking context.
-->
<article
	bind:this={cardEl}
	style:--lift-room={liftRoom ? `${liftRoom}px` : undefined}
	style:--lightbox-h={remembered?.lightbox}
	data-card={recipe.id}
	aria-labelledby={titleId}
	class="group @container relative isolate origin-bottom overflow-hidden rounded-3xl shadow-card transition-[translate,rotate,box-shadow] duration-160 ease-out has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-primary dark:shadow-none {focused
		? 'outline-2 outline-offset-2 outline-primary'
		: ''} motion-reduce:transition-none card-hover:shadow-lift card-hover:delay-90 card-hover:duration-420 card-hover:ease-spring motion-safe:card-hover:-translate-y-1 motion-safe:card-hover:-rotate-[1.2deg] dark:card-hover:shadow-none desk:rounded-4xl roomy:rounded-5xl {rise ===
	null
		? ''
		: '[animation-delay:calc(var(--rise)*50ms)] motion-safe:animate-rise'} {photo
		? 'photo-card'
		: tintFor(recipe.id)}"
	style:--rise={rise === null ? undefined : Math.min(rise, 8)}
>
	{@render corner()}
	{#if photo}
		<!-- Two rows: the photo's upper two thirds, and the text's row of at
		     least its lower third. The photo spans both, its tile's height at
		     least; the text sits at the foot and may cover that lower third at
		     most. More text (a long title on a narrow card, tags) lengthens
		     the card instead of covering the dish, and the photo grows with
		     it to the card's foot, the dish held where the tile shows it
		     (`placeCover`). It grows to 1.5 tile heights at most; past that
		     rare cap it fades into the card's ground (`data-fade`).
		     The photo darkens toward the text (`.scrim`, app.css), from
		     `--fade` above it. -->
		<div
			class="grid grid-cols-1 grid-rows-[calc(100cqw/var(--tile)*2/3)_minmax(calc(100cqw/var(--tile)/3+var(--lift-room,0px)),auto)] [--fade:1.5rem] desk:[--fade:2.25rem]"
			style:--tile={tile}
		>
			<div
				data-cover={recipe.slug}
				class="relative col-start-1 row-span-2 row-start-1 max-h-[calc(100cqw/var(--tile)*1.5)] min-h-[calc(100cqw/var(--tile))] overflow-hidden bg-skeleton transition-[scale] duration-500 ease-out data-fade:[mask-image:linear-gradient(to_bottom,var(--color-lightbox)_calc(100%-3rem),transparent)] motion-reduce:transition-none motion-safe:card-hover:scale-[1.04]"
			>
				<img
					src={src ?? imageUrl(recipe.id, recipe.coverImageId!, 'thumb')}
					alt=""
					loading="lazy"
					decoding="async"
					{@attach seeLoaded}
					{@attach placeCover}
					onload={(event) => seeLoaded(event.currentTarget as HTMLImageElement)}
					onerror={() => (failed = recipe.coverImageId)}
					class="absolute inset-0 size-full object-cover transition-opacity duration-500 ease-out motion-reduce:transition-none {loaded ===
					recipe.coverImageId
						? ''
						: 'opacity-0'}"
				/>
				<!-- The shade multiplies the photo, so it darkens like a shadow and
				     keeps the dish's contrast and colors, where a veil laid over
				     it read milky. It lives in the photo's own box: a blend mode
				     only mixes within its stacking context, and the text's box
				     (`z-1`) is one of its own. -->
				<div
					data-shade
					aria-hidden="true"
					class="scrim absolute inset-x-0 bottom-0 h-[calc(var(--shade,calc(100%/3_+_var(--fade)))-var(--lift-room,0px))] mix-blend-multiply"
				></div>
			</div>
			<!-- The text in a box of its own, which a page change slides in over
			     the landing photo (`data-cover-over`, page-transition.ts). It
			     takes `z-1` to paint over the photo's box, which its scale and
			     mask make a stacking context. -->
			<div
				data-cover-over
				class="z-1 col-start-1 row-start-2 -mt-(--fade) grid grid-cols-1 self-end"
			>
				<!-- Shown only while the box glides on its own (see the <style>). -->
				<div
					data-scrim-stand-in
					aria-hidden="true"
					class="scrim mt-[var(--lift-room,0px)] [grid-area:1/1]"
				></div>
				<div
					class="z-1 px-3 pt-[calc(var(--fade)+var(--lift-room,0px))] pb-3 [grid-area:1/1] [text-shadow:var(--scrim-text-shadow)] desk:px-4 desk:pb-3.75 roomy:pb-4 narrow-card:px-2.5"
				>
					{@render body()}
				</div>
			</div>
		</div>
		{#if hasFinds}
			<div class="bg-surface-elevated px-3 pt-2 pb-3 desk:px-4 desk:pb-4">
				{@render findsBlock()}
			</div>
		{/if}
	{:else}
		<!-- The cover, one cloth from top to bottom: strong under the drawing,
		     soft under the title, the drawing's band scalloped like a paper
		     doily. The drawing is centered on the card, its band starting low
		     enough on a phone to clear a favorite's star (measured; see the memory's
		     design system). It never dominates the card: 64px tall on a
		     phone, whatever the title; from md up a share of
		     the card's width up to a ceiling, so cards of one size draw at one
		     size and a wide card does not grow a huge cup. A page change glides
		     the whole cloth, as it does a photo, and slides the text in once
		     it has landed (`data-cover-over`, page-transition.ts). -->
		<div data-cover={recipe.slug} class="cloth soft {cloth}">
			<div
				class="cloth scallop {cloth} px-3 pt-11 pb-3.5 text-primary desk:px-14 desk:pb-2.5 {band}"
			>
				<CoverArt motif={drawing} class="h-16 w-full desk:h-[clamp(64px,34cqw,112px)]" />
			</div>
			<div
				data-cover-over
				class="px-3 pt-1 pb-3 desk:px-4 desk:pt-1.5 desk:pb-3.75 roomy:pb-4 narrow-card:px-2.5"
			>
				{@render body()}
			</div>
		</div>
	{/if}
	<!-- The star mirrors the tasty mark in the opposite corner (see `chip`),
	     on a favorite only. -->
	{#if recipe.favorite}
		{@render chip(
			'absolute top-3 right-3 z-10 flex desk:top-3.75 desk:right-3.75 roomy:top-4 roomy:right-4',
			star
		)}
	{/if}
</article>

<style>
	/* The drawing's band: a row of half discs hanging from its lower edge. */
	.scallop {
		mask:
			linear-gradient(var(--color-lightbox) 0 0) top / 100% calc(100% - 5px) no-repeat,
			radial-gradient(5px at 50% 0, var(--color-lightbox) 96%, transparent) bottom / 10px 5px
				repeat-x;
	}
</style>
