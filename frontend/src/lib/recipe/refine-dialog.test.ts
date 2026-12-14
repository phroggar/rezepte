import { describe, expect, it } from 'vitest';
import { capsuleMoved } from './refine-dialog.svelte';

describe('capsuleMoved', () => {
	it('keeps the toast on the first sight of a job, as on a fresh page', () => {
		expect(capsuleMoved('', 'refine-1:done')).toBe(false);
	});

	it('closes it once the job shows its next state, or another job shows', () => {
		expect(capsuleMoved('refine-1:running', 'refine-1:done')).toBe(true);
		expect(capsuleMoved('refine-1:done', 'refine-2:running')).toBe(true);
	});

	it('keeps it while the state stays, and once no job shows', () => {
		expect(capsuleMoved('refine-1:done', 'refine-1:done')).toBe(false);
		expect(capsuleMoved('refine-1:done', '')).toBe(false);
	});
});
