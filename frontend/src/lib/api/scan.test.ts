import { afterEach, expect, it, vi } from 'vitest';

const redirect = vi.hoisted(() => vi.fn());
vi.mock('./client', async (orig) => ({
	...(await orig<typeof import('./client')>()),
	redirectSignedOut: redirect
}));
import { scanPhotos, startScan, watchScan, type ScanEvent, type ScanJob } from './scan';

afterEach(() => {
	vi.unstubAllGlobals();
	redirect.mockClear();
});

function stream(chunks: string[]) {
	const enc = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(c) {
			for (const s of chunks) c.enqueue(enc.encode(s));
			c.close();
		}
	});
}
const stub = (res: Response) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res));
async function watch(signal = new AbortController().signal) {
	const events: ScanEvent[] = [];
	await watchScan('x', (e) => events.push(e), signal);
	return events;
}

it('parses events split across chunks, comments as alive', async () => {
	stub(
		new Response(
			stream([
				': ping\n\neve',
				'nt: delta\ndata: {"te',
				'xt":"hi"}\n\nevent: draft\ndata: {"truncated":false}\n\n'
			])
		)
	);
	expect(await watch()).toEqual([
		{ kind: 'alive' },
		{ kind: 'delta', text: 'hi' },
		{ kind: 'draft', draft: { truncated: false } }
	]);
});

it('reports a stream that ends early as connection-lost', async () => {
	stub(new Response(stream(['event: delta\ndata: {"text":"a"}\n\n'])));
	expect((await watch()).at(-1)).toEqual({ kind: 'error', reason: 'connection-lost' });
});

it('reports an error event and a 404', async () => {
	stub(new Response(stream(['event: error\ndata: {"reason":"timeout"}\n\n'])));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'timeout' }]);
	stub(new Response('{}', { status: 404 }));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'gone' }]);
});

it('stops silently on abort', async () => {
	const ac = new AbortController();
	vi.stubGlobal(
		'fetch',
		vi.fn().mockImplementation((_u: string, init: RequestInit) => {
			return new Promise((_, reject) =>
				init.signal!.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')))
			);
		})
	);
	const pending = watch(ac.signal);
	ac.abort();
	expect(await pending).toEqual([]);
});

it('maps 429 to busy and a 422 reason through', async () => {
	stub(new Response('{}', { status: 429 }));
	expect(await startScan({ mode: 'photo', text: '', photos: [] })).toEqual({ failure: 'busy' });
	stub(new Response(JSON.stringify({ errors: [{ message: 'no-ai' }] }), { status: 422 }));
	expect(await startScan({ mode: 'text', text: 't', photos: [] })).toEqual({ failure: 'no-ai' });
});

it('posts the photos as repeated parts and returns the id', async () => {
	const f = vi.fn().mockResolvedValue(new Response('{"id":"j1"}', { status: 202 }));
	vi.stubGlobal('fetch', f);
	const blob = new Blob(['x'], { type: 'image/jpeg' });
	expect(await startScan({ mode: 'photo', text: '', photos: [blob, blob] })).toEqual({ id: 'j1' });
	expect((f.mock.calls[0][1].body as FormData).getAll('photo')).toHaveLength(2);
});

it('ends the watch on a lasting error status, retries a transient one', async () => {
	stub(new Response('', { status: 500 }));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'refused' }]);
	stub(new Response('', { status: 503 }));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'connection-lost' }]);
});

it('redirects on a 401 watch and ends it as refused', async () => {
	stub(new Response('', { status: 401 }));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'refused' }]);
	expect(redirect).toHaveBeenCalledOnce();
});

it('redirects on a 401 photo', async () => {
	stub(new Response('', { status: 401 }));
	const job = { id: 'j', photos: 1 } as ScanJob;
	await expect(scanPhotos(job)).rejects.toThrow();
	expect(redirect).toHaveBeenCalledOnce();
});

it('parses a CRLF event split between \\r and \\n', async () => {
	stub(
		new Response(
			stream(['event: delta\r\ndata: {"text":"a"}\r', '\n\r\nevent: draft\r\ndata: {}\r\n\r\n'])
		)
	);
	expect(await watch()).toEqual([
		{ kind: 'delta', text: 'a' },
		{ kind: 'draft', draft: {} }
	]);
});
