import { describe, expect, it, vi } from 'vitest';
import { Save } from './save.svelte';

describe('Save', () => {
	it('spins, turns saved, and resolves true after the pause', async () => {
		vi.useFakeTimers();
		const save = new Save();
		let answer!: () => void;
		const done = save.run(() => new Promise<void>((r) => (answer = r)));
		expect(save.status).toBe('saving');
		answer();
		await vi.advanceTimersByTimeAsync(0);
		expect(save.status).toBe('saved');
		let resolved: boolean | undefined;
		void done.then((v) => (resolved = v));
		await vi.advanceTimersByTimeAsync(419);
		expect(resolved).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(resolved).toBe(true);
		// Green until the next opening resets it.
		expect(save.status).toBe('saved');
		save.reset();
		expect(save.idle).toBe(true);
		vi.useRealTimers();
	});

	it('returns to rest on a throw, and rethrows it', async () => {
		const save = new Save();
		await expect(save.run(() => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
		expect(save.status).toBe('idle');
	});

	it('returns to rest when the request answers false', async () => {
		const save = new Save();
		expect(await save.run(() => Promise.resolve(false))).toBe(false);
		expect(save.status).toBe('idle');
	});

	it('a reset during the request supersedes it', async () => {
		const save = new Save();
		let answer!: () => void;
		const first = save.run(() => new Promise<void>((r) => (answer = r)));
		save.reset();
		const second = save.run(() => new Promise<void>(() => {}));
		answer();
		expect(await first).toBe(false);
		expect(save.status).toBe('saving');
		void second;
	});
});
