import { afterEach, expect, it, vi } from 'vitest';
import { getPublicRecipe } from './public';

afterEach(() => vi.unstubAllGlobals());

// Every failure resolves to null, so the page renders its own "expired"
// state instead of SvelteKit's error page.
it.each([
	['a dropped connection', () => Promise.reject(new TypeError('Failed to fetch'))],
	['a malformed body', async () => new Response('not json', { status: 200 })],
	['a refusal', async () => new Response('', { status: 404 })]
])('resolves %s to null', async (_, answer) => {
	vi.stubGlobal('fetch', vi.fn(answer));
	await expect(getPublicRecipe('token')).resolves.toBeNull();
});

it('resolves a good answer to the recipe', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ title: 'Pie' }))
	);
	await expect(getPublicRecipe('token')).resolves.toEqual({ title: 'Pie' });
});
