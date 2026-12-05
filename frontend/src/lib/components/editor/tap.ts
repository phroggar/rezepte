/** How far a finger may move and still tap rather than scroll, in px. */
const TAP_SLOP = 10;
/** How long a touch may last and still be a tap rather than a press-and-hold, in ms. */
const TAP_TIME = 500;

/** What a tap reads of a touch event, so the tests need no DOM. */
type Touches = {
	touches: ArrayLike<{ clientX: number; clientY: number }>;
	timeStamp: number;
	cancelable: boolean;
};

/**
 * Tells a tap from the other touches that start on a step: one finger that
 * neither moved nor lasted, lifted while the browser still lets the lift be
 * prevented - once it has scrolled, it no longer does. A second finger or a
 * canceled touch is no tap either.
 */
export class Tap {
	/** The touch in progress: where and when it began, and whether it has moved too far. */
	#touch: { x: number; y: number; at: number; moved: boolean } | null = null;

	start(event: Touches) {
		const first = event.touches[0];
		this.#touch =
			event.touches.length === 1 && first
				? { x: first.clientX, y: first.clientY, at: event.timeStamp, moved: false }
				: null;
	}

	move(event: Touches) {
		const now = event.touches[0];
		const touch = this.#touch;
		if (touch && now && Math.hypot(now.clientX - touch.x, now.clientY - touch.y) > TAP_SLOP) {
			touch.moved = true;
		}
	}

	cancel() {
		this.#touch = null;
	}

	/** Whether the touch that ends with `event` was a tap; either way it is over. */
	end(event: Touches): boolean {
		const start = this.#touch;
		this.#touch = null;
		if (!start || start.moved || event.touches.length > 0) return false;
		return event.cancelable && event.timeStamp - start.at <= TAP_TIME;
	}
}
