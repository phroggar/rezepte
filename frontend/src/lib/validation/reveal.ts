/** Room kept between what is revealed and the edges that cover the page. */
const BREATH = 8;

/**
 * The nearest ancestor that scrolls, or null for the window. A field in a
 * dialog or sheet (`position: fixed`) never scrolls the page under it: the
 * fixed box stands in when nothing inside it scrolls, and scrolling a box
 * that does not overflow moves nothing.
 */
function scrollerOf(el: HTMLElement): HTMLElement | null {
	for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
		const style = getComputedStyle(at);
		const overflow = style.overflowY;
		if (
			((overflow === 'auto' || overflow === 'scroll') && at.scrollHeight > at.clientHeight) ||
			style.position === 'fixed'
		) {
			return at;
		}
	}
	return null;
}

/**
 * The part of the scroller nothing covers: under a sticky top bar (the
 * `scroll-padding-top` it sets) and above a jump bar riding its bottom
 * (`[data-problem-bar]`), taken where it rests stuck, not where it is now:
 * it may still be sliding in or sitting under the form's last card.
 */
function visibleBand(scroller: HTMLElement | null): { top: number; bottom: number } {
	const root = scroller ?? document.documentElement;
	const frame = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
	const top = frame.top + (parseFloat(getComputedStyle(root).scrollPaddingTop) || 0);
	// The window's band ends where the visual viewport does: an on-screen
	// keyboard shrinks that, not `innerHeight`.
	const view = window.visualViewport;
	let bottom = scroller ? frame.bottom : view ? view.offsetTop + view.height : frame.bottom;
	const bar = root.querySelector('[data-problem-bar]')?.parentElement;
	if (bar && getComputedStyle(bar).position === 'sticky') {
		bottom -= (parseFloat(getComputedStyle(bar).bottom) || 0) + bar.offsetHeight;
	}
	return { top: top + BREATH, bottom: bottom - BREATH };
}

/** The field's box with what hangs under it: its count and what describes it (its bubble). */
function extent(field: HTMLElement): { top: number; bottom: number } {
	const box = field.closest<HTMLElement>('[data-limit-box]') ?? field;
	const parts = [box, box.querySelector('[data-limit-pill]')];
	for (const id of field.getAttribute('aria-describedby')?.split(' ') ?? []) {
		parts.push(document.getElementById(id));
	}
	let top = Infinity;
	let bottom = -Infinity;
	for (const part of parts) {
		const r = part?.getBoundingClientRect();
		// An `sr-only` status line is 1px and placed anywhere.
		if (!r || r.width <= 1 || r.height <= 1) continue;
		top = Math.min(top, r.top);
		bottom = Math.max(bottom, r.bottom);
	}
	return { top, bottom };
}

/** How far to scroll so the field and its bubble stand in the visible band. */
function offset(field: HTMLElement, scroller: HTMLElement | null): number {
	const band = visibleBand(scroller);
	const it = extent(field);
	const by =
		it.bottom - it.top <= band.bottom - band.top
			? (it.top + it.bottom) / 2 - (band.top + band.bottom) / 2
			: // Taller than the band: its end, where the count and bubble are.
				it.bottom - band.bottom;
	// Only as far as the scroller goes: what is out of reach is nothing to correct.
	const el = scroller ?? document.documentElement;
	return Math.max(-el.scrollTop, Math.min(by, el.scrollHeight - el.clientHeight - el.scrollTop));
}

/**
 * Scrolls `field` into view together with its count and its bubble, and
 * focuses it: centered in the part of the page no bar covers when they fit,
 * otherwise with their bottom just above the jump bar, so the count and the
 * bubble show.
 *
 * While it moves the field carries `data-revealing`, which a step's editor
 * reads to leave its caret where it is: ProseMirror scrolls its selection
 * into view on focus, and that instant scroll cut the smooth one short,
 * stopping the page wherever the caret had just come in - on a long step
 * with the bubble below the window, or the step under the top bar. Once the
 * scroll has rested the place is measured again and corrected once, for
 * anything else that moves the page meanwhile (a note folding above);
 * `onsettle` runs just before that correction (the editor steers its nav
 * again, so the jump does not hand the highlight to another section). A
 * press, a key or a wheel on the way cancels it - the reader has taken over.
 */
export function reveal(field: HTMLElement, onsettle?: () => void): void {
	const scroller = scrollerOf(field);
	const target: HTMLElement | Window = scroller ?? window;
	const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	field.dataset.revealing = '';
	// Quiet: a field with suggestions keeps them shut (`UnitInput`).
	field.dataset.quiet = '';
	field.focus({ preventScroll: true });
	delete field.dataset.quiet;
	const distance = offset(field, scroller);

	const done = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	done.signal.addEventListener('abort', () => {
		clearTimeout(timer);
		delete field.dataset.revealing;
	});
	const settle = () => {
		done.abort();
		const left = offset(field, scroller);
		if (Math.abs(left) <= 2) return;
		onsettle?.();
		target.scrollBy({ top: left, behavior: 'auto' });
	};
	if (Math.abs(distance) <= 2) {
		settle();
		return;
	}
	// Rested: `scrollend`, or where a browser does not send it (Safari) no
	// scroll event for a moment. The timer also covers a scroll that never
	// starts, so a slow start does not settle before it.
	const rest = 'onscrollend' in window ? 'scrollend' : 'scroll';
	const wait = (ms: number) => {
		clearTimeout(timer);
		timer = setTimeout(settle, ms);
	};
	// A `scrollend` still on its way from an earlier scroll is not this one's rest.
	let moved = false;
	target.addEventListener('scroll', () => (moved = true), { passive: true, signal: done.signal });
	target.addEventListener(rest, () => (rest === 'scrollend' ? moved && settle() : wait(120)), {
		passive: true,
		signal: done.signal
	});
	wait(rest === 'scrollend' ? 1500 : 400);
	for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
		window.addEventListener(type, () => done.abort(), { passive: true, signal: done.signal });
	}
	target.scrollBy({ top: distance, behavior: smooth ? 'smooth' : 'auto' });
}
