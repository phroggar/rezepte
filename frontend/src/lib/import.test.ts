import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Recipe } from '#lib/api/recipes.js';
import type { ScanJob } from '#lib/api/scan.js';

const goto = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$app/paths', () => ({
	resolve: (path: string, params: Record<string, string> = {}) =>
		path.replace(/\[(\w+)\]/g, (_, k: string) => params[k])
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));
const getRecipe = vi.hoisted(() => vi.fn<(id: string) => Promise<Recipe>>());
vi.mock('#lib/api/recipes.js', () => ({ getRecipe }));
const discard = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('#lib/scan/jobs.svelte.js', () => ({ scanJobs: { discard } }));

const { ApiError } = await import('#lib/api/client.js');
const { importDialog, openScan } = await import('./import.svelte');
const { refineDialog } = await import('#lib/recipe/refine-dialog.svelte.js');

const scan = { id: 's1', state: 'done', title: 'Kuchen', photos: 1 } as ScanJob;
const refine = (over: Partial<ScanJob> = {}, recipeId: string | null = 'r1'): ScanJob =>
	({
		id: 'j1',
		state: 'done',
		title: 'Rouladen',
		photos: 0,
		refine: { recipeId: recipeId ?? undefined, note: '' },
		...over
	}) as ScanJob;
const editor = (recipeId?: string, jobs: string[] = []) => ({
	recipeId,
	jobs: new Set(jobs),
	open: vi.fn()
});

describe('openScan dispatch', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		importDialog.open = false;
		importDialog.resume = null;
		refineDialog.editor = null;
		getRecipe.mockResolvedValue({ id: 'r1', slug: 'rouladen' } as Recipe);
	});

	it('a scan opens the import', async () => {
		await openScan(scan);
		expect(importDialog.open).toBe(true);
		expect(importDialog.resume).toBe(scan);
		expect(importDialog.side).toBe('photo');
		expect(goto).not.toHaveBeenCalled();
	});

	it('a refine with its editor open opens there in place', async () => {
		refineDialog.editor = editor('r1');
		const job = refine();
		await openScan(job);
		expect(refineDialog.editor.open).toHaveBeenCalledWith(job);
		expect(goto).not.toHaveBeenCalled();
		expect(importDialog.open).toBe(false);
	});

	it('a refine for another recipe while an editor is open navigates instead', async () => {
		refineDialog.editor = editor('r2');
		await openScan(refine());
		expect(refineDialog.editor.open).not.toHaveBeenCalled();
		expect(goto).toHaveBeenCalledWith('/recipes/rouladen/edit?refine=j1');
	});

	it("a new recipe's job matches by the job id its editor started", async () => {
		refineDialog.editor = editor(undefined, ['j1']);
		const job = refine({}, null);
		await openScan(job);
		expect(refineDialog.editor.open).toHaveBeenCalledWith(job);
		// Another blank new recipe is not the one that sent it.
		refineDialog.editor = editor(undefined, ['j9']);
		await openScan(job);
		expect(refineDialog.editor.open).not.toHaveBeenCalled();
		expect(goto).toHaveBeenCalledWith('/recipes/new?refine=j1');
	});

	it('a refine with recipeId navigates to the edit URL', async () => {
		importDialog.open = true;
		await openScan(refine());
		expect(getRecipe).toHaveBeenCalledWith('r1');
		expect(goto).toHaveBeenCalledWith('/recipes/rouladen/edit?refine=j1');
		// The import dialog's busy card leads here too: it gives way.
		expect(importDialog.open).toBe(false);
	});

	it.each([404, 403])('a recipe answering %i toasts and discards', async (status) => {
		getRecipe.mockRejectedValue(new ApiError(status, {}));
		await openScan(refine());
		expect(toast).toHaveBeenCalledOnce();
		expect(discard).toHaveBeenCalledWith('j1');
		expect(goto).not.toHaveBeenCalled();
	});

	it('a refine without recipeId navigates to new', async () => {
		await openScan(refine({}, null));
		expect(getRecipe).not.toHaveBeenCalled();
		expect(goto).toHaveBeenCalledWith('/recipes/new?refine=j1');
	});

	it('a failed refine also routes to the editor', async () => {
		await openScan(refine({ state: 'failed', reason: 'timeout' }));
		expect(goto).toHaveBeenCalledWith('/recipes/rouladen/edit?refine=j1');
		expect(importDialog.resume).toBeNull();
	});
});
