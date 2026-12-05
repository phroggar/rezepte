import { goto } from '$app/navigation';
import type { Path } from '$app/types';
import { session } from '#lib/auth.svelte.js';
import { signedOutTarget } from '#lib/device-accounts.js';
import { resolvePath } from '#lib/paths.js';
import type { ErrorCode } from './limits.gen';

export const BASE = '/api/v1';
const LOGIN_PATH = `${BASE}/auth/login`;
const ME_PATH = `${BASE}/auth/me`;
const LOGOUT_PATH = `${BASE}/auth/logout`;

/**
 * One refused value of a problem body: where, and why as the server's
 * `code` (an `ErrorCode` of `limits.gen.ts`, or one a newer server knows)
 * with its parameters. The server's English `message` is deliberately not
 * here: the app picks its words by code and never reads server prose.
 * `pageText` is what a `no_recipe` import read from the page, for the
 * member to work from.
 */
export type ErrorDetail = {
	location: string;
	code: string;
	limit?: number;
	line?: number;
	pageText?: string;
};

// & Record<string, unknown> rather than a closed shape: a handler can attach
// an extra field to its problem+json body (create-public-share's 409 carries
// the caller's existing share as `share`), and ApiError.body below is how a
// caller reaches it without every route needing its own error subclass.
export type Problem = {
	title?: string;
	detail?: string;
	status?: number;
	errors?: Array<Partial<ErrorDetail>>;
} & Record<string, unknown>;

export class ApiError extends Error {
	readonly status: number;
	readonly title: string;
	readonly detail?: string;
	readonly errors: ErrorDetail[];
	/** The raw problem+json body, for a caller that needs a field beyond the ones above. */
	readonly body: Problem;

	constructor(status: number, problem: Problem) {
		super(problem.detail ?? problem.title ?? `HTTP ${status}`);
		this.name = 'ApiError';
		this.status = status;
		this.title = problem.title ?? `HTTP ${status}`;
		this.detail = problem.detail;
		this.errors = (problem.errors ?? []).map((e) => ({
			location: e.location ?? '',
			code: e.code ?? '',
			limit: e.limit,
			line: e.line,
			pageText: e.pageText
		}));
		this.body = problem;
	}
}

/** Whether a refusal, or the problem made from it, carries the server's `code`. */
export const hasCode = (x: { code?: string } | null | undefined, code: ErrorCode): boolean =>
	x?.code === code;

/**
 * Whether a failed call was refused with one of `codes`: the server's word,
 * where a status could be a proxy's.
 */
export const refusedWith = (error: unknown, ...codes: ErrorCode[]): boolean =>
	error instanceof ApiError && error.errors.some((e) => codes.some((code) => hasCode(e, code)));

/**
 * True when a call failed with the 401 that `api()` already turned into a
 * redirect to "Who's cooking?" or the login page. Callers use it to skip their own error toast:
 * the browser is leaving the page anyway.
 */
export function isSignedOut(error: unknown): boolean {
	return error instanceof ApiError && error.status === 401;
}

/**
 * Clears the session and sends the browser where a signed-out moment goes
 * (signedOutTarget: "Who's cooking?" or the login page), with a `next` param
 * pointing back at the page that got the 401. Not from those two pages,
 * which handle a 401 themselves. Several calls failing together leave once:
 * the first one asks for the target and navigates, the rest wait for it.
 */
export function redirectSignedOut(): Promise<void> {
	const { pathname, search } = window.location;
	if (pathname === '/login' || pathname === '/switch') return Promise.resolve();
	leaving ??= (async () => {
		session.user = null;
		const target = await signedOutTarget(pathname + search);
		await goto(resolvePath(target as Path));
	})().finally(() => (leaving = null));
	return leaving;
}

let leaving: Promise<void> | null = null;

/**
 * Calls the JSON API. Resolves with the parsed body, or undefined for empty responses.
 * `redirect: false` keeps a 401 from leaving the page: for a page's `load`,
 * which also runs as a preload (on a tap, before the click), when the address
 * is still the page being left. Its page redirects once it renders.
 */
export async function api<T>(
	path: string,
	init: RequestInit = {},
	{ redirect = true }: { redirect?: boolean } = {}
): Promise<T> {
	const headers = new Headers(init.headers);
	headers.set('Accept', 'application/json');
	// A FormData body must reach fetch without a Content-Type: fetch sets
	// "multipart/form-data; boundary=..." itself, and the boundary is the
	// one thing a hand-written header cannot know.
	if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
		headers.set('Content-Type', 'application/json');
	}
	const url = BASE + path;
	const method = (init.method ?? 'GET').toUpperCase();
	const res = await fetch(url, { ...init, headers, credentials: 'same-origin' });
	if (!res.ok) {
		const problem = await res.json().catch(() => ({}) as Problem);
		// Central 401 handling: any call other than login itself signing the
		// user out server-side (session expired, cookie cleared, ...) sends
		// the client where a signed-out moment goes instead of leaving every caller
		// to check res.status === 401 individually.
		//
		// /auth/login is excluded because a 401 there just means "wrong
		// credentials", not "you got signed out". GET /auth/me is excluded
		// because its only caller is the root +layout.ts `load`, which
		// already redirects via SvelteKit's `redirect()` - the SvelteKit-
		// blessed way to navigate from inside `load`. Calling `goto()` here
		// as well would race that in-flight navigation (SvelteKit explicitly
		// warns against calling `goto` from `load`) and can leave the app on
		// the wrong URL.
		//
		// POST /auth/logout is excluded because signOut() navigates itself,
		// exactly once; a 401 from an already ended session must not race it.
		//
		// The method is part of that exclusion: PATCH /auth/me (the password
		// change) runs from a page, not from `load`, so an expired session
		// there has to redirect like every other 401 - otherwise the form
		// would fail silently.
		if (
			res.status === 401 &&
			redirect &&
			url !== LOGIN_PATH &&
			url !== LOGOUT_PATH &&
			!(url === ME_PATH && method === 'GET') &&
			typeof window !== 'undefined'
		) {
			void redirectSignedOut();
		}
		throw new ApiError(res.status, problem);
	}
	if (res.status === 204) {
		return undefined as T;
	}
	const text = await res.text();
	if (text.length === 0) {
		return undefined as T;
	}
	return JSON.parse(text) as T;
}

/** `api()` with `body` sent as JSON; no body for a bodiless call. */
/** `keepalive` lets the request outlive the page that sends it. */
export const send = <T>(path: string, method: string, body?: object, { keepalive = false } = {}) =>
	api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body), keepalive });
