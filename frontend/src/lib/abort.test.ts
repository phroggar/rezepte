import { describe, expect, it, vi } from 'vitest';
import { abortable } from './abort';

describe('abortable', () => {
	it('settles like the promise and leaves no listener behind', async () => {
		const controller = new AbortController();
		const remove = vi.spyOn(controller.signal, 'removeEventListener');
		await expect(abortable(Promise.resolve(1), controller.signal)).resolves.toBe(1);
		expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
	});

	it('rejects with the reason once the signal aborts', async () => {
		const controller = new AbortController();
		const pending = abortable(new Promise(() => {}), controller.signal);
		controller.abort(new Error('stop'));
		await expect(pending).rejects.toThrow('stop');
	});
});
