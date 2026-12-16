/**
 * An attachment for a control pressed while a field keeps typing: a
 * combobox's listbox, or a button beside the field. It cancels the press,
 * so the field keeps its focus and its `blur` does not close the list
 * before the option's or the button's click lands.
 *
 * Both presses are canceled. Canceling `pointerdown` covers a desktop
 * and Android, but iOS Safari moves the focus on the `mousedown` it fires
 * after a tap, whatever `pointerdown` said. On a touch screen that
 * `mousedown` comes only once the finger has let go without moving, so a
 * swipe through the list still scrolls and never picks. The keys stay with
 * the field, which drives the options through `aria-activedescendant`.
 *
 * `when` decides per press; without it every press keeps the focus.
 */
export const keepFocus =
	(when: () => boolean = () => true) =>
	(node: HTMLElement) => {
		const keep = (event: Event) => {
			if (when()) event.preventDefault();
		};
		node.addEventListener('pointerdown', keep);
		node.addEventListener('mousedown', keep);
		return () => {
			node.removeEventListener('pointerdown', keep);
			node.removeEventListener('mousedown', keep);
		};
	};
