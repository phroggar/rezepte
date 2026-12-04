import { isSignedOut } from '#lib/api/client.js';
import { getSettings, type Settings } from '#lib/api/settings.js';

/**
 * The instance's AI models as a dialog reads them when it opens: the recipe
 * import and the list import offer their AI by them. `ai` is null until
 * they are known; a failed read says so (`failed`), so a dialog can tell it
 * from an instance without AI and offer another try.
 */
export class AiModels {
	state = $state<'idle' | 'loading' | 'failed' | 'ready'>('idle');
	ai = $state.raw<Settings['ai'] | null>(null);
	readonly #onready?: (ai: Settings['ai']) => void;

	constructor(onready?: (ai: Settings['ai']) => void) {
		this.#onready = onready;
	}

	/** Reads them unless they are known or on their way; after a failed read only with `again`. */
	want(again = false): void {
		if (this.state === 'idle' || (again && this.state === 'failed')) this.load();
	}

	load(): void {
		this.state = 'loading';
		getSettings().then(
			(settings) => {
				this.ai = settings.ai;
				this.state = 'ready';
				this.#onready?.(settings.ai);
			},
			(error) => {
				// 401 already redirects to the login page (see #lib/api/client).
				if (!isSignedOut(error)) this.state = 'failed';
			}
		);
	}
}
