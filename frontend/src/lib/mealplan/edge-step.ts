/**
 * When a dragged card held near the strip's edge steps the strip (`DayStrip`):
 * a third of a second in the edge first, so passing it does not scroll;
 * then a day every 700ms; after three days a day every 350ms, for a card
 * going weeks away. Fed once a frame with the edge the pointer is at (0:
 * none) and the frame's time; gives the days to step now.
 */
export function edgeStepper() {
	let since = 0;
	let stepped = 0;
	let steps = 0;
	return (side: -1 | 0 | 1, now: number): -1 | 0 | 1 => {
		if (!side) {
			since = steps = 0;
			return 0;
		}
		since ||= now;
		if (now - since < 350 || now - stepped < (steps < 3 ? 700 : 350)) return 0;
		stepped = now;
		steps++;
		return side;
	};
}
