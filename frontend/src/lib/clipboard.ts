import { toast } from 'svelte-sonner';
import { m } from '#lib/paraglide/messages.js';

/**
 * Copies through a selected, hidden field - the one way left where the
 * clipboard API is missing: plain http on a home network is not a secure
 * context, and browsers leave `navigator.clipboard` out there. The field
 * goes into an open dialog when there is one, whose focus trap would
 * otherwise pull the selection away.
 */
function copyThroughField(text: string): boolean {
	const field = document.createElement('textarea');
	field.value = text;
	field.readOnly = true;
	field.style.position = 'fixed';
	field.style.opacity = '0';
	(document.activeElement?.closest('[role="dialog"]') ?? document.body).append(field);
	field.focus();
	field.setSelectionRange(0, text.length);
	try {
		return document.execCommand('copy');
	} catch {
		return false;
	} finally {
		field.remove();
	}
}

/**
 * Puts `text` on the clipboard and confirms it with a toast of `message`
 * (none without one, for a caller that confirms inline). Where no way
 * of copying works, the toast shows the text itself, so it can still be
 * selected by hand rather than lost without a word. Resolves to whether the
 * text landed on the clipboard.
 */
export async function copyText(text: string, message?: string): Promise<boolean> {
	try {
		if (navigator.clipboard) {
			await navigator.clipboard.writeText(text);
			if (message) toast.success(message);
			return true;
		}
	} catch {
		// Refused (permission, unfocused page): try the field below.
	}
	if (copyThroughField(text)) {
		if (message) toast.success(message);
		return true;
	}
	toast(m.copy_unavailable(), { description: text });
	return false;
}
