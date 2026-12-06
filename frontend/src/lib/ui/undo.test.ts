import { beforeEach, describe, expect, it, vi } from 'vitest';

const toasts: { opts: { onDismiss: () => void; onAutoClose: () => void } }[] = [];
let navigate: (nav: { willUnload: boolean }) => void;
vi.mock('svelte', () => ({ onDestroy: vi.fn(), onMount: vi.fn() }));
vi.mock('$app/navigation', () => ({ beforeNavigate: (fn: typeof navigate) => (navigate = fn) }));
vi.mock('#lib/paraglide/messages.js', () => ({ m: { common_undo: () => 'Undo' } }));
vi.mock('svelte-sonner', () => ({
	toast: Object.assign(
		(_msg: string, opts: (typeof toasts)[number]['opts']) => toasts.push({ opts }) - 1,
		{ dismiss: vi.fn() }
	)
}));

const { heldDeletes } = await import('./undo');

describe('heldDeletes', () => {
	beforeEach(() => (toasts.length = 0));

	it('commits on any navigation, unloading only for a real unload', () => {
		const h = heldDeletes();
		const commit = vi.fn();
		h.hold('a', 'x', { commit, undo: vi.fn() });
		navigate({ willUnload: false });
		expect(commit).toHaveBeenCalledWith(false);
	});

	it("an old toast's dismissal never flushes the entry that replaced it", () => {
		const h = heldDeletes();
		const first = vi.fn();
		const second = vi.fn();
		h.hold('a', 'x', { commit: first, undo: vi.fn() });
		h.hold('a', 'x', { commit: second, undo: vi.fn() });
		expect(first).toHaveBeenCalledOnce();
		toasts[0].opts.onDismiss();
		expect(second).not.toHaveBeenCalled();
		toasts[1].opts.onAutoClose();
		expect(second).toHaveBeenCalledOnce();
	});
});
