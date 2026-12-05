import { toast } from 'svelte-sonner';
import { goto } from '$app/navigation';
import { session } from '#lib/auth.svelte.js';
import { parseToastMessage } from '#lib/push-worker.js';
import { m } from '#lib/paraglide/messages.js';

// Longer than the default, so there is time to reach the button.
const duration = 8000;

/**
 * A notification push that arrives while this window is visible also shows
 * here as a toast; "Open" goes to its page and closes the notification, so it
 * does not wait in the notification center for what was just read. Returns the
 * listener's removal.
 */
export function listenForPushToasts(): () => void {
	if (!('serviceWorker' in navigator)) {
		return () => {};
	}
	const onMessage = (event: MessageEvent) => {
		const msg = parseToastMessage(location.origin, event.data);
		// Signed out (a 401 on another tab, say) the device may still get
		// pushes; its page would only bounce back to the login.
		if (!msg || !session.user) {
			return;
		}
		toast(msg.title, {
			// One per tag, as the notification it stands beside: a later push
			// replaces the toast rather than piling up under it.
			id: msg.tag,
			description: msg.body,
			duration,
			action: {
				label: m.push_toast_open(),
				onClick: () => {
					// A path inside the app, checked by parseToastMessage. The recipe
					// already open loads again, or its new comment would not show.
					void goto(msg.url, { refreshAll: true });
					void closeNotification(msg.tag);
				}
			}
		});
	};
	navigator.serviceWorker.addEventListener('message', onMessage);
	return () => navigator.serviceWorker.removeEventListener('message', onMessage);
}

async function closeNotification(tag: string): Promise<void> {
	try {
		const reg = await navigator.serviceWorker.getRegistration();
		for (const n of (await reg?.getNotifications({ tag })) ?? []) {
			n.close();
		}
	} catch {
		// the notification stays; nothing else depends on it
	}
}
