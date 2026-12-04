import { api, ApiError, BASE, redirectSignedOut } from './client';
import type { RecipeDraft } from './drafts';
import type { ErrorCode } from './limits.gen';
import type { AiModelName } from './settings';
import { regionParam, type Region } from '#lib/scan/region.js';

const FAILURES = [
	'no-ai',
	'bad-input',
	'busy',
	'unreachable',
	'refused',
	'timeout',
	'no-recipe-in-text',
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
	| { kind: 'error'; reason: ScanFailure };

/** A draft still being written, and whether it names its servings yet (else they are the default). */
export type ScanPreview = RecipeDraft & { servingsRead: boolean };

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
};

/**
 * No byte for this long, pings included, means the stream is dead. The
 * service pings every 5 s; `TestScanPingsWithinTheBrowsersStall` holds the two apart.
 */
const STALL_MS = 20_000;

const asFailure = (v: unknown): ScanFailure | undefined => FAILURES.find((f) => f === v);

/** Whether the service refused the call with this code: its word, where a status could be a proxy's. */
const coded = (error: ApiError, code: ErrorCode): boolean =>
	error.errors.some((e) => e.code === code);

/** Starts a background scan; the service's `rate_limited` means `busy`, a 422 carries the reason. */
export async function startScan(input: {
	mode: ScanMode;
	text: string;
	photos: Blob[];
	/** One per photo: the part the AI reads in photo mode, kept for a resume in both. */
	regions: (Region | null)[];
}): Promise<{ id: string } | { failure: ScanFailure }> {
	const body = new FormData();
	body.set('mode', input.mode);
	body.set('text', input.text);
	for (const photo of input.photos) body.append('photo', photo);
	for (const region of input.regions) body.append('region', regionParam(region));
	try {
		return await api<{ id: string }>('/recipe-drafts/scans', { method: 'POST', body });
	} catch (error) {
		if (error instanceof ApiError) {
			// The model's room, by the service's code: a proxy's own 429 says
			// nothing of it and is thrown, for another try.
			if (coded(error, 'rate_limited')) return { failure: 'busy' };
			// Too large, whoever says so: sending the same pages again cannot help.
			if (error.status === 413) return { failure: 'bad-input' };
			if (error.status === 422) return { failure: coded(error, 'ai_off') ? 'no-ai' : 'bad-input' };
		}
		throw error;
	}
}

/**
 * Follows a scan's events until `draft` or `error`. A stream that ends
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
		if (e.kind === 'draft' || e.kind === 'error') ended = true;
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
	else if (event === 'error') {
		emit({ kind: 'error', reason: asFailure((payload as { reason: string }).reason) ?? 'unknown' });
	}
}

export function listScans(): Promise<ScanJob[]> {
	return api<ScanJob[]>('/recipe-drafts/scans');
}

/** Per mode whether a scan would start now: `own` while one of the member's runs. */
export type ScanRoom = Record<ScanMode, 'free' | 'own' | 'full'>;

export function scanRoom(): Promise<ScanRoom> {
	return api<ScanRoom>('/recipe-drafts/scans/room');
}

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
