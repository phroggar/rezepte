import type { Settings } from '#lib/api/settings.js';
import { load, save } from '#lib/storage.js';
import { galleryFile, PhotoError, prepare } from './photo.js';
import { isWhole, type Region } from './region.js';
import { moveItem } from '#lib/sortable/order.js';

/** At most this many pages go into one scan. */
export const MAX_PAGES = 4;

export type ScanPage = {
	id: string;
	/** The downscaled JPEG that goes to OCR and the AI. */
	prepared: Blob;
	/** Its width over its height. */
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
	/** Bumped by `clear`: a photo still being prepared then belongs to an older scan. */
	#generation = 0;

	/**
	 * Prepares the files one after another (a phone holds one decoded photo
	 * at a time) and adds those that fit under `MAX_PAGES`; a file that fails
	 * (the browser cannot read or scale it) counts as refused, and the rest
	 * go on. A `clear` meanwhile drops whatever is still being prepared.
	 */
	async add(files: File[]): Promise<{ refused: number }> {
		const generation = this.#generation;
		const taken = files.slice(0, Math.max(0, MAX_PAGES - this.pages.length - this.pending));
		let refused = 0;
		this.pending += taken.length;
		for (const file of taken) {
			if (generation !== this.#generation) break;
			try {
				const { upload, ratio } = await prepare(file);
				if (generation !== this.#generation) break;
				this.pages.push({
					// Not `crypto.randomUUID`: it is missing over plain http on a home network.
					id: `page-${++next}`,
					prepared: upload,
					ratio,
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
		return { refused: generation === this.#generation ? refused : 0 };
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
	}
}

/** What goes to the AI: the photos, or only the text recognized on the device. */
/** A file input's change handler: hands its files on and empties it, so the same photo can be picked again after a remove. */
export function takeFiles(onfiles: (files: File[]) => void) {
	return (event: Event & { currentTarget: HTMLInputElement }) => {
		const input = event.currentTarget;
		const files = [...(input.files ?? [])];
		input.value = '';
		if (files.length) onfiles(files);
	};
}

export type ScanMode = 'photo' | 'text';
export type AiModel = { name: string; local: boolean };

const MODE_KEY = 'rezepte.scan-mode';

/**
 * The model that serves a mode: the image model reads photos, and text too
 * when no text model is set.
 */
export function modelFor(ai: Settings['ai'], mode: ScanMode): AiModel | null {
	return mode === 'photo' ? ai.image : (ai.text ?? ai.image);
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
