import type { ScanJob } from '#lib/api/scan.js';
import type { InputNotice } from '#lib/components/refine/RefineInput.svelte';
import type { RefineSent } from './refine.svelte';

/** The open recipe editor, as a refine's way back finds it. */
type RefineEditor = {
	/** The saved recipe it edits; absent for a new one. */
	recipeId?: string;
	/** The refine jobs it started: a new recipe's way back. */
	jobs: Set<string>;
	/** Opens the job in place: the wait, the review, or the input back. */
	open(job: ScanJob): void;
};

/**
 * Whether the refine dialog is open, and the editor that
 * registered while it is on the screen. `openScan` opens a refine in
 * place only in the editor it belongs to; the capsule hides while the
 * dialog shows its own job. `pending` is a saved draft's input whose start
 * failed: the saved recipe's editor opens the dialog on it with its card.
 * `held` is the job whose review the open editor holds: the editor's rail
 * and marker lead back to it, so the capsule does not.
 */
export const refineDialog = $state<{
	open: boolean;
	editor: RefineEditor | null;
	pending: { recipeId: string; sent: RefineSent; notice: InputNotice } | null;
	held: string | null;
}>({ open: false, editor: null, pending: null, held: null });

/** The id every refine toast shares: the capsule closes it when its state changes. */
export const REFINE_TOAST = 'refine';

/**
 * Whether the capsule's job (`id:state`, empty without one) moved on from
 * `last`, so a refine toast about it gives way: never on the capsule's first
 * sight of a job, which on a fresh page is the job the toast just named.
 */
export const capsuleMoved = (last: string, now: string) =>
	last !== '' && now !== '' && now !== last;
