import type { ScanMode } from '#lib/api/scan.js';
import type { AiModelName, Settings } from '#lib/api/settings.js';
import { load, save } from '#lib/storage.js';
import { galleryFile, PhotoError, prepare } from './photo.js';
import { isWhole, type Region } from './region.js';
import { m } from '#lib/paraglide/messages.js';
import { moveItem } from '#lib/sortable/order.js';
import { rules } from '#lib/validation/fields.js';

/** At most this many pages go into one scan: the service's limit. */
export const MAX_PAGES = rules.scan.maxPages;

export type ScanPage = {
	id: string;
	/** The downscaled JPEG that goes to OCR and the AI. */
	prepared: Blob;
	/** Its size in pixels and its width over its height, read once. */
	width: number;
	height: number;
	ratio: number;
	/** An object URL of `prepared`, for the tile. */
	preview: string;
	gallery: File;
	/** The part OCR and the AI read; null for the whole page. The gallery keeps the whole photo. */
	region: Region | null;
};

let next = 0;

/** The pages of one scan, in order; the first becomes the cover. */
export class ScanPages {
	pages = $state<ScanPage[]>([]);
	/** Files still being prepared; the tray shows a tile for each. */
	pending = $state(0);
	/** Why the last files were not all taken (or a failed take-over), said in place of the lead. */
	error = $state<string | null>(null);
	/** Bumped by `clear`: a photo still being prepared then belongs to an older scan. */
	#generation = 0;

	/**
	 * Prepares the files one after another (a phone holds one decoded photo
	 * at a time) and adds those that fit under `MAX_PAGES`; a file that fails
	 * (the browser cannot read or scale it) counts as refused, and the rest
	 * go on; `error` names the refused files and those past `MAX_PAGES`. A
	 * `clear` meanwhile drops whatever is still being prepared.
	 */
	async add(files: File[]): Promise<void> {
		this.error = null;
		const generation = this.#generation;
		const taken = files.slice(0, Math.max(0, MAX_PAGES - this.pages.length - this.pending));
		let refused = 0;
		this.pending += taken.length;
		for (const file of taken) {
			if (generation !== this.#generation) break;
			try {
				const { upload, ...size } = await prepare(file);
				if (generation !== this.#generation) break;
				this.pages.push({
					// Not `crypto.randomUUID`: it is missing over plain http on a home network.
					id: `page-${++next}`,
					prepared: upload,
					...size,
					preview: URL.createObjectURL(upload),
					gallery: galleryFile(file, upload),
					region: null
				});
			} catch (error) {
				if (!(error instanceof PhotoError)) console.error('scan page', error);
				refused++;
			} finally {
				// The files of an older scan no longer count: `clear` reset them.
				if (generation === this.#generation) this.pending--;
			}
		}
		if (generation !== this.#generation) return;
		const leftOut = files.length - taken.length;
		const said = [
			refused === 1 ? m.scan_refused_one() : refused ? m.scan_refused({ count: refused }) : '',
			leftOut ? m.scan_too_many({ count: MAX_PAGES }) : ''
		].filter(Boolean);
		this.error = said.length ? said.join(' ') : null;
	}

	/** Sets the part of the page that is read; the whole page clears it. */
	frame(id: string, region: Region | null): void {
		const page = this.pages.find((p) => p.id === id);
		if (page) page.region = isWhole(region) ? null : region;
	}

	/** Moves the page at `from` to `to`: the reading order, and the first is the cover. */
	move(from: number, to: number): void {
		this.pages = moveItem(this.pages, from, to);
	}

	remove(id: string): void {
		const page = this.pages.find((p) => p.id === id);
		if (!page) return;
		URL.revokeObjectURL(page.preview);
		this.pages = this.pages.filter((p) => p !== page);
	}

	clear(): void {
		this.#generation++;
		for (const page of this.pages) URL.revokeObjectURL(page.preview);
		this.pages = [];
		this.pending = 0;
		this.error = null;
	}
}

/** A file input's change handler: hands its files on and empties it, so the same photo can be picked again after a remove. */
export function takeFiles(onfiles: (files: File[]) => void) {
	return (event: Event & { currentTarget: HTMLInputElement }) => {
		const input = event.currentTarget;
		const files = [...(input.files ?? [])];
		input.value = '';
		if (files.length) onfiles(files);
	};
}

const MODE_KEY = 'rezepte.scan-mode';

/** The model that serves a mode, as the service names it (text falls back there). */
export function modelFor(ai: Settings['ai'], mode: ScanMode): AiModelName | null {
	return mode === 'photo' ? ai.image : ai.text;
}

/** The modes some model serves, photo first. */
export function availableModes(ai: Settings['ai']): ScanMode[] {
	return (['photo', 'text'] as const).filter((mode) => modelFor(ai, mode));
}

/** The member's last choice on this device if it is still served, else photo, else text; null without AI. */
export function defaultMode(ai: Settings['ai']): ScanMode | null {
	const modes = availableModes(ai);
	const last = load(MODE_KEY);
	return modes.find((mode) => mode === last) ?? modes[0] ?? null;
}

export function rememberMode(mode: ScanMode): void {
	save(MODE_KEY, mode);
}

const KEEP_LANGUAGE_KEY = 'rezepte.scan-keep-language';

/** Whether a scan keeps its source's language: the member's last choice on this device, else off. */
export const keepLanguage = $state({ on: load(KEEP_LANGUAGE_KEY) === 'true' });

export function rememberKeepLanguage(on: boolean): void {
	keepLanguage.on = on;
	save(KEEP_LANGUAGE_KEY, on ? 'true' : null);
}
