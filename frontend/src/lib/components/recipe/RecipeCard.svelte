<script lang="ts">
	import { resolve } from '$app/paths';
	import type { Snippet } from 'svelte';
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
	import { cardRatio, objectFocus } from '#lib/images/focus.js';
	import { coverMotifs, type Motif } from '#lib/recipe/motif.js';
	import { tintFor } from '#lib/recipe/placeholder.js';
	import { photoTint } from '#lib/recipe/photo-tint.js';
	import AuthorInitials from './AuthorInitials.svelte';
	import CoverArt from './CoverArt.svelte';
	import SearchFinds from './SearchFinds.svelte';
	import FavoriteStar from './FavoriteStar.svelte';
	import PantryFinds from './PantryFinds.svelte';
	import PantryStamp from './PantryStamp.svelte';
	import TastyButton from './TastyButton.svelte';

	let {
		recipe,
		motif,
		rise = null,
		ticked = [],
		focused = false,
		onfocuspantry,
		highlightKey = null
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
	} = $props();

	const time = $derived(formatMinutes(recipe.totalMinutes));
	// `$props.id()` only runs as its own top-level declaration.
	const uid = $props.id();
	const titleId = `${uid}-title`;

	// Handed to the initials' popover as its anchor, so the panel lines up
	// with the card rather than with the two small circles inside it.
	let cardEl = $state<HTMLElement | null>(null);

	// The service refuses the author's own mark, so the author gets the
	// count without a button to press.
	const own = $derived(session.user?.id === recipe.createdBy.id);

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
	// The photo's telling color, read once it has loaded, for the scrim
	// (`.tinted`, photo-tint.ts). Keyed by the image id, as `loaded` is.
	let tinted = $state<{ id: string | null; color: string | null }>({ id: null, color: null });
	const photoColor = $derived(tinted.id === recipe.coverImageId ? tinted.color : null);
	function seeLoaded(img: HTMLImageElement) {
		if (img.complete && img.naturalWidth > 0) {
			loaded = recipe.coverImageId;
			// Once per image: a cached one calls this from the attachment and onload.
			if (tinted.id !== recipe.coverImageId)
				tinted = { id: recipe.coverImageId, color: photoTint(img) };
		}
	}

	// The photo's own shape, between 4:5 portrait and 16:9 landscape, from
	// the size that comes with the card, so the tile has its height before
	// the picture loads and the grid places the card once. Square when the
	// service does not know the size. On every width the tile keeps that
	// shape up to 8:7, so a portrait photo stands tall and a landscape one
	// lies a little wider, and the masonry keeps its loose rhythm; flatter
	// tiles read as small beside the tall ones, and the scrim would cover most
	// of the dish. A tall title grows the tile past
	// its ratio rather than clipping.
	const ratio = $derived(
		recipe.coverWidth && recipe.coverHeight ? cardRatio(recipe.coverWidth / recipe.coverHeight) : 1
	);
	const tileRatio = $derived(Math.min(ratio, 8 / 7));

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

	// Runs `fit` whenever one of the elements changes size - the observer's
	// first call comes before the first paint - and again once the web fonts
	// are in (they change every width), until the attachment is cleaned up.
	// Whatever `fit` reads is not tracked: an attachment that depends on
	// state reads it itself.
	function watch(fit: () => void, ...elements: (Element | null)[]) {
		let alive = true;
		if (document.fonts.status !== 'loaded') document.fonts.ready.then(() => alive && fit());
		const observer = new ResizeObserver(fit);
		for (const element of elements) if (element) observer.observe(element);
		return () => {
			alive = false;
			observer.disconnect();
		};
	}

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
			tagsShown = line.offsetParent !== null;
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
			shownTags = shown;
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
	// hidden copy of the element, made once: measuring the text itself
	// would bring the whole text back, and the cut, back and forth. A cut
	// text keeps the whole text in place, transparent, which sets its
	// height and is what assistive tech reads; the cut is the layer drawn
	// over it (see `body`). So a cut measured at an old width never changes
	// the card's height while it lasts. The copy takes the text's room for
	// the marks (`pad`, see `fitLastLine`), so a cut leaves them room after
	// its "…". That room is read from state, not from the element: it is set
	// in another observer's callback, which may run after this one, while
	// the element still has the old room. Reading it attaches afresh, and
	// the cut is measured again at once, before the frame paints. The first
	// attach leaves its measure to the observer's first call, which comes
	// before the first paint too: measured twice, 300 cards laid the list
	// out 300 times more while they mounted.
	const cutBefore = new WeakSet<Element>();
	function watchCut(full: () => string, set: (cut: string | null) => void, pad: () => string) {
		return (element: HTMLElement) => {
			const whole = full().trim();
			const room = pad();
			const copy = element.cloneNode(false) as HTMLElement;
			copy.removeAttribute('id');
			copy.setAttribute('aria-hidden', 'true');
			const fits = (text: string) => {
				copy.replaceChildren(
					...pieces(text).flatMap((piece, i) =>
						i ? [document.createElement('wbr'), piece] : [piece]
					)
				);
				return copy.scrollHeight <= copy.clientHeight + 1;
			};
			const cutAt = (end: number) => `${whole.slice(0, end).replace(/[\s,;:./_\-–—]+$/, '')}…`;
			const fit = () => {
				// The used width, not `clientWidth`: that one is rounded, and a
				// copy half a pixel wider than the text fits a line the text
				// does not.
				copy.style.cssText = `position:absolute;visibility:hidden;width:${getComputedStyle(element).width};padding-inline-end:${room}`;
				element.after(copy);
				let shortened: string | null = null;
				if (!fits(whole)) {
					// A cut fills its lines up to the "…", so it breaks plainly:
					// `text-pretty` laid one cut out on three lines here and on
					// two in the drawn layer (WebKit), which left a line empty.
					copy.style.textWrap = 'wrap';
					const lines = copy.clientHeight;
					let low = 1;
					let high = whole.length - 1;
					while (low < high) {
						const mid = Math.ceil((low + high) / 2);
						if (fits(cutAt(mid))) low = mid;
						else high = mid - 1;
					}
					const word = whole.lastIndexOf(' ', low);
					shortened =
						word > 0 && fits(cutAt(word)) && copy.clientHeight === lines ? cutAt(word) : cutAt(low);
				}
				copy.remove();
				set(shortened);
			};
			if (cutBefore.has(element)) fit();
			cutBefore.add(element);
			return watch(fit, element);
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
	// it sets. Both layouts are measured in one callback, the padding set by
	// hand and put back: measuring the text in the layout it was given
	// flipped the answer every time. Inline, the marks are centered on the
	// last line (`marksShift`): taller than a subtitle's line, they would
	// otherwise reach up into the line above it, and hang a little below
	// instead (CSS cannot: aligned by their baseline they still reached into
	// it). The fit is measured in physical px (`right`) while the padding is
	// logical (`inline-end`): right to left, this would need `left`.
	let inlineMarks = $state<HTMLElement | null>(null);
	let marksFit = $state(true);
	let marksShift = $state(0);
	let marksPad = $state(0);
	// The room on the title's layers, or on the subtitle's (see `body`).
	const titlePad = $derived(bare && !summary && marksPad ? `${marksPad}px` : undefined);
	const summaryPad = $derived(bare && summary && marksPad ? `${marksPad}px` : undefined);
	function fitLastLine(text: HTMLElement) {
		const marks = inlineMarks;
		// Read, so a new text is measured even when its size stays.
		void recipe.title;
		void summary;
		return watch(
			() => {
				// The marks stand at the last line's right end, clear of its
				// last glyph.
				const CLEAR = 6;
				const width = (marks?.offsetWidth ?? 0) + CLEAR;
				const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
				const overflows = () => text.scrollHeight > text.clientHeight + 1;
				const given = text.style.paddingInlineEnd;
				text.style.paddingInlineEnd = '0px';
				let fit = false;
				let pad = 0;
				// A text cut without the padding ends in a full line and a "…".
				if (!overflows()) {
					const range = document.createRange();
					range.selectNodeContents(text);
					const lines = [...range.getClientRects()].filter((line) => line.width > 0);
					const last = Math.max(...lines.map((line) => line.bottom));
					const left = text.getBoundingClientRect().right - width;
					fit = lines
						.filter((line) => line.bottom > last - lineHeight / 2)
						.every((line) => line.right <= left);
				}
				if (!fit) {
					const height = text.scrollHeight;
					text.style.paddingInlineEnd = `${width}px`;
					fit = overflows() || text.scrollHeight <= height + lineHeight + 1;
					if (fit) pad = width;
				}
				text.style.paddingInlineEnd = given;
				marksFit = fit;
				marksPad = pad;
				marksShift = ((marks?.offsetHeight ?? 0) - lineHeight) / 2;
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
	let marksDown = $state(false);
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
				marksDown = time + gap + (marks?.offsetWidth ?? 0) > line.clientWidth + givenBack;
			},
			line,
			marks
		);
	}

	// The drawing's band starts below the top corners' marks wherever the
	// marks could reach over it: on a two-column phone always, since the
	// star is always there and the narrow card centers the drawing under it;
	// in the desktop look, whose wide side padding clears the star, only
	// when the top-left corner holds a mark (see `corner`). A phone's corner
	// holds one when the pantry stamp or a count is there, from md up also
	// for the tasty button at 0. Exactly one class per width, so none of
	// them compete.
	const marked = $derived(recipe.pantry !== undefined || recipe.tastyCount > 0);
	const band = $derived(
		`${marked ? 'max-md:desk:pt-12' : 'max-md:desk:pt-4.5'} ${
			marked || !own ? 'md:pt-12' : 'md:pt-4.5'
		}`
	);

	// The cloth under a text card follows its tint: diagonal gingham,
	// ticking or dots.
	const cloth = $derived(tintFor(recipe.id).replace('bg-tint-', 'cloth-'));
</script>

<!--
	The star and the tasty mark are one pair of chips, one in each top corner:
	as tall as each other, concentric with their corners, on the same ground -
	the card's surface, outlined on a text card and raised by a shadow over a
	photo, where an outline read as a white rim (no blur: four backdrop
	filters per photo card made long lists stutter on phones), so a set mark
	keeps the primary in both themes.
-->
{#snippet star()}
	<FavoriteStar id={recipe.id} active={recipe.favorite} card />
{/snippet}

<!-- The caller gives the chip its display and its place. -->
{#snippet chip(extra: string, content: Snippet)}
	<div
		data-cover-chip
		class="rounded-pill bg-surface text-text {photo
			? 'shadow-chip'
			: 'shadow-card ring-1 ring-border'} {extra}"
	>
		{@render content()}
	</div>
{/snippet}

<!--
	The tasty mark, mirroring the star. A phone shows it only once somebody
	finds the recipe tasty, read-only and transparent to a tap, which opens
	the recipe: the mark is a verdict given on the recipe page after cooking.
	From md up it is the button, shown at 0 too so a member can set it,
	unless the recipe is the viewer's own: then it is the count alone, from 1.
-->
{#snippet tastyCount()}
	<span
		title={tastyLabel}
		class="inline-flex h-6 items-center gap-1 pr-2 pl-1.5 text-micro font-semibold whitespace-nowrap md:hidden desk:h-7.5 desk:pr-2.5 desk:text-caption roomy:h-9 roomy:gap-1.5 roomy:pr-3 roomy:pl-2 roomy:text-body-sm"
	>
		<Heart
			class="size-3.5 fill-primary text-primary desk:size-4.5 roomy:size-5"
			aria-hidden="true"
		/>
		<span aria-hidden="true">{recipe.tastyCount}</span>
		<span class="sr-only">{tastyLabel}</span>
	</span>
	<span class="hidden md:flex">
		<TastyButton id={recipe.id} active={recipe.tasty} count={recipe.tastyCount} readonly={own} />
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
     the tasty mark. Beside the stamp a phone's card has no room for the
     mark, so there it shows from md up only. Before the link in the
     document, so Tab reaches it first as the eye does; `z-10` lifts it over
     the link's `::after`, which comes later; a phone's read-only mark lets
     a tap through to it. -->
{#snippet corner()}
	<div
		class="absolute top-3 left-3 z-10 flex gap-1.5 max-md:pointer-events-none desk:top-3.75 desk:left-3.75 roomy:top-4 roomy:left-4"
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
		{#if !own || recipe.tastyCount > 0}
			{@render chip(
				`${recipe.tastyCount > 0 && !recipe.pantry ? 'flex' : 'hidden md:flex'} ${own ? 'pointer-events-none' : ''}`,
				tastyCount
			)}
		{/if}
	</div>
{/snippet}

<!-- On a search's results: where each word the title does not show was
     found. Below the scrim on a photo card, on the surface. -->
{#snippet findsBlock(onSurface: boolean)}
	{#if recipe.pantry}
		<PantryFinds
			used={recipe.pantry.used}
			{missing}
			finds={recipe.match?.finds}
			photo={onSurface}
			{highlightKey}
		/>
	{/if}
	{#if finds.length > 0}
		<SearchFinds {finds} photo={onSurface} pantry={recipe.pantry !== undefined} />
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
		style:padding-bottom={bare && !summary && marksFit ? `${marksShift}px` : undefined}
	>
		<h3
			id={titleId}
			{@attach watchCut(
				() => recipe.title,
				(text) => (cut = text),
				() => titlePad ?? '0px'
			)}
			{@attach (title) => (bare && !summary ? fitLastLine(title) : undefined)}
			class="clamp-descenders {titleType} {cut === null ? ink : 'text-transparent'}"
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
				? 'text-transparent'
				: `${ink} text-wrap!`}"
		>
			<span class="squiggle">{@render broken(cut ?? recipe.title)}</span>
		</p>
		{#if bare && !summary}
			{@render lastLineMarks()}
		{/if}
	</div>
	<!-- A text card's subtitle, like a menu's line under the dish: the
	     recipe's summary in the display face's italic, two lines at most. A
	     photo card leaves it out, so the scrim does not grow over the dish,
	     and so does a search's result, which shows its finds instead. A cut
	     subtitle is drawn like a cut title (see `watchCut`). -->
	{#if summary}
		<div
			class="mt-1.5 grid grid-cols-1 desk:mt-2"
			style:padding-bottom={bare && marksFit ? `${marksShift}px` : undefined}
		>
			<p
				{@attach watchCut(
					() => summary,
					(text) => (summaryCut = text),
					() => summaryPad ?? '0px'
				)}
				{@attach (text) => (bare ? fitLastLine(text) : undefined)}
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
			{#if bare}
				{@render lastLineMarks()}
			{/if}
		</div>
	{/if}
	{#if !photo && hasFinds}
		{@render findsBlock(false)}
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
				? 'gap-2 text-lightbox-foreground'
				: 'gap-1 text-accent-foreground'}"
		>
			<p data-time class="flex shrink-0 items-center gap-1 font-semibold whitespace-nowrap">
				<Clock class="size-3.5 shrink-0" aria-hidden="true" />{time}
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
	for the click target. Everything else - the star, the tasty button, the
	author initials, the pantry stamp - is then a sibling of the link rather
	than content inside it, which is what lets them be buttons at all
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
	card while still answering to the link alone: pointing at the star or
	the initials leaves the card at rest. Hovered, the card is picked up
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
	data-card={recipe.id}
	aria-labelledby={titleId}
	class="group @container relative isolate origin-bottom overflow-hidden rounded-3xl shadow-card transition-[translate,rotate,box-shadow] duration-160 ease-out has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-primary {focused
		? 'outline-2 outline-offset-2 outline-primary'
		: ''} motion-reduce:transition-none card-hover:shadow-lift card-hover:delay-90 card-hover:duration-420 card-hover:ease-spring motion-safe:card-hover:-translate-y-1 motion-safe:card-hover:-rotate-[1.2deg] desk:rounded-4xl roomy:rounded-5xl {rise ===
	null
		? ''
		: '[animation-delay:calc(var(--rise)*50ms)] motion-safe:animate-rise'} {photo
		? `bg-(--scrim-base,var(--color-lightbox)) ${photoColor ? 'tinted' : ''}`
		: tintFor(recipe.id)}"
	style:--rise={rise === null ? undefined : Math.min(rise, 8)}
	style:--photo-color={photoColor ?? undefined}
>
	{@render corner()}
	{#if photo}
		<!-- Two rows: the photo's open part and the text. The photo spans
		     both; the scrim takes the text's row and reaches `--fade` up into
		     the photo, where its mask fades it in. A tall title grows the tile
		     past its ratio rather than clipping. -->
		<div
			class="grid aspect-(--tile) grid-cols-1 grid-rows-[minmax(4.5rem,1fr)_auto] bg-skeleton"
			style:--tile={tileRatio}
		>
			<img
				src={imageUrl(recipe.id, recipe.coverImageId!, 'thumb')}
				alt=""
				data-cover={recipe.slug}
				loading="lazy"
				decoding="async"
				{@attach seeLoaded}
				{@attach objectFocus(() => ({
					focus: recipe.coverFocus,
					width: recipe.coverWidth,
					height: recipe.coverHeight
				}))}
				onload={(event) => seeLoaded(event.currentTarget as HTMLImageElement)}
				onerror={() => (failed = recipe.coverImageId)}
				class="col-start-1 row-span-2 row-start-1 size-full object-cover transition-[opacity,scale] duration-500 ease-out motion-reduce:transition-none motion-safe:card-hover:scale-[1.04] {loaded ===
				recipe.coverImageId
					? ''
					: 'opacity-0'}"
			/>
			<!-- The scrim and the text in one box, which a page change slides
			     in over the landing photo (`data-cover-over`, page-transition.ts).
			     The text takes `z-1`: the scrim's mask makes it a stacking
			     context, which paints over plain content after it. -->
			<div
				data-cover-over
				class="z-1 col-start-1 row-start-2 -mt-(--fade) grid grid-cols-1 [--fade:2rem] desk:[--fade:3.5rem]"
			>
				<div aria-hidden="true" class="scrim [grid-area:1/1]"></div>
				<div
					class="z-1 px-3 pt-(--fade) pb-3 [grid-area:1/1] desk:px-4 desk:pb-3.75 roomy:pb-4 narrow-card:px-2.5"
				>
					{@render body()}
				</div>
			</div>
		</div>
		{#if hasFinds}
			<div class="on-photo px-3 pt-1 pb-3 desk:px-4 desk:pb-4">
				{@render findsBlock(true)}
			</div>
		{/if}
	{:else}
		<!-- The cover, one cloth from top to bottom: strong under the drawing,
		     soft under the title, the drawing's band scalloped like a paper
		     doily. The drawing is centered on the card, its band starting low
		     enough on a phone to clear the star (measured; see the memory's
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
	<!-- The star mirrors the tasty mark in the opposite corner (see `chip`):
	     a button on every width, since saving a recipe while scrolling is
	     what the list is for. -->
	{@render chip(
		'absolute top-3 right-3 z-10 flex desk:top-3.75 desk:right-3.75 roomy:top-4 roomy:right-4',
		star
	)}
</article>

<style>
	/* The scrim: a fade into the lightbox's near-black - the same in both themes -
	   that holds at 70% or more from the title's top edge down, so the light
	   type keeps 4.5:1 on the brightest photo: 7.3:1 plain, 5.5:1 with the
	   strongest tint (`.tinted`, dark theme). Its fade above the title eases
	   in and out (a smoothstep in stops): a linear ramp that stopped dead at
	   the title read as a gray band across bright photos. */
	.scrim {
		background: linear-gradient(
			to bottom,
			transparent,
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 2%, transparent)
				calc(var(--fade) * 0.1),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 7%, transparent)
				calc(var(--fade) * 0.2),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 15%, transparent)
				calc(var(--fade) * 0.3),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 25%, transparent)
				calc(var(--fade) * 0.4),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 35%, transparent)
				calc(var(--fade) * 0.5),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 45%, transparent)
				calc(var(--fade) * 0.6),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 55%, transparent)
				calc(var(--fade) * 0.7),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 63%, transparent)
				calc(var(--fade) * 0.8),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 68%, transparent)
				calc(var(--fade) * 0.9),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 70%, transparent) var(--fade),
			color-mix(in srgb, var(--scrim-base, var(--color-lightbox)) 82%, transparent)
		);
	}

	/* The drawing's band: a row of half discs hanging from its lower edge. */
	.scallop {
		mask:
			linear-gradient(var(--color-lightbox) 0 0) top / 100% calc(100% - 5px) no-repeat,
			radial-gradient(5px at 50% 0, var(--color-lightbox) 96%, transparent) bottom / 10px 5px
				repeat-x;
	}

	/* The finds under a photo card's scrim sit on its near-black, which is
	   the same in both themes, but they are set in the theme's tones (their
	   components serve the text cards too). The dark theme's tones fit that
	   ground; in light the theme's tones are remapped here to the lightbox
	   ones the title uses, so the finds read as they do in dark. Twice, like
	   the theme blocks in app.css: an explicit light choice, and "system" on
	   a light system. */
	:global(:root[data-theme='light']) .on-photo {
		--color-text: var(--color-lightbox-foreground);
		--color-text-muted: color-mix(in srgb, var(--color-lightbox-foreground) 65%, transparent);
		--color-primary: var(--color-lightbox-primary);
		--color-accent-foreground: color-mix(
			in oklab,
			var(--color-lightbox-primary) 45%,
			var(--color-lightbox-foreground)
		);
		--color-success-foreground: color-mix(
			in oklab,
			var(--color-success) 70%,
			var(--color-lightbox-foreground)
		);
		--color-handle: color-mix(in srgb, var(--color-lightbox-foreground) 25%, transparent);
	}
	@media not (prefers-color-scheme: dark) {
		:global(:root:not([data-theme='dark'])) .on-photo {
			--color-text: var(--color-lightbox-foreground);
			--color-text-muted: color-mix(in srgb, var(--color-lightbox-foreground) 65%, transparent);
			--color-primary: var(--color-lightbox-primary);
			--color-accent-foreground: color-mix(
				in oklab,
				var(--color-lightbox-primary) 45%,
				var(--color-lightbox-foreground)
			);
			--color-success-foreground: color-mix(
				in oklab,
				var(--color-success) 70%,
				var(--color-lightbox-foreground)
			);
			--color-handle: color-mix(in srgb, var(--color-lightbox-foreground) 25%, transparent);
		}
	}
</style>
