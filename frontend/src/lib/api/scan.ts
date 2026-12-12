import { api, ApiError, BASE, redirectSignedOut, refusedWith } from './client';
import type { RecipeDraft } from './drafts';
import type { RefinePreview, RefineResult } from './refine';
import type { AiModelName } from './settings';
import { regionParam, type Region } from '#lib/scan/region.js';

const FAILURES = [
	'no-ai',
	'bad-input',
	/** The start's body was refused as too large (413): fewer or smaller pages can help. */
	'too-large',
	'busy',
	'unreachable',
	'refused',
	'timeout',
	/** The model answered nothing: worth another try. */
	'empty',
	'no-recipe-in-text',
	/** The answer broke off: worth another try. */
	'cut',
	/** The answer ran past what the service reads: a runaway repeats, a shorter request helps. */
	'too-long',
	/** Rezepte failed, not the model: worth another try. */
	'internal',
	'connection-lost',
	'gone',
	/** A reason this client does not know yet: the generic fallback. */
	'unknown'
] as const;
export type ScanFailure = (typeof FAILURES)[number];

/** What goes to the AI: the photos, or only text. */
export type ScanMode = 'photo' | 'text';

export type ScanEvent =
	/** The draft the answer reads as so far, as the service parses it. */
	| { kind: 'preview'; draft: ScanPreview }
	| { kind: 'alive' }
	| { kind: 'draft'; draft: RecipeDraft }
	/** A running refine's changes so far, as the service reads them. */
	| { kind: 'refining'; preview: RefinePreview }
	/** A refine's end: the recipe as sent and the changes. */
	| { kind: 'refine'; result: RefineResult }
	| { kind: 'error'; reason: ScanFailure };

/** A draft still being written, and whether it names its servings yet (else they are the default). */
type ScanPreview = RecipeDraft & { servingsRead: boolean };

export type ScanJob = {
	id: string;
	state: 'running' | 'done' | 'failed';
	title: string;
	startedAt: string;
	finishedAt: string | null;
	reason: ScanFailure | null;
	photos: number;
	mode: ScanMode;
	/** The model it runs on, settled when it started. */
	model: AiModelName;
	/** Each page's framed region, null for the whole page. */
	regions: (Region | null)[];
	/** The member's own text, for a scan of text alone. */
	text?: string;
	/** Set on a recipe refine, absent on a scan. `nothing`: done, and its answer holds no change. */
	refine?: { recipeId?: string; note: string; nothing?: boolean };
};

/**
 * No byte for this long, pings included, means the stream is dead. The
 * service pings every 5 s; `TestScanPingsWithinTheBrowsersStall` holds the two apart.
 */
const STALL_MS = 20_000;

const asFailure = (v: unknown): ScanFailure | undefined => FAILURES.find((f) => f === v);

/** Starts a background scan; a refusal is its reason (`startFailure`). */
export async function startScan(input: {
	mode: ScanMode;
	text: string;
	photos: Blob[];
	/** One per photo: the part the AI reads in photo mode, kept for a resume in both. */
	regions: (Region | null)[];
	/** Write the recipe in the source's language instead of the member's. */
	keepLanguage?: boolean;
	/** Text recognition left part of the pages unread: the draft's hints say so. */
	unreadable?: boolean;
}): Promise<{ id: string } | { failure: ScanFailure }> {
	const body = new FormData();
	body.set('mode', input.mode);
	body.set('text', input.text);
	if (input.keepLanguage) body.set('keepLanguage', 'true');
	if (input.unreadable) body.set('unreadable', 'true');
	for (const photo of input.photos) body.append('photo', photo);
	for (const region of input.regions) body.append('region', regionParam(region));
	try {
		return await api<{ id: string }>('/recipe-drafts/scans', { method: 'POST', body });
	} catch (error) {
		return startFailure(error);
	}
}

/**
 * A refused start of an AI job, scan or refine, as its reason; anything
 * else is thrown again, for another try.
 */
export function startFailure(error: unknown): { failure: ScanFailure } {
	if (error instanceof ApiError) {
		// The model's room, by the service's code: a proxy's own 429 says
		// nothing of it and is thrown, for another try.
		if (refusedWith(error, 'rate_limited')) return { failure: 'busy' };
		// Too large, whoever says so: sending the same pages again cannot help.
		if (error.status === 413) return { failure: 'too-large' };
		if (error.status === 422)
			return { failure: refusedWith(error, 'ai_off') ? 'no-ai' : 'bad-input' };
	}
	throw error;
}

/**
 * Follows a job's events until `draft`, `refine` or `error`. A stream that ends
 * earlier reports `connection-lost` (the job still runs: watch again); a 404
 * or a 403 reports `gone` (the job is not there for this member). An abort
 * ends it silently, and so does a 401: the browser is leaving for the login
 * page, and the job, which runs on, must not be taken for failed.
 */
export async function watchScan(
	id: string,
	onEvent: (e: ScanEvent) => void,
	signal: AbortSignal
): Promise<void> {
	let ended = false;
	const emit = (e: ScanEvent) => {
		if (e.kind === 'draft' || e.kind === 'refine' || e.kind === 'error') ended = true;
		onEvent(e);
	};
	// A stream silent for STALL_MS is dead even when the connection has not
	// noticed, so it is dropped and watched again.
	const stall = new AbortController();
	const forward = () => stall.abort();
	signal.addEventListener('abort', forward, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const alive = () => {
		clearTimeout(timer);
		timer = setTimeout(() => stall.abort(), STALL_MS);
	};
	try {
		alive();
		const res = await fetch(`${BASE}/recipe-drafts/scans/${encodeURIComponent(id)}/events`, {
			credentials: 'same-origin',
			headers: { Accept: 'text/event-stream' },
			signal: stall.signal
		});
		if (res.status === 401) {
			// Retrying into the 401 would loop, and any reason reported would
			// fail a job that runs on: the watch just ends.
			void redirectSignedOut();
			return;
		}
		if (res.status === 404 || res.status === 403) return emit({ kind: 'error', reason: 'gone' });
		if (!res.ok) {
			// A transient status is worth another watch: any 5xx (a proxy's
			// 520 too) says nothing about the job, which runs on. `refused`
			// is the model's own word, never a status's.
			const transient = res.status >= 500 || [408, 429].includes(res.status);
			return emit({ kind: 'error', reason: transient ? 'connection-lost' : 'unknown' });
		}
		if (!res.body) return emit({ kind: 'error', reason: 'connection-lost' });
		const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
		let buffer = '';
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			alive();
			buffer += value;
			let end: number;
			while ((end = buffer.search(/\r?\n\r?\n/)) >= 0) {
				const block = buffer.slice(0, end);
				buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, '');
				parseBlock(block, emit);
				if (ended) return void reader.cancel();
			}
		}
	} catch {
		if (signal.aborted) return;
	} finally {
		clearTimeout(timer);
		// Each watch again would leave one more on the run's long-lived signal.
		signal.removeEventListener('abort', forward);
	}
	if (!ended && !signal.aborted) onEvent({ kind: 'error', reason: 'connection-lost' });
}

function parseBlock(block: string, emit: (e: ScanEvent) => void) {
	let event = 'message';
	const data: string[] = [];
	let comment = false;
	for (const line of block.split(/\r?\n/)) {
		if (line.startsWith(':')) comment = true;
		else if (line.startsWith('event:')) event = line.slice(6).trim();
		else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
	}
	if (!data.length) return comment ? emit({ kind: 'alive' }) : undefined;
	let payload: unknown;
	try {
		payload = JSON.parse(data.join('\n'));
	} catch {
		return;
	}
	if (event === 'preview') emit({ kind: 'preview', draft: payload as ScanPreview });
	else if (event === 'draft') emit({ kind: 'draft', draft: payload as RecipeDraft });
	else if (event === 'refining') emit({ kind: 'refining', preview: payload as RefinePreview });
	else if (event === 'refine') emit({ kind: 'refine', result: payload as RefineResult });
	else if (event === 'error') {
		emit({ kind: 'error', reason: asFailure((payload as { reason: string }).reason) ?? 'unknown' });
	}
}

export function listScans(): Promise<ScanJob[]> {
	return api<ScanJob[]>('/recipe-drafts/scans');
}

/**
 * Per mode whether a scan would start now: `free`, `own` once the member's own
 * running tasks fill the model's limit (AI tasks at once), `full` when
 * everyone's together do.
 */
export type ScanRoom = Record<ScanMode, 'free' | 'own' | 'full'>;

export function scanRoom(): Promise<ScanRoom> {
	return api<ScanRoom>('/recipe-drafts/scans/room');
}

/** The member's room and jobs, as each `scans` event of `scansEventsUrl` carries them. */
export type ScanState = { room: ScanRoom; jobs: ScanJob[] };

/** The stream of the member's `ScanState`: one event on (re)connecting, then one per change. */
export const scansEventsUrl = `${BASE}/recipe-drafts/scans/events`;

/** The job's photos in order, ready for the editor's queue. */
export function scanPhotos(job: ScanJob, signal?: AbortSignal): Promise<File[]> {
	return Promise.all(
		Array.from({ length: job.photos }, async (_, n) => {
			const res = await fetch(
				`${BASE}/recipe-drafts/scans/${encodeURIComponent(job.id)}/photos/${n}`,
				{ credentials: 'same-origin', signal }
			);
			if (res.status === 401) void redirectSignedOut();
			if (!res.ok) throw new Error(`scan photo ${res.status}`);
			const blob = await res.blob();
			return new File([blob], `scan-${n + 1}.${blob.type.split('/')[1] ?? 'jpg'}`, {
				type: blob.type
			});
		})
	);
}

/** The job's result is on the member's screen: no push for it. */
export function seeScan(id: string): Promise<void> {
	return api<void>(`/recipe-drafts/scans/${encodeURIComponent(id)}/seen`, { method: 'POST' });
}

export function discardScan(id: string): Promise<void> {
	return api<void>(`/recipe-drafts/scans/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
