import { api, ApiError, BASE, redirectSignedOut } from './client';
import type { RecipeDraft } from './drafts';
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
	mode: 'photo' | 'text';
	/** Each page's framed region, null for the whole page. */
	regions: (Region | null)[];
	/** The member's own text, for a scan of text alone. */
	text?: string;
};

/** No byte for this long, pings included, means the stream is dead. */
const STALL_MS = 20_000;

const asFailure = (v: unknown): ScanFailure | undefined => FAILURES.find((f) => f === v);

/** Starts a background scan; 422 carries the reason, 429 means `busy`. */
export async function startScan(input: {
	mode: 'photo' | 'text';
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
			if (error.status === 429) return { failure: 'busy' };
			// Too large: sending the same pages again cannot help.
			if (error.status === 413) return { failure: 'bad-input' };
			if (error.status === 422)
				return { failure: error.errors[0]?.code === 'ai_off' ? 'no-ai' : 'bad-input' };
		}
		throw error;
	}
}

/**
 * Follows a scan's events until `draft` or `error`. A stream that ends
 * earlier reports `connection-lost` (the job still runs: watch again); a 404
 * reports `gone` (the server forgot the job). An abort ends it silently.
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
	// The service pings every 5 s: a stream silent for STALL_MS is dead even
	// when the connection has not noticed, so it is dropped and watched again.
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
			// Retrying into the 401 would loop: end the watch.
			void redirectSignedOut();
			return emit({ kind: 'error', reason: 'refused' });
		}
		if (res.status === 404) return emit({ kind: 'error', reason: 'gone' });
		if (!res.ok) {
			// Only a transient status is worth another watch.
			const transient = [408, 429, 502, 503, 504].includes(res.status);
			return emit({ kind: 'error', reason: transient ? 'connection-lost' : 'refused' });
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
export type ScanRoom = Record<'photo' | 'text', 'free' | 'own' | 'full'>;

export function scanRoom(): Promise<ScanRoom> {
	return api<ScanRoom>('/recipe-drafts/scans/room');
}

/** The job's photos in order, ready for the editor's queue. */
export function scanPhotos(job: ScanJob): Promise<File[]> {
	return Promise.all(
		Array.from({ length: job.photos }, async (_, n) => {
			const res = await fetch(
				`${BASE}/recipe-drafts/scans/${encodeURIComponent(job.id)}/photos/${n}`,
				{
					credentials: 'same-origin'
				}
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

export function discardScan(id: string): Promise<void> {
	return api<void>(`/recipe-drafts/scans/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
