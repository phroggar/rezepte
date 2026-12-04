/**
 * The keys of a hand-made radio group with a roving tabindex (WAI-ARIA radio
 * group): Right and Down step to the next option, Left and Up to the one
 * before, both wrapping round; Home and End jump to the first and the last.
 * The caller checks and focuses the option `pick` names. Other keys pass.
 */
export function rovingRadio(
	event: KeyboardEvent,
	index: number,
	count: number,
	pick: (next: number) => void
): void {
	const next =
		event.key === 'ArrowRight' || event.key === 'ArrowDown'
			? (index + 1) % count
			: event.key === 'ArrowLeft' || event.key === 'ArrowUp'
				? (index - 1 + count) % count
				: event.key === 'Home'
					? 0
					: event.key === 'End'
						? count - 1
						: null;
	if (next === null) return;
	event.preventDefault();
	pick(next);
}
