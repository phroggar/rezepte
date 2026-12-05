import type { UserColor } from '#lib/user/color.js';
import type { Locale, User } from './auth';
import { avatarBody, cropQuery } from '#lib/user/avatar.js';
import type { Crop } from '#lib/user/crop.js';
import type { ImageFocus } from '#lib/images/focus.js';
import { api } from './client';

/** The own-account fields (`showPlanDates`, the confirmation state) are not part of it. */
export type UserAccount = Omit<User, 'showPlanDates' | 'emailConfirmationPending'> & {
	createdAt: string;
	/** When the account's open setup link expires; absent when none is open. */
	setupLinkExpiresAt?: string;
	/** Whether the person connected an identity provider; true only in listUsers (other responses carry false). */
	hasIdentity: boolean;
	/** Title of the recipe the person created that changed most recently; null when none. */
	lastRecipeTitle: string | null;
	/** When the person last signed in, used a session or an API token (RFC 3339, up to an hour late); null when never; set only by listUsers. */
	lastActiveAt: string | null;
};

export type UserRole = User['role'];

/** The roles an admin can give; the instance owner is set up, never assigned. */
export type AssignableRole = Exclude<UserRole, 'superadmin'>;

/**
 * A freshly issued setup link, shown once. `mailedTo` names the address a
 * mail was tried for; `mailError` says that send failed - the link is valid
 * either way.
 */
export type SetupLinkInfo = {
	path: string;
	expiresAt: string;
	mailedTo?: string;
	mailError?: 'send_failed';
};

/** The full URL a setup link's `path` resolves to, on this instance. */
export function setupLinkUrl(info: SetupLinkInfo): string {
	return window.location.origin + info.path;
}

/**
 * An account as every signed-in account sees it: who takes part and in which
 * role - the `Person` a recipe names, plus the role. The people list shows
 * nothing else, so the admin's view of it is built from this too;
 * `UserAccount` is what the admin-only operations return. Named after the
 * service's `PersonEntry` so it cannot be mistaken for that roleless `Person`.
 */
export type PersonEntry = Pick<
	User,
	'id' | 'username' | 'displayName' | 'color' | 'role' | 'avatarId'
> & {
	/** Set by list-people only; absent on the admin operations' UserAccount. */
	recipeCount?: number;
	listCount?: number;
	/** Meal plans the person made, not counting their personal plan. */
	planCount?: number;
	/** Up to four recipes the person created, newest created first. */
	latestRecipes?: LatestRecipe[];
};

/** One of a person's newest recipes: enough for its thumbnail and title. */
export type LatestRecipe = {
	id: string;
	slug: string;
	title: string;
	coverImageId: string | null;
	/** The cover's pixel size and focus point, null with the cover. */
	coverWidth: number | null;
	coverHeight: number | null;
	coverFocus: ImageFocus | null;
};

/** Every account, ordered by username; readable by any signed-in account. */
export async function listPeople(): Promise<PersonEntry[]> {
	const list = await api<{ items: PersonEntry[] }>('/people');
	return list.items;
}

export async function listUsers(): Promise<UserAccount[]> {
	const list = await api<{ items: UserAccount[] }>('/users');
	return list.items;
}

/**
 * Creates an account. Omitting `password` creates it without one: the
 * response then carries `setupLink`, the one-time link the person uses to
 * set their own.
 */
export function createUser(input: {
	username: string;
	password?: string;
	role: AssignableRole;
	displayName?: string;
	color?: UserColor;
	/** Omitted means the instance default (`REZEPTE_LOCALE`). */
	locale?: Locale;
	/** Where the setup link is mailed when mail is on; stored on the account either way. */
	email?: string;
}): Promise<UserAccount & { setupLink?: SetupLinkInfo }> {
	return api('/users', { method: 'POST', body: JSON.stringify(input) });
}

/**
 * Issues a one-time setup link for id, replacing any open one, and mails it when mail is on and id has an address, unless `mail` is false. Session-only, like a password reset.
 * `email` sets the address first (same rank rule) and the link goes there; it sends no confirmation mail, redeeming the link confirms it.
 */
export function issueSetupLink(
	id: string,
	opts: { mail?: boolean; email?: string } = {}
): Promise<SetupLinkInfo> {
	return api<SetupLinkInfo>(`/users/${encodeURIComponent(id)}/setup-link`, {
		method: 'POST',
		body: JSON.stringify(opts)
	});
}

/** Revokes id's open setup link, if there is one. Not an error when none is open. */
export function revokeSetupLink(id: string): Promise<void> {
	return api<void>(`/users/${encodeURIComponent(id)}/setup-link`, { method: 'DELETE' });
}

/**
 * Disconnects id's identity-provider account and ends every session of id.
 * Allowed without a password; issue a setup link afterwards so they get back in.
 */
export function unlinkUserIdentity(id: string): Promise<void> {
	return api<void>(`/users/${encodeURIComponent(id)}/identity`, { method: 'DELETE' });
}

/**
 * Changes role, profile, public sharing and/or resets the password; a reset
 * ends all of that user's sessions. Display name and color are the owner's
 * alone; `canSharePublicly` follows the same rank rule as a reset (only the
 * owner reaches an admin) and is refused (409) for the owner's own row.
 */
export function updateUser(
	id: string,
	patch: {
		password?: string;
		role?: AssignableRole;
		displayName?: string;
		color?: UserColor;
		canSharePublicly?: boolean;
		/** Same rank rule as a reset; session only. */
		email?: string;
	}
): Promise<UserAccount> {
	return api<UserAccount>(`/users/${encodeURIComponent(id)}`, {
		method: 'PATCH',
		body: JSON.stringify(patch)
	});
}

export function deleteUser(id: string): Promise<void> {
	return api<void>(`/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Sets another account's picture; the owner alone may. */
export function setUserAvatar(id: string, file: File, crop: Crop): Promise<{ avatarId: string }> {
	return api<{ avatarId: string }>(`/users/${encodeURIComponent(id)}/avatar${cropQuery(crop)}`, {
		method: 'PUT',
		body: avatarBody(file)
	});
}

/** Removes another account's picture; the owner alone may. */
export function removeUserAvatar(id: string, { keepalive = false } = {}): Promise<void> {
	return api<void>(`/users/${encodeURIComponent(id)}/avatar`, { method: 'DELETE', keepalive });
}

/**
 * Mails another account's address a new confirmation link that names the
 * caller; the own address goes through `resendConfirmation`. 429 within the
 * account's minute, 409 when there is nothing to confirm or mail is off.
 */
export function resendUserEmailConfirmation(id: string): Promise<void> {
	return api<void>(`/users/${encodeURIComponent(id)}/email/confirmation`, { method: 'POST' });
}
