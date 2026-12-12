import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanEvent } from '#lib/api/scan.js';

type Watch = (id: string, onEvent: (e: ScanEvent) => void, signal: AbortSignal) => Promise<void>;
const watchScan = vi.fn<Watch>();
vi.mock('#lib/api/scan.js', () => ({ watchScan: (...a: Parameters<Watch>) => watchScan(...a) }));
const { followJob } = await import('./watch');

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
/** Each watch answers the next of these events and ends. */
function answers(...events: (ScanEvent | null)[]) {
	for (const e of events)
		watchScan.mockImplementationOnce(async (_id, onEvent) => {
			if (e) onEvent(e);
		});
}
const lost: ScanEvent = { kind: 'error', reason: 'connection-lost' };

let ac: AbortController;

describe('followJob', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('document', page);
		watchScan.mockReset();
		watchScan.mockResolvedValue(undefined);
		ac = new AbortController();
	});
	afterEach(() => {
		ac.abort();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('retries after connection-lost with growing delay', async () => {
		answers(lost, lost, lost, lost);
		const events: ScanEvent[] = [];
		followJob('j', ac.signal, (e) => events.push(e));
		await vi.advanceTimersByTimeAsync(0);
		expect(watchScan).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1999);
		expect(watchScan).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(watchScan).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(4999);
		expect(watchScan).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(watchScan).toHaveBeenCalledTimes(3);
		await vi.advanceTimersByTimeAsync(15000);
		expect(watchScan).toHaveBeenCalledTimes(4);
		expect(watchScan.mock.calls.every(([id]) => id === 'j')).toBe(true);
		// A lost watch is never a failure.
		expect(events).toEqual([]);
	});

	it('retries at once on visibilitychange to visible', async () => {
		answers(lost, null);
		followJob('j', ac.signal, () => {});
		await vi.advanceTimersByTimeAsync(0);
		page.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(0);
		expect(watchScan).toHaveBeenCalledTimes(2);
		// The backoff's timer went with it.
		await vi.advanceTimersByTimeAsync(20000);
		expect(watchScan).toHaveBeenCalledTimes(2);
	});

	it('stops on gone', async () => {
		answers({ kind: 'error', reason: 'gone' });
		const events: ScanEvent[] = [];
		followJob('j', ac.signal, (e) => events.push(e));
		await vi.advanceTimersByTimeAsync(0);
		page.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(20000);
		expect(watchScan).toHaveBeenCalledTimes(1);
		expect(events).toEqual([{ kind: 'error', reason: 'gone' }]);
	});

	it('stops silently on 401', async () => {
		// watchScan ends a 401 without any event.
		answers(null);
		const events: ScanEvent[] = [];
		followJob('j', ac.signal, (e) => events.push(e));
		await vi.advanceTimersByTimeAsync(0);
		page.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(20000);
		expect(watchScan).toHaveBeenCalledTimes(1);
		expect(events).toEqual([]);
	});

	it('stops on abort, a pending retry too', async () => {
		answers(lost);
		followJob('j', ac.signal, () => {});
		await vi.advanceTimersByTimeAsync(0);
		ac.abort();
		page.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(20000);
		expect(watchScan).toHaveBeenCalledTimes(1);
	});
});
