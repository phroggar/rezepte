import type { AiHint } from '#lib/api/refine.js';
import { m } from '#lib/paraglide/messages.js';

/** A hint in the member's words: checkable, never a score. */
export function hintText(hint: AiHint): string {
	return hint === 'unreadable' ? m.ai_hint_unreadable() : m.ai_hint_estimated();
}
