/** The frame scheduler the hold runs on: the window's, or a test's. */
export type Frames = {
	request: (callback: () => void) => number;
	cancel: (handle: number) => void;
};

/** Quiet frames after which the hold stops reading the layout every frame. */
export const QUIET_FRAMES = 60;

/**
 * Keeps a focused card where it is on screen: `read` gives its place on the
 * page, and every move of it scrolls the window by as much (`scrollBy`).
 * `check` reads it once; `wake` reads it every frame until it has stood
 * still for `QUIET_FRAMES` frames, then stops, so a focus left alone costs
 * no frames. `stop` cancels a frame still asked for.
 */
export function holdPlace(
	read: () => number | null,
	scrollBy: (dy: number) => void,
	frames: Frames
) {
	let y = read();
	let frame = 0;
	let quiet = 0;
	const check = () => {
		const now = read();
		if (now !== null && y !== null && now !== y) scrollBy(now - y);
		y = now;
	};
	const loop = () => {
		const was = y;
		check();
		quiet = y === was ? quiet + 1 : 0;
		frame = quiet < QUIET_FRAMES ? frames.request(loop) : 0;
	};
	const wake = () => {
		quiet = 0;
		if (!frame) frame = frames.request(loop);
	};
	const stop = () => frames.cancel(frame);
	return { check, wake, stop };
}
