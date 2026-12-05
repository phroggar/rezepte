import type { Locale } from '#lib/paraglide/runtime.js';
import { avatarBody, cropQuery } from '#lib/user/avatar.js';
import type { Crop } from '#lib/user/crop.js';
import type { UserColor } from '#lib/user/color.js';
import { api } from './client';

/**
 * Re-exported rather than spelled out: Paraglide generates it from
 * `service/internal/i18n/locales.json`, so a language added there reaches the
 * API types without anyone editing a union. The service embeds the same file,
 * so both sides accept exactly the same set.
 */
export type { Locale };

export type User = {
	id: string;
	username: string;
	displayName: string;
	role: 'superadmin' | 'admin' | 'user';
	color: UserColor;
	locale: Locale;
	/** Whether an admin lets this person create public, no-login recipe links. */
	canSharePublicly: boolean;
	/** The current picture, null without one; see avatarUrl. */
	avatarId: string | null;
	/** The account's email address; empty when none. Never used to sign in. */
	email: string;
	/** Whether the address is confirmed, by its confirmation mail or by an identity provider. */
	emailVerified: boolean;
	/** False for an account that signs in only through a setup link or an identity provider. */
	hasPassword: boolean;
	/** Whether recipe pages show this person's plan dates. */
	showPlanDates: boolean;
	/**
	 * Whether a confirmation mail went to the current, unconfirmed address and
	 * its link is still open.
	 */
	emailConfirmationPending: boolean;
	/** The confirmation mailed to the current, unconfirmed address, open or expired; absent when none. */
	emailConfirmation?: MailWindow;
	/** The open setup link mailed to the current address, whose redeeming confirms it; absent when none. */
	emailSetupLink?: MailWindow;
};

/** When a mail that confirms an address went out and until when its link works (RFC 3339). */
export type MailWindow = { sentAt: string; expiresAt: string };

/** Sets the own picture; the server crops `crop` out of `file`. */
export function setOwnAvatar(file: File, crop: Crop): Promise<{ avatarId: string }> {
	return api<{ avatarId: string }>(`/auth/me/avatar${cropQuery(crop)}`, {
		method: 'PUT',
		body: avatarBody(file)
	});
}

/** Removes the own picture; the circle falls back to color and initial. */
export function removeOwnAvatar({ keepalive = false } = {}): Promise<void> {
	return api<void>('/auth/me/avatar', { method: 'DELETE', keepalive });
}

export function login(username: string, password: string): Promise<User> {
	return api<User>('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
}

export function logout(): Promise<void> {
	return api<void>('/auth/logout', { method: 'POST' });
}

export function me(): Promise<User> {
	return api<User>('/auth/me');
}

/**
 * Another account signed in on this device ("Wer kocht?"). The active
 * account is never in the list; `expired` marks one whose session ran out or
 * was ended, which needs its password once more.
 */
export type DeviceAccount = {
	id: string;
	username: string;
	displayName: string;
	color: UserColor;
	avatarId: string | null;
	expired: boolean;
	/** When this account was last used on this device (RFC 3339). */
	lastSeenAt: string;
};

/** The device's other accounts; works with nobody active, too. */
export function listDeviceAccounts(): Promise<DeviceAccount[]> {
	return api<DeviceAccount[]>('/auth/accounts');
}

/** Makes userId the active account. 409: its session expired; 404: not on this device. */
export function switchAccount(userId: string): Promise<User> {
	return api<User>('/auth/switch', { method: 'POST', body: JSON.stringify({ userId }) });
}

/** Removes userId from this device and ends its session there. */
export function removeDeviceAccount(userId: string): Promise<void> {
	return api<void>(`/auth/accounts/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

/** Returns a safe in-app path to continue to after login. */
export function safeNext(next: string | null): string {
	if (!next) {
		return '/';
	}
	// Resolve against a fixed, fake base so this is testable in Node and so
	// the URL parser - not string prefix checks - decides what counts as
	// "same origin". That rejects host-embedding tricks like a leading
	// backslash or control character that some browsers normalize into a
	// scheme-relative or absolute URL before a naive startsWith('/') check
	// would catch it.
	let u: URL;
	try {
		u = new URL(next, 'http://rezepte.local');
	} catch {
		return '/';
	}
	if (u.origin !== 'http://rezepte.local' || u.pathname.startsWith('/login')) {
		return '/';
	}
	return u.pathname + u.search;
}

/**
 * Changes the own password; other sessions of the user are ended server-side.
 * currentPassword is undefined for an account that has none yet - the field
 * is then omitted from the body rather than sent as an empty string, so the
 * request looks the same as a client that has never heard of the concept.
 */
export function changePassword(
	currentPassword: string | undefined,
	password: string
): Promise<void> {
	return api<void>('/auth/me', {
		method: 'PATCH',
		body: JSON.stringify(
			currentPassword === undefined ? { password } : { currentPassword, password }
		)
	});
}

/**
 * Changes the own display name, color and/or locale. Its own path, because PATCH /auth/me is the password change.
 * `emailConfirmationPending` tells whether a changed address's confirmation mail went out.
 */
export function updateOwnProfile(patch: {
	displayName?: string;
	color?: UserColor;
	locale?: Locale;
	email?: string;
	showPlanDates?: boolean;
}): Promise<User> {
	return api<User>('/auth/me/profile', {
		method: 'PATCH',
		body: JSON.stringify(patch)
	});
}

/**
 * The account behind a setup link. `inviter` is the admin who issued it for
 * someone else, absent for a reset; the page has no session, so it carries
 * a name and a color and never a picture.
 */
export type InvitedAccount = {
	username: string;
	displayName: string;
	color: UserColor;
	purpose: 'setup' | 'reset';
	inviter?: { displayName: string; color: UserColor };
};

/**
 * Looks up the account a setup link belongs to, without using it - what
 * `/welcome` greets the invited person with before they have typed anything.
 * Throws a 404 `ApiError` when the token is unknown, used or expired.
 * `reset` is a forgotten-password link: it only sets a password.
 */
export function inspectSetupLink(token: string): Promise<InvitedAccount> {
	return api('/auth/setup/inspect', { method: 'POST', body: JSON.stringify({ token }) });
}

/** Sets the account's password through its setup link and signs in as it. */
export function redeemSetupLink(token: string, password: string): Promise<User> {
	return api<User>('/auth/setup/password', {
		method: 'POST',
		body: JSON.stringify({ token, password })
	});
}

/** Whether a forgotten password can be reset by mail here. Public, like getOidc. */
export function getPasswordReset(): Promise<{ available: boolean }> {
	return api<{ available: boolean }>('/auth/password');
}

/** Asks for a reset mail. Resolves the same whether or not an account matches. */
export function forgotPassword(login: string): Promise<void> {
	return api<void>('/auth/password/forgot', { method: 'POST', body: JSON.stringify({ login }) });
}

/** Confirms the address a confirmation mail went to; 404 when the link no longer works. Never signs in. */
export function confirmEmail(token: string): Promise<{ address: string }> {
	return api('/auth/email/confirm', { method: 'POST', body: JSON.stringify({ token }) });
}

/** Mails a fresh confirmation link for the own address; 429 within a minute of the last. */
export function resendConfirmation(): Promise<void> {
	return api<void>('/auth/me/email/confirmation', { method: 'POST' });
}
