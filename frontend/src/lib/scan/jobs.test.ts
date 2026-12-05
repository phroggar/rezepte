import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanRoom } from '#lib/api/scan.js';

const room = vi.fn<() => Promise<ScanRoom>>();
vi.mock('#lib/api/scan.js', () => ({
	discardScan: vi.fn(async () => {}),
	listScans: vi.fn(async () => []),
	scanRoom: () => room(),
	seeScan: vi.fn(async () => {})
}));
vi.mock('#lib/auth.svelte.js', () => ({ onSignIn: () => {}, session: { user: { id: 'u1' } } }));
const dialog = { open: true };
vi.mock('#lib/import.svelte.js', () => ({ importDialog: dialog }));

const { scanJobs } = await import('./jobs.svelte');

describe('ScanJobs poll', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('location', { pathname: '/' });
		dialog.open = true;
		room.mockReset();
	});
	afterEach(() => {
		scanJobs.clear();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('reads the room again while the open dialog waits for a full model', async () => {
		room.mockResolvedValue({ photo: 'full', text: 'free' });
		await scanJobs.refresh();
		expect(room).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(15_000);
		expect(room).toHaveBeenCalledTimes(2);
	});

	it('stops once the model is free', async () => {
		room.mockResolvedValueOnce({ photo: 'free', text: 'full' });
		room.mockResolvedValue({ photo: 'free', text: 'free' });
		await scanJobs.refresh();
		await vi.advanceTimersByTimeAsync(15_000);
		expect(room).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(room).toHaveBeenCalledTimes(2);
	});

	it('stops once the dialog is closed', async () => {
		room.mockResolvedValue({ photo: 'full', text: 'full' });
		await scanJobs.refresh();
		dialog.open = false;
		await vi.advanceTimersByTimeAsync(15_000);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(room).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});
