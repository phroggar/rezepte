import { prefersReducedMotion } from 'svelte/motion';

/** Where a Save button stands: at rest, waiting for the server, or done. */
export type SaveState = 'idle' | 'saving' | 'saved';

/**
 * How long a Save button stays green before its dialog closes or its page
 * moves on: the ring's 420ms (`--animate-saved-ring`), or under reduced
 * motion, which shows the color with neither ring nor drawing, just long
 * enough to see.
 */
const savedPause = () => (prefersReducedMotion.current ? 250 : 420);

/**
 * One Save button's state, for `SaveButton` (`status={save.status}`). `run`
 * sends the save; the caller keeps its own `catch`, which says what went
 * wrong where it always did (on the field, or a toast with the reason),
 * and the button simply returns to rest: a failure never turns it red.
 */
export class Save {
	status = $state<SaveState>('idle');
	// Bumped by `reset`: a run started before it is superseded and stays out of `status`.
	#generation = 0;

	/** Whether a press may start a save: not while one runs or has just landed. */
	get idle(): boolean {
		return this.status === 'idle';
	}

	/**
	 * Spins while `request` runs. When it answers anything but `false`, the
	 * button turns green with its check and this resolves `true` after the
	 * pause, for the caller to close or move on; the button stays green until
	 * `reset`, so a closing dialog never flashes back to "Save". A `false`
	 * (the caller's own "not stored", already said) resolves `false`, and a
	 * throw is rethrown, both with the button at rest again. A `reset` while
	 * the request runs supersedes it: it resolves `false` and leaves `status`
	 * to whoever reopened the dialog.
	 */
	async run(request: () => Promise<unknown>): Promise<boolean> {
		const generation = this.#generation;
		this.status = 'saving';
		let answer: unknown;
		try {
			answer = await request();
		} catch (error) {
			if (generation === this.#generation) this.status = 'idle';
			throw error;
		}
		if (generation !== this.#generation) return false;
		if (answer === false) {
			this.status = 'idle';
			return false;
		}
		this.status = 'saved';
		await new Promise((done) => setTimeout(done, savedPause()));
		return generation === this.#generation;
	}

	/** Back to rest, for the next time the dialog opens. */
	reset() {
		this.#generation++;
		this.status = 'idle';
	}
}
