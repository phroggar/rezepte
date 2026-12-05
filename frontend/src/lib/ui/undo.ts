import { onDestroy } from 'svelte';
import { toast } from 'svelte-sonner';
import { beforeNavigate } from '$app/navigation';
import { m } from '#lib/paraglide/messages.js';

type Held<T> = { commit: (unloading: boolean) => T; toastId: string | number };

/**
 * Deletes held back behind an undo toast (the memory's design-save-cancel-delete page, "Deleting").
 * The caller takes the thing off the screen at once and calls `hold`: the
 * toast says `message` and offers Undo, which runs `undo` and sends nothing;
 * once the toast closes, by its timer or a swipe, `commit` sends the delete.
 * Leaving the component commits what is still held; a page unload commits at
 * once with `unloading` true, for a `keepalive` request that outlives the page.
 * Call it while the component sets up.
 */
export function heldDeletes<T = void>() {
	const held = new Map<string, Held<T>>();

	/** Commits `key` now, closing its toast; undefined when nothing is held under it. */
	function flush(key: string, unloading = false): T | undefined {
		const entry = held.get(key);
		if (!entry) return undefined;
		held.delete(key);
		toast.dismiss(entry.toastId);
		return entry.commit(unloading);
	}

	function flushAll(unloading = false) {
		for (const key of [...held.keys()]) flush(key, unloading);
	}

	beforeNavigate(({ willUnload }) => {
		if (willUnload) flushAll(true);
	});
	onDestroy(() => flushAll());

	function hold(
		key: string,
		message: string,
		{ commit, undo }: { commit: (unloading: boolean) => T; undo: () => void }
	) {
		flush(key);
		const toastId = toast(message, {
			duration: 7000,
			action: {
				label: m.common_undo(),
				onClick: () => {
					if (held.delete(key)) undo();
				}
			},
			onAutoClose: () => flush(key),
			onDismiss: () => flush(key)
		});
		held.set(key, { commit, toastId });
	}

	return { hold, flush };
}
