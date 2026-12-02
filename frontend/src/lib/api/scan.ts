import { api, ApiError, BASE, redirectSignedOut } from './client';
import type { RecipeDraft } from './drafts';

const FAILURES = [
	'no-ai',
	'bad-input',
	'busy',
	'unreachable',
	'refused',
	'timeout',
	'no-recipe-in-text',
	'connection-lost',
	'gone'
] as const;
export type ScanFailure = (typeof FAILURES)[number];

export type ScanEvent =
	| { kind: 'delta'; text: string }
	| { kind: 'alive' }
	| { kind: 'draft'; draft: RecipeDraft }
	| { kind: 'error'; reason: ScanFailure };

export type ScanJob = {
	id: string;
	state: 'running' | 'done' | 'failed';
	title: string;
	startedAt: string;
	finishedAt: string | null;
	reason: ScanFailure | null;
	photos: number;
};

const asFailure = (v: unknown): ScanFailure | undefined => FAILURES.find((f) => f === v);

/** Starts a background scan; 422 carries the reason, 429 means `busy`. */
export async function startScan(input: {
	mode: 'photo' | 'text';
	text: string;
	photos: Blob[];
}): Promise<{ id: string } | { failure: ScanFailure }> {
	const body = new FormData();
	body.set('mode', input.mode);
	body.set('text', input.text);
	for (const photo of input.photos) body.append('photo', photo);
	try {
		return await api<{ id: string }>('/recipe-drafts/scans', { method: 'POST', body });
	} catch (error) {
		if (error instanceof ApiError) {
			if (error.status === 429) return { failure: 'busy' };
			if (error.status === 422)
				return { failure: asFailure(error.errors[0]?.message) ?? 'bad-input' };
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
	try {
		const res = await fetch(`${BASE}/recipe-drafts/scans/${encodeURIComponent(id)}/events`, {
			credentials: 'same-origin',
			headers: { Accept: 'text/event-stream' },
			signal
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
	if (event === 'delta') emit({ kind: 'delta', text: (payload as { text: string }).text });
	else if (event === 'draft') emit({ kind: 'draft', draft: payload as RecipeDraft });
	else if (event === 'error') {
		emit({ kind: 'error', reason: asFailure((payload as { reason: string }).reason) ?? 'refused' });
	}
}

export function listScans(): Promise<ScanJob[]> {
	return api<ScanJob[]>('/recipe-drafts/scans');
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
