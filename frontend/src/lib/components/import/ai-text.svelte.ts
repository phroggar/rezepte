import type { AiModelName } from '#lib/api/settings.js';

/**
 * Whether a text import sends the field's text to the AI, for `PasteForm`'s
 * `ai`: the switch in the field's foot, the one submit and the tip. The
 * owner of the form makes it, so the choice outlasts the form (a scan
 * screen in between) and the owner can turn it off.
 *
 * The service reads the text's shape as its import does (`check`): text
 * laid out already imports, any other goes to the AI. An empty field
 * imports, as its example shows. A paste or dictation is judged at once,
 * typing after a pause, and a flip by hand (`hand`) holds until the field
 * is emptied. Created during a component's init: it starts an effect.
 */
export class AiText {
	/** The service's verdict on the text: laid out already; null until judged. */
	#structured = $state<boolean | null>(null);
	/** The member's own flip, or the owner's; null follows the verdict. */
	hand = $state<boolean | null>(null);
	readonly #o: AiTextOptions;

	constructor(o: AiTextOptions) {
		this.#o = o;
		let judgedLength = 0;
		$effect(() => {
			const text = o.text();
			if (!o.model() || !text?.trim() || !o.judge()) {
				if (text !== null && !text.trim()) this.#structured = this.hand = null;
				judgedLength = 0;
				return;
			}
			// More than a keystroke at once is a paste or dictation.
			const pasted = Math.abs(text.length - judgedLength) > 1;
			judgedLength = text.length;
			const abort = new AbortController();
			const wait = setTimeout(
				() => {
					o.check(text, abort.signal).then(
						(r) => (this.#structured = r),
						() => {}
					);
				},
				pasted ? 0 : 1000
			);
			return () => {
				clearTimeout(wait);
				abort.abort();
			};
		});
	}

	/** The model the text goes to; null without one, and then no AI shows. */
	get model(): AiModelName | null {
		return this.#o.model();
	}

	/** The field holds what the AI could take (not a link). */
	get offered(): boolean {
		return this.#o.text() !== null;
	}

	/** The submit sends the text to the AI. */
	get on(): boolean {
		return !!this.model && this.offered && (this.hand ?? this.#structured === false);
	}
}

type AiTextOptions = {
	/** The text model, else the image model (`modelFor(ai, 'text')`). */
	model: () => AiModelName | null;
	/** The field's text; null for input the AI never takes (a link). */
	text: () => string | null;
	/** Whether the text may be judged now (not over the field's limit). */
	judge: () => boolean;
	/** The service's answer to "is this laid out already?". */
	check: (text: string, signal: AbortSignal) => Promise<boolean>;
};
