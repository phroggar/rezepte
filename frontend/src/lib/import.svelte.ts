import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { toast } from 'svelte-sonner';
import { ApiError, isSignedOut } from '#lib/api/client.js';
import { getRecipe } from '#lib/api/recipes.js';
import type { ScanJob, ScanMode } from '#lib/api/scan.js';
import { m } from '#lib/paraglide/messages.js';
import { refineDialog } from '#lib/recipe/refine-dialog.svelte.js';
import { scanJobs } from '#lib/scan/jobs.svelte.js';
import type { ScanPage } from '#lib/scan/pages.svelte.js';

/** Whether the import dialog (desktop) or sheet (phone) is open; set from
 * the top bar, the empty overview, the phone's New sheet and the palette.
 * A `prefill` is put into the field, ready to read (see `openImport`);
 * `side` is the switch at its top, kept while the dialog stays open;
 * `layout` is what the form shows, set by `ImportForm` alone: the scan
 * screen (`scanning`) and the scan's pages (`collecting`) want a wide dialog;
 * `resume` is a background scan to show on it (see `openScan`); `pages`
 * are photos to scan at once (see `scanPages`). */
export const importDialog = $state<{
	open: boolean;
	prefill: string;
	side: 'text' | 'photo';
	layout: 'form' | 'scanning' | 'collecting';
	resume: ScanJob | null;
	pages: { pages: ScanPage[]; mode: ScanMode } | null;
}>({
	open: false,
	prefill: '',
	side: 'text',
	layout: 'form',
	resume: null,
	pages: null
});

/**
 * Opens a background AI job: the capsule's tap, the push's link and the
 * import dialog's busy card. A scan opens on the scan screen. A refine
 * opens in its editor: in place when that editor is open (the recipe it
 * edits, or for a new recipe a job it started), else by navigating to it
 * with `?refine=<id>`, which the editor reads.
 */
export async function openScan(job: ScanJob): Promise<void> {
	if (!job.refine) {
		importDialog.resume = job;
		// A scan of the member's own text belongs to the text side.
		importDialog.side = job.text ? 'text' : 'photo';
		importDialog.open = true;
		return;
	}
	importDialog.open = false;
	const { recipeId } = job.refine;
	const editor = refineDialog.editor;
	if (editor && ((recipeId && editor.recipeId === recipeId) || editor.jobs.has(job.id)))
		return editor.open(job);
	const query = `?refine=${encodeURIComponent(job.id)}`;
	if (!recipeId) return goto(`${resolve('/recipes/new')}${query}`);
	let slug: string;
	try {
		({ slug } = await getRecipe(recipeId));
	} catch (error) {
		if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
			// Deleted, or no longer this member's to edit: the proposals are for nobody.
			toast(m.scan_capsule_refine_gone());
			void scanJobs.discard(job.id);
		} else if (!isSignedOut(error)) toast.error(m.error_failed_text());
		return;
	}
	await goto(`${resolve('/recipes/[slug]/edit', { slug })}${query}`);
}

/** Opens the dialog on `side`; a `prefill` waits in the field for the read button. */
export function openImport(prefill = '', side: 'text' | 'photo' = 'text'): void {
	importDialog.prefill = prefill;
	importDialog.side = side;
	importDialog.open = true;
}

/**
 * Opens the dialog's photo side with `pages`, which it then owns, and scans
 * them in `mode` as its own Scan button would. A refine's photos of
 * another recipe go this way, offered only while their room is free.
 */
export function scanPages(pages: ScanPage[], mode: ScanMode): void {
	importDialog.pages = { pages, mode };
	importDialog.side = 'photo';
	importDialog.open = true;
}
