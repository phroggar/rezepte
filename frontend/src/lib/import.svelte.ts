import type { ScanJob } from '#lib/api/scan.js';

/** Whether the import dialog (desktop) or sheet (phone) is open; set from
 * the top bar, the empty overview, the phone's New sheet and the palette.
 * A `prefill` is put into the field, ready to read (see `openImport`);
 * `side` is the switch at its top, kept while the dialog stays open;
 * `layout` is what the form shows, set by `ImportForm` alone: the scan
 * screen (`scanning`) and the scan's pages (`collecting`) want a wide dialog;
 * `resume` is a background scan to show on it (see `openScan`). */
export const importDialog = $state<{
	open: boolean;
	prefill: string;
	side: 'text' | 'photo';
	layout: 'form' | 'scanning' | 'collecting';
	resume: ScanJob | null;
}>({
	open: false,
	prefill: '',
	side: 'text',
	layout: 'form',
	resume: null
});

/** Opens the scan screen on a background scan: the capsule's tap and the push's link. */
export function openScan(job: ScanJob): void {
	importDialog.resume = job;
	// A scan of the member's own text belongs to the text side.
	importDialog.side = job.text ? 'text' : 'photo';
	importDialog.open = true;
}

/** Opens the dialog on `side`; a `prefill` waits in the field for the read button. */
export function openImport(prefill = '', side: 'text' | 'photo' = 'text'): void {
	importDialog.prefill = prefill;
	importDialog.side = side;
	importDialog.open = true;
}
