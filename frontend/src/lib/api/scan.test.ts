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
				'nt: preview\ndata: {"tr',
				'uncated":true}\n\nevent: draft\ndata: {"truncated":false}\n\n'
			])
		)
	);
	expect(await watch()).toEqual([
		{ kind: 'alive' },
		{ kind: 'preview', draft: { truncated: true } },
		{ kind: 'draft', draft: { truncated: false } }
	]);
});

it('reports a stream that ends early as connection-lost', async () => {
	stub(new Response(stream(['event: preview\ndata: {}\n\n'])));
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

it("maps the service's rate_limited to busy and a 422 reason through", async () => {
	stub(new Response(JSON.stringify({ errors: [{ code: 'rate_limited' }] }), { status: 429 }));
	expect(await startScan({ mode: 'photo', text: '', photos: [], regions: [] })).toEqual({
		failure: 'busy'
	});
	// A proxy's own 429 carries no code and says nothing of the model.
	stub(new Response('<html>slow down</html>', { status: 429 }));
	await expect(
		startScan({ mode: 'photo', text: '', photos: [], regions: [] })
	).rejects.toMatchObject({ status: 429 });
	stub(new Response(JSON.stringify({ errors: [{ code: 'ai_off' }] }), { status: 422 }));
	expect(await startScan({ mode: 'text', text: 't', photos: [], regions: [] })).toEqual({
		failure: 'no-ai'
	});
	stub(new Response(JSON.stringify({ errors: [{ code: 'too_long' }] }), { status: 422 }));
	expect(await startScan({ mode: 'text', text: 't', photos: [], regions: [] })).toEqual({
		failure: 'bad-input'
	});
});

it('posts the photos and their regions as repeated parts and returns the id', async () => {
	const f = vi.fn().mockResolvedValue(new Response('{"id":"j1"}', { status: 202 }));
	vi.stubGlobal('fetch', f);
	const blob = new Blob(['x'], { type: 'image/jpeg' });
	expect(
		await startScan({
			mode: 'photo',
			text: '',
			photos: [blob, blob],
			regions: [{ x: 0, y: 0.5, w: 1, h: 0.5 }, null]
		})
	).toEqual({ id: 'j1' });
	const body = f.mock.calls[0][1].body as FormData;
	expect(body.getAll('photo')).toHaveLength(2);
	// One region per photo, the whole page spelled out: a form drops an empty first value.
	expect(body.getAll('region')).toEqual(['0,0.5,1,0.5', '0,0,1,1']);
});

it("never calls a status refused, retries any 5xx: a proxy's says nothing of the job", async () => {
	// A job this member may not watch is not there for them.
	stub(new Response('', { status: 403 }));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'gone' }]);
	stub(new Response('', { status: 400 }));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'unknown' }]);
	for (const status of [500, 503, 520]) {
		stub(new Response('', { status }));
		expect(await watch()).toEqual([{ kind: 'error', reason: 'connection-lost' }]);
	}
});

it('redirects on a 401 watch and ends it without a word: the job runs on', async () => {
	stub(new Response('', { status: 401 }));
	expect(await watch()).toEqual([]);
	expect(redirect).toHaveBeenCalledOnce();
});

it('redirects on a 401 photo', async () => {
	stub(new Response('', { status: 401 }));
	const job = { id: 'j', photos: 1 } as ScanJob;
	await expect(scanPhotos(job)).rejects.toThrow();
	expect(redirect).toHaveBeenCalledOnce();
});

it("reads the photos under the caller's signal", async () => {
	const f = vi.fn(async () => new Response(new Blob(['x'], { type: 'image/jpeg' })));
	vi.stubGlobal('fetch', f);
	const { signal } = new AbortController();
	await scanPhotos({ id: 'j', photos: 2 } as ScanJob, signal);
	expect(f.mock.calls.map(([, init]: unknown[]) => (init as RequestInit).signal)).toEqual([
		signal,
		signal
	]);
});

it('parses a CRLF event split between \\r and \\n', async () => {
	stub(
		new Response(stream(['event: preview\r\ndata: {}\r', '\n\r\nevent: draft\r\ndata: {}\r\n\r\n']))
	);
	expect(await watch()).toEqual([
		{ kind: 'preview', draft: {} },
		{ kind: 'draft', draft: {} }
	]);
});

it('maps an unknown reason to unknown and 413 to too-large', async () => {
	stub(new Response(stream(['event: error\ndata: {"reason":"melted"}\n\n'])));
	expect(await watch()).toEqual([{ kind: 'error', reason: 'unknown' }]);
	stub(new Response('{}', { status: 413 }));
	expect(await startScan({ mode: 'photo', text: '', photos: [], regions: [] })).toEqual({
		failure: 'too-large'
	});
});

it('drops a stream silent for 20 s as connection-lost', async () => {
	vi.useFakeTimers();
	try {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockImplementation((_u: string, init: RequestInit) => {
				const body = new ReadableStream<Uint8Array>({
					start(c) {
						c.enqueue(new TextEncoder().encode(': ping\n\n'));
						init.signal!.addEventListener('abort', () =>
							c.error(new DOMException('x', 'AbortError'))
						);
					}
				});
				return Promise.resolve(new Response(body));
			})
		);
		const pending = watch();
		await vi.advanceTimersByTimeAsync(19_000);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(await pending).toEqual([
			{ kind: 'alive' },
			{ kind: 'error', reason: 'connection-lost' }
		]);
	} finally {
		vi.useRealTimers();
	}
});

it('parseBlock reads a refine event', async () => {
	const result = { recipe: { title: 'Kuchen' }, answer: { unreadable: 0 } };
	stub(new Response(stream([`event: refine\ndata: ${JSON.stringify(result)}\n\n`])));
	expect(await watch()).toEqual([{ kind: 'refine', result }]);
});
