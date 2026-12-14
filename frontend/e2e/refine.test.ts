import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Recipe } from '../src/lib/api/recipes';
import type { RefineAnswer } from '../src/lib/api/refine';
import {
	createRecipe,
	footGaps,
	frames,
	haloRoom,
	isPhone,
	login,
	OCR,
	selectInStep,
	tinyPng,
	uniqueToken,
	uploadImage
} from './helpers';
import {
	createRecipeFromFixture,
	emptyAnswer,
	failedStream,
	openRefine,
	previewsFor,
	refineDialog,
	resultOf,
	answerFor,
	sendNote,
	sse,
	stubRefine,
	toReview
} from './refine-helpers';
import { aiHints, dialog, gemma, noOverflow, qwen, stubAi } from './scan-helpers';

// Refining the recipe open in the editor with the AI: the entries, the
// input, the wait and the way back, the review and the apply. The model is
// stubbed at the scan-job endpoints with the service's own answers.

test.beforeEach(async ({ page }) => {
	await login(page);
	await stubAi(page, { text: qwen, image: gemma });
});
// stubAi awaits route.fetch(): one still running would fail the teardown.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const field = (page: Page) =>
	refineDialog(page).getByRole('textbox', { name: 'Note', exact: true });

async function editFixture(page: Page) {
	const recipe = await createRecipeFromFixture(page);
	await page.goto(`/recipes/${recipe.slug}/edit`);
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(recipe.title);
	return recipe;
}

/** Links "Mix" in step 1 to the recipe's first photo, queued or saved. */
async function linkFirstWord(page: Page) {
	const step = page.getByRole('textbox', { name: 'Step 1', exact: true });
	await step.focus();
	await selectInStep(step, 'Mix', 'caret');
	await page.getByRole('button', { name: 'Link photo', exact: true }).click();
	await page.getByRole('button', { name: '1 / 1', exact: true }).click();
	await page.getByRole('button', { name: 'Link photo 1', exact: true }).click();
	await expect(step.locator('.photo-link')).toHaveCount(1);
}

/** A new recipe typed by hand, saveable but for its title. */
async function newUntitled(page: Page) {
	await page.goto('/recipes/new');
	await page.getByRole('textbox', { name: 'Ingredient', exact: true }).fill('Flour');
	await page.getByRole('textbox', { name: 'Step 1', exact: true }).click();
	await page.keyboard.type('Mix everything.');
}

test('entry in the phone bar and the top bar opens the dialog, the field focused by mouse', async ({
	page
}) => {
	await stubRefine(page);
	await editFixture(page);
	if (isPhone(test.info())) {
		// Beside the save check, with the AI's sparkle.
		const bar = page.locator('[data-editor-bar]');
		await expect(bar.getByRole('button', { name: 'Refine – ask for suggestions' })).toBeVisible();
	}
	await openRefine(page);
	// A touch screen's keyboard would cover the sheet: the dialog takes the focus, a tap the field.
	if (desktop()) await expect(field(page)).toBeFocused();
	else {
		await expect(refineDialog(page)).toBeFocused();
		await expect(field(page)).not.toBeFocused();
	}
	// The lead stays on opening: it folds only for a keyboard, which a touch on the field brings.
	await expect(
		refineDialog(page).getByText(/^Write, say or photograph what is missing/)
	).toBeVisible();
});

test('an untitled new recipe may refine', { tag: '@desktop-only' }, async ({ page }) => {
	const seen = await stubRefine(page);
	await newUntitled(page);
	await openRefine(page);
	// No title problem holds it back, nor shows.
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).not.toHaveAttribute(
		'aria-invalid',
		'true'
	);
	await sendNote(page);
	await expect.poll(() => seen.starts.length).toBe(1);
	expect(seen.starts[0].recipe.title).toBe('');
	expect(seen.starts[0].recipeId).toBeUndefined();
	expect(seen.starts[0]).toMatchObject({ mode: 'text', note: 'Six rolls, please.' });
});

test(
	'an empty new recipe refines, with no title and no ingredient',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const seen = await stubRefine(page);
		await page.goto('/recipes/new');
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.starts.length).toBe(1);
		expect(seen.starts[0].recipe).toMatchObject({
			title: '',
			ingredientGroups: [{ ingredients: [] }]
		});
	}
);

/** A page handed to the window as a browser hands a drop or a paste; whether the page took it. */
function hand(page: Page, how: 'drop' | 'paste') {
	const bytes = [...tinyPng([40, 120, 200])];
	return page.evaluate(
		({ bytes, how }) => {
			const data = new DataTransfer();
			data.items.add(new File([new Uint8Array(bytes)], 'page.png', { type: 'image/png' }));
			if (how === 'paste') {
				const paste = new ClipboardEvent('paste', { clipboardData: data, cancelable: true });
				window.dispatchEvent(paste);
				return paste.defaultPrevented;
			}
			const over = new DragEvent('dragover', { dataTransfer: data, cancelable: true });
			const drop = new DragEvent('drop', { dataTransfer: data, cancelable: true });
			window.dispatchEvent(over);
			window.dispatchEvent(drop);
			return over.defaultPrevented && drop.defaultPrevented;
		},
		{ bytes, how }
	);
}

test(
	'an image dropped on the photo side becomes a page',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await stubRefine(page);
		await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		// Taken, so the browser never opens the photo in the tab.
		await test.step('dropped', async () => {
			expect(await hand(page, 'drop')).toBe(true);
			await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
			await expect(d.getByRole('textbox', { name: 'Note (optional)' })).toBeVisible();
		});
		await test.step('pasted', async () => {
			expect(await hand(page, 'paste')).toBe(true);
			await expect(d.getByRole('button', { name: 'Remove page 2' })).toBeVisible();
		});
		await expect(d.getByRole('button', { name: /^Remove page \d+$/ })).toHaveCount(2);
	}
);

test(
	'servings 0 blocks refining with Save’s message',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const seen = await stubRefine(page);
		await editFixture(page);
		const servings = page.getByRole('textbox', { name: 'Servings', exact: true });
		await servings.fill('0');
		await page.getByRole('button', { name: 'Refine – ask for suggestions', exact: true }).click();
		await expect(servings).toHaveAttribute('aria-invalid', 'true');
		await expect(page.locator('#editor-servings-error')).toBeVisible();
		await expect(refineDialog(page)).toBeHidden();
		expect(seen.starts).toEqual([]);
	}
);

test(
	'closed and reopened, the input is still there',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await stubRefine(page);
		await editFixture(page);
		await openRefine(page);
		await field(page).fill('Six rolls.');
		await page.keyboard.press('Escape');
		await expect(refineDialog(page)).toBeHidden();
		await openRefine(page);
		await expect(field(page)).toHaveValue('Six rolls.');
	}
);

test(
	'a draft with photos saves first, then the edit page shows the wait',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const seen = await stubRefine(page);
		await newUntitled(page);
		await page
			.getByRole('textbox', { name: 'Title', exact: true })
			.fill(`Drafted ${uniqueToken()}`);
		await page
			.getByLabel('Choose photos')
			.setInputFiles([{ name: 'one.png', mimeType: 'image/png', buffer: tinyPng([200, 120, 40]) }]);
		// A step linked to the queued photo: the refine must name the saved image, never its tile key.
		await linkFirstWord(page);
		await openRefine(page);
		await field(page).fill('Six rolls.');
		await expect(refineDialog(page)).toContainText('The draft is saved first');
		// The start held: between the save and the saved recipe's editor the page takes nothing.
		let release!: () => void;
		const gate = new Promise<void>((done) => (release = done));
		await page.route('**/api/v1/recipe-drafts/refine', async (route) => {
			await gate;
			await route.fallback();
		});
		const created = page.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/recipes')
		);
		await refineDialog(page).getByRole('button', { name: 'Save and refine' }).click();
		const recipe = (await (await created).json()) as Recipe;
		await expect(
			page
				.locator('[inert]')
				.filter({ has: page.getByRole('textbox', { name: 'Title', exact: true }) })
		).toHaveCount(1);
		await expect(page).toHaveURL('/recipes/new');
		release();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}/edit`);
		await expect.poll(() => seen.starts.length).toBe(1);
		expect(seen.starts[0].recipeId).toBe(recipe.id);
		expect(seen.starts[0].note).toBe('Six rolls.');
		const stored = (await (
			await page.request.get(`/api/v1/recipes/${recipe.id}`)
		).json()) as Recipe;
		expect(seen.starts[0].recipe.steps[0].photos).toEqual([
			{ phrase: 'Mix', imageId: stored.images[0].id }
		]);
	}
);

test(
	'a draft whose start is refused after its save gives the note and photos back on its editor',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await stubRefine(page);
		await page.route('**/api/v1/recipe-drafts/refine', (route) =>
			route.fulfill({ status: 429, json: { errors: [{ code: 'rate_limited' }] } })
		);
		await newUntitled(page);
		await page
			.getByRole('textbox', { name: 'Title', exact: true })
			.fill(`Refused ${uniqueToken()}`);
		await page
			.getByLabel('Choose photos')
			.setInputFiles([{ name: 'one.png', mimeType: 'image/png', buffer: tinyPng([200, 120, 40]) }]);
		await openRefine(page);
		const dialog = refineDialog(page);
		await dialog.getByText('Photo', { exact: true }).click();
		await dialog
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		const note = dialog.getByRole('textbox', { name: 'Note (optional)' });
		await note.fill('Six rolls.');
		await expect(dialog.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
		const created = page.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/recipes')
		);
		await dialog.getByRole('button', { name: 'Save and refine' }).click();
		const recipe = (await (await created).json()) as Recipe;
		await expect(page).toHaveURL(`/recipes/${recipe.slug}/edit`);
		await expect(dialog).toBeVisible();
		await expect(dialog.locator('[data-refine-busy]')).toBeVisible();
		await expect(note).toHaveValue('Six rolls.');
		await expect(dialog.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Remove page 2' })).toHaveCount(0);
	}
);

test(
	'a draft with photos and no title shows Save’s error and starts no job',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const seen = await stubRefine(page);
		await newUntitled(page);
		await page
			.getByLabel('Choose photos')
			.setInputFiles([{ name: 'one.png', mimeType: 'image/png', buffer: tinyPng([200, 120, 40]) }]);
		await openRefine(page);
		await field(page).fill('Six rolls.');
		await refineDialog(page).getByRole('button', { name: 'Save and refine' }).click();
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveAttribute(
			'aria-invalid',
			'true'
		);
		await expect(page).toHaveURL('/recipes/new');
		expect(seen.starts).toEqual([]);
		// The note waits in the dialog.
		await openRefine(page);
		await expect(field(page)).toHaveValue('Six rolls.');
	}
);

test(
	'busy against a running scan shows the busy card',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const seen = await stubRefine(page, () => 'hold', [
			{
				id: 'scan-1',
				state: 'running',
				title: 'Apfelkuchen',
				startedAt: new Date().toISOString(),
				finishedAt: null,
				reason: null,
				photos: 1,
				mode: 'text',
				model: qwen,
				regions: [null]
			}
		]);
		await editFixture(page);
		await openRefine(page);
		const card = refineDialog(page).locator('[data-refine-busy]');
		await expect(card).toContainText('The AI is busy right now');
		await expect(card).toContainText('It is still writing another recipe');
		await field(page).fill('Six rolls.');
		await expect(
			refineDialog(page).getByRole('button', { name: 'Get suggestions' })
		).toBeDisabled();
		expect(seen.starts).toEqual([]);
	}
);

test(
	"another member's scan turns the open dialog busy and free again, without a reload",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const seen = await stubRefine(page);
		await editFixture(page);
		await openRefine(page);
		await field(page).fill('Six rolls.');
		const send = refineDialog(page).getByRole('button', { name: 'Get suggestions' });
		const card = refineDialog(page).locator('[data-refine-busy]');
		await expect(send).toBeEnabled();
		// The scans stream says the model is full, then free again.
		seen.room = { photo: 'full', text: 'full' };
		seen.push();
		await expect(card).toContainText('Once it is free, you can send.');
		await expect(send).toBeDisabled();
		seen.room = { photo: 'free', text: 'free' };
		seen.push();
		await expect(card).toHaveCount(0);
		await expect(send).toBeEnabled();
	}
);

// ---- The wait, the background and the way back ----

/** A stub whose watches hold until `answer(id)` is set: then they answer it. */
async function stubAnswers(page: Page) {
	const answers = new Map<string, string>();
	const seen = await stubRefine(page, (id) => answers.get(id) ?? 'hold');
	/** Sets the job's answer, marks it done, and answers a watch held open. */
	const finish = async (body: string, id = 'refine-1') => {
		answers.set(id, body);
		const job = seen.jobs.find((j) => j.id === id);
		if (job) {
			job.state = body.includes('event: error') ? 'failed' : 'done';
			job.finishedAt = new Date().toISOString();
		}
		seen.push();
		for (const held of seen.held.splice(0))
			await held.fulfill({ contentType: 'text/event-stream', body }).catch(() => {});
	};
	return { seen, finish };
}

/**
 * A request the page sends now, answered by the stub: a DELETE the page sent
 * before it has been counted by the time it resolves.
 */
const flushed = (page: Page) =>
	page.evaluate(() => fetch('/api/v1/recipe-drafts/scans').then(() => undefined));

const capsule = (page: Page) => page.locator('[data-scan-capsule]');
const review = (page: Page) => page.getByRole('dialog', { name: 'Review suggestions' });

/** The window gets the focus back: the capsule reads the jobs again. */
const refocus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

test(
	'happy path in the open dialog reaches the review',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page, 'Six rolls and parsley.');
		const d = refineDialog(page);
		// The scan's stage: the note is the sheet the AI's reading light passes over.
		await expect(d.locator('[data-sheet]')).toHaveText('Six rolls and parsley.');
		// On a computer the card heads its status; the phone's card is the recipe alone.
		await expect(d).toContainText('Reading recipe and note …');
		// On a computer the note's halo fades out before the dialog clips it, as in the scan.
		await expect.poll(() => haloRoom(d.locator('.ai-glow').first())).toBeGreaterThanOrEqual(34);
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe));
		await toReview(page);
		// The wait's buttons went: the focus moves to the review's title.
		await expect(page.locator('#refine-review-title')).toBeFocused();
	}
);

test(
	"the AI's clock counts from the job's start and holds the job's own time once done",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// Moved with setSystemTime only: a jump that fires timers trips the stream's stall timer.
		await page.clock.install();
		const { seen } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page, 'Six rolls and parsley.');
		const d = refineDialog(page);
		await expect.poll(() => seen.held.length).toBe(1);
		const clock = d.locator('[data-ai-clock] > [aria-hidden="true"]').filter({ visible: true });
		const started = Date.parse(seen.jobs[0].startedAt);
		await page.clock.setSystemTime(started + 52_000);
		await expect(clock).toHaveText(/^(0:5[2-9]|1:\d\d)$/);
		// The job took 0:13 on the service, whenever the screen learns of it.
		Object.assign(seen.jobs[0], {
			state: 'done',
			finishedAt: new Date(started + 13_000).toISOString()
		});
		seen.push();
		for (const held of seen.held.splice(0))
			await held.fulfill({
				contentType: 'text/event-stream',
				body: answerFor(sse('happy'), recipe)
			});
		await expect(d.getByRole('button', { name: 'Review suggestions', exact: true })).toBeVisible();
		await expect(clock).toHaveText('in 0:13');
		// Five minutes on, and the clock's ticks fired: it still holds the job's time.
		await page.clock.setSystemTime(started + 300_000);
		await page.clock.runFor(2000);
		await expect(clock).toHaveText('in 0:13');
	}
);

test('the answer streams into the wait, which stays on its step until Review suggestions', async ({
	page
}) => {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	await sendNote(page, 'Six rolls and parsley.');
	const d = refineDialog(page);
	await expect.poll(() => seen.held.length).toBe(1);
	// The service's previews alone: the watch ends without its final event and is watched again.
	const previews = previewsFor(sse('happy'), recipe);
	for (const held of seen.held.splice(0))
		await held.fulfill({ contentType: 'text/event-stream', body: previews });
	// The recipe as the answer so far changes it, in the review's marks.
	const card = d.locator('[data-scan-result]');
	await expect(card.locator('[data-marked="change"]').first()).toContainText('3 EL Senf');
	await expect(card.locator('[data-marked="remove"]')).toContainText('2 Gewürzgurken');
	await expect(
		card.locator('[data-marked="add"]', { hasText: 'Speck und Gurken in Streifen schneiden.' })
	).toHaveCount(1);
	// The note's words, as the import counts its text, then the changes by kind.
	const tally = d.locator('[data-tally]').first();
	await expect(tally).toContainText('Words');
	await expect(tally).toContainText('4');
	await expect(tally).toContainText('New');
	await expect(tally).toContainText('Changed');
	await expect(tally).toContainText('Removed');
	await expect(review(page)).toBeHidden();
	await finish(answerFor(sse('happy'), recipe));
	// Done, it stays on the step with the finished recipe, the way on focused.
	const go = d.getByRole('button', { name: 'Review suggestions', exact: true });
	await expect(go).toBeFocused();
	await expect(d.getByRole('button', { name: 'Back to your input' })).toBeVisible();
	await expect(card.locator('[data-marked="remove"]')).toContainText('2 Gewürzgurken');
	await expect(review(page)).toBeHidden();
	await go.click();
	await expect(review(page)).toBeVisible();
	await expect(page.locator('#refine-review-title')).toBeFocused();
});

test('the dialog keeps its place from the done step to the review', async ({ page, isMobile }) => {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	await sendNote(page, 'Six rolls and parsley.');
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(answerFor(sse('happy'), recipe));
	// Centered on the computer, as every dialog, so it grows from the middle;
	// a phone's sheet keeps its foot on the screen's.
	const off = async () => {
		const box = (await refineDialog(page).boundingBox())!;
		const height = page.viewportSize()!.height;
		return Math.abs(isMobile ? height - box.y - box.height : box.y + box.height / 2 - height / 2);
	};
	const go = refineDialog(page).getByRole('button', { name: 'Review suggestions', exact: true });
	await expect(go).toBeFocused();
	await expect.poll(off).toBeLessThan(3);
	await go.click();
	await expect(review(page)).toBeVisible();
	await expect.poll(off).toBeLessThan(3);
});

test('a finished answer goes back to the input with its note, the job gone', async ({ page }) => {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	await sendNote(page, 'Six rolls and parsley.');
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(answerFor(sse('happy'), recipe));
	await refineDialog(page).getByRole('button', { name: 'Back to your input' }).click();
	await expect(field(page)).toHaveValue('Six rolls and parsley.');
	await expect.poll(() => seen.deletes).toEqual(['refine-1']);
});

test(
	'a photo send and its way back leave the typed note alone',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await stubAnswers(page);
		await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await field(page).fill('Six rolls.');
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await d.getByRole('button', { name: 'Cancel', exact: true }).click();
		// The photos come back, and the note typed on the other side is still there.
		await expect(d.locator('img[src^="blob:"]').first()).toBeVisible();
		await d.getByRole('button', { name: 'Back to the photo choice' }).click();
		await d.getByText('Text', { exact: true }).click();
		await expect(field(page)).toHaveValue('Six rolls.');
	}
);

test(
	'close the dialog, the capsule runs, then done, tap opens the review',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await refineDialog(page).getByRole('button', { name: 'Let it run' }).click();
		await expect(refineDialog(page)).toBeHidden();
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'running');
		await finish(answerFor(sse('happy'), recipe));
		await refocus(page);
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'done');
		// The editor's Refine says the suggestions wait, as a kept review does.
		await expect(page.getByRole('button', { name: 'Refine – suggestions open' })).toBeVisible();
		await capsule(page).getByRole('button').click();
		await toReview(page);
		await flushed(page);
		expect(seen.deletes).toEqual([]);
	}
);

test(
	'a long note without spaces wraps inside the field',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await stubRefine(page);
		await editFixture(page);
		await openRefine(page);
		await field(page).fill(`https://example.com/${'a'.repeat(200)}`);
		await expect
			.poll(() => field(page).evaluate((el) => el.scrollWidth <= el.clientWidth))
			.toBe(true);
	}
);

test(
	'a refine failed in the background names the failure and its reason',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await refineDialog(page).getByRole('button', { name: 'Let it run' }).click();
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'running');
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
		seen.jobs[0].reason = 'timeout';
		await finish(failedStream('timeout'));
		await refocus(page);
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'failed');
		await expect(capsule(page)).toContainText('Refining failed');
		await expect(capsule(page)).toContainText(`AI took too long · ${recipe.title}`);
	}
);

test(
	'an empty new recipe offers the AI at the top of the form on a phone',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await stubRefine(page);
		await page.goto('/recipes/new');
		const entry = page
			.locator('#editor-section-basics')
			.getByRole('button', { name: 'Refine – ask for suggestions' });
		await entry.click();
		await expect(refineDialog(page)).toBeFocused();
		await expect(field(page)).not.toBeFocused();
		await page.keyboard.press('Escape');
		// Once something is typed, the bar's sparkle is enough.
		await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Pancakes');
		await expect(entry).toHaveCount(0);
	}
);

test(
	'reload on a saved recipe, the capsule opens the review',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe));
		await page.reload();
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'done');
		await capsule(page).getByRole('button').click();
		await toReview(page);
		await expect(review(page)).not.toContainText('You changed the recipe');
	}
);

test(
	'reload on a new untitled recipe, the review opens seeded',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		await newUntitled(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(sse('happy'));
		await page.goto('/');
		await capsule(page).getByRole('button').click();
		await expect(page).toHaveURL('/recipes/new');
		await toReview(page);
		await expect(review(page)).not.toContainText('You changed the recipe');
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
			resultOf(sse('happy')).recipe.title
		);
		// The seeded recipe is unsaved work: discarding the suggestions keeps it, and leaving asks.
		await review(page).getByRole('button', { name: 'Discard' }).click();
		await page
			.getByRole('dialog', { name: 'Discard the suggestions?' })
			.getByRole('button', { name: 'Discard' })
			.click();
		await expect(review(page)).toBeHidden();
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible();
	}
);

test(
	'a push for a new recipe while another new recipe has unsaved edits does not overwrite them',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		await newUntitled(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(sse('happy'));
		// Another new recipe, typed into, then the capsule's tap.
		await page.goto('/recipes/new');
		await page.getByRole('textbox', { name: 'Ingredient', exact: true }).fill('Sugar');
		await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Mine');
		await capsule(page).getByRole('button').click();
		// The way back stays on this page: no discard question, and the edits stay in the form.
		await toReview(page);
		await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toHaveCount(0);
		await expect(review(page)).toContainText('You changed the recipe after asking the AI');
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Mine');
	}
);

test(
	'the capsule tap on another page navigates and reads ?refine',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe));
		await page.keyboard.press('Escape');
		await page.goto(`/recipes/${recipe.slug}`);
		await capsule(page).getByRole('button').click();
		await toReview(page);
		// Read once: the URL lets go of it.
		await expect(page).toHaveURL(`/recipes/${recipe.slug}/edit`);
	}
);

// Each end with nothing to review gives the note back under its card. Which
// card each failure gets is noticeCard's (proposal.test.ts).
for (const end of [
	{
		name: 'a failed refine gives the note back',
		stream: () => failedStream('no-recipe-in-text'),
		notice: 'no-recipe-in-text',
		says: 'The AI didn’t understand the note'
	},
	{
		name: 'an empty answer shows nothing found',
		stream: (recipe: Recipe) => emptyAnswer(answerFor(sse('happy'), recipe)),
		notice: 'nothing',
		says: 'The AI suggests nothing'
	},
	{
		name: 'an answer of only unreadable lines shows the unreadable card, not nothing found',
		stream: (recipe: Recipe) => emptyAnswer(answerFor(sse('happy'), recipe), 2),
		notice: 'unreadable',
		says: 'The AI’s answer could not be read'
	}
]) {
	test(end.name, { tag: '@desktop-only' }, async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page, 'Six rolls.');
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(end.stream(recipe));
		const d = refineDialog(page);
		await expect(d.locator(`[data-refine-notice="${end.notice}"]`)).toContainText(end.says);
		// One card, the notice every AI state shares.
		await expect(d.locator('[data-refine-notice][data-notice]')).toHaveCount(1);
		await expect(field(page)).toHaveValue('Six rolls.');
		if (end.notice === 'nothing') {
			// The same note brings the same empty answer: the note takes the focus,
			// and the plain submit waits for a changed one.
			const submit = d.getByRole('button', { name: 'Get suggestions' });
			await expect(field(page)).toBeFocused();
			await expect(submit).toBeDisabled();
			await field(page).fill('Six rolls, for 6 servings.');
			await expect(submit).toBeEnabled();
		} else await expect(d.getByRole('button', { name: 'Try again' })).toBeVisible();
		// An answer's job stays for its card until the next send; a failure's goes.
		const answered = end.notice === 'nothing' || end.notice === 'unreadable';
		if (answered) await flushed(page);
		await expect.poll(() => seen.deletes).toEqual(answered ? [] : ['refine-1']);
	});
}

test(
	'an empty answer before the start returns still refuses the same note',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		// The start returns only after its job list read: hold that read, so the answer
		// arrives while no session and no listed job know what was sent.
		const lists: Route[] = [];
		await page.route(/\/api\/v1\/recipe-drafts\/scans$/, (route) =>
			route.request().method() === 'GET' ? void lists.push(route) : route.fallback()
		);
		await openRefine(page);
		await sendNote(page, 'Six rolls.');
		await expect.poll(() => seen.held.length).toBe(1);
		await expect.poll(() => lists.length).toBeGreaterThan(0);
		await finish(emptyAnswer(answerFor(sse('happy'), recipe)));
		const d = refineDialog(page);
		await expect(d.locator('[data-refine-notice="nothing"]')).toBeVisible();
		await expect(field(page)).toBeFocused();
		await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeDisabled();
		const listed = page.waitForResponse(/\/api\/v1\/recipe-drafts\/scans$/);
		for (const held of lists.splice(0)) await held.fallback();
		await listed;
		await frames(page);
		// The start returned after the answer: its card and the note stay.
		await expect(d.locator('[data-refine-notice="nothing"]')).toBeVisible();
		await expect(field(page)).toHaveValue('Six rolls.');
	}
);

test(
	'a job gone while its wait is open gives the note back',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await stubAnswers(page);
		await editFixture(page);
		await openRefine(page);
		await sendNote(page, 'Six rolls.');
		await expect.poll(() => seen.held.length).toBe(1);
		// The service forgot it (a restart, a cancel elsewhere): every watch is a 404.
		seen.jobs.splice(0);
		seen.push();
		await page.route(/\/scans\/refine-1\/events/, (route) => route.fulfill({ status: 404 }));
		for (const held of seen.held.splice(0)) await held.fulfill({ status: 404 });
		await expect(page.getByText('These suggestions are no longer here')).toBeVisible();
		await expect(refineDialog(page)).toBeHidden();
		await openRefine(page);
		await expect(field(page)).toHaveValue('Six rolls.');
	}
);

test(
	'closed while still sending, the job runs on for the capsule, unseen',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		let release!: () => void;
		const gate = new Promise<void>((done) => (release = done));
		await page.route('**/api/v1/recipe-drafts/refine', async (route) => {
			await gate;
			await route.fallback();
		});
		const seenCalls: string[] = [];
		page.on('request', (request) => {
			if (request.url().endsWith('/seen')) seenCalls.push(request.url());
		});
		await openRefine(page);
		await sendNote(page);
		await page.keyboard.press('Escape');
		await expect(refineDialog(page)).toBeHidden();
		release();
		await expect.poll(() => seen.starts.length).toBe(1);
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'running');
		await finish(answerFor(sse('happy'), recipe));
		await refocus(page);
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'done');
		await flushed(page);
		expect(seenCalls).toEqual([]);
		await capsule(page).getByRole('button').click();
		await toReview(page);
	}
);

test(
	'a review reopened over a form edited since shows the changed state',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { recipe } = await openHappyReview(page);
		await tap(page, 'Change: Servings', 'New');
		await page.keyboard.press('Escape');
		await expect(refineDialog(page)).toBeHidden();
		// Servings on New with the rescale: the review rechecks on reopening and does not throw.
		await page.getByRole('textbox', { name: 'Title', exact: true }).fill(`${recipe.title} mine`);
		await openRefine(page);
		await expect(review(page)).toContainText('You changed the recipe after asking the AI');
		await expect(review(page).getByRole('button', { name: /^Apply/ })).toHaveCount(0);
	}
);

test("?refine opens only this recipe's refine", { tag: '@desktop-only' }, async ({ page }) => {
	const { seen, finish } = await stubAnswers(page);
	const other = await createRecipeFromFixture(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	await sendNote(page);
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(answerFor(sse('happy'), recipe));
	await page.keyboard.press('Escape');
	await page.goto(`/recipes/${other.slug}/edit?refine=refine-1`);
	await expect(page.getByText('These suggestions are no longer here')).toBeVisible();
	// Read once: the URL lets go of it.
	await expect(page).toHaveURL(`/recipes/${other.slug}/edit`);
	await expect(review(page)).toHaveCount(0);
	await flushed(page);
	expect(seen.deletes).toEqual([]);
});

test(
	'the edit row refuses Done on an empty name or an amount Save would refuse',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		const r = review(page);
		await pair(page, 'Change: Senf').getByRole('button', { name: 'Adjust new value' }).click();
		const name = r.getByRole('textbox', { name: 'Ingredient' });
		await name.fill('');
		await r.getByRole('button', { name: 'Done' }).click();
		await expect(name).toHaveAttribute('aria-invalid', 'true');
		await name.fill('Senf');
		await r.getByRole('textbox', { name: 'Amount' }).fill('abc');
		await r.getByRole('button', { name: 'Done' }).click();
		await expect(r.getByRole('textbox', { name: 'Amount' })).toHaveAttribute(
			'aria-invalid',
			'true'
		);
		await r.getByRole('textbox', { name: 'Amount' }).fill('4');
		await r.getByRole('button', { name: 'Done' }).click();
		await expect(name).toHaveCount(0);
		await expect(pair(page, 'Change: Senf')).toContainText('4 EL');
	}
);

test(
	'a cleared value shows the dash, as an empty Before does',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		const result = resultOf(answerFor(sse('happy'), recipe));
		result.answer.fields = { sourceName: '' };
		await finish(`event: refine\ndata: ${JSON.stringify(result)}\n\n`);
		await toReview(page);
		await expect(pair(page, 'Change: Source')).toContainText('–');
	}
);

test('photos of another recipe offer their import or a note', async ({ page }) => {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	const scans: string[] = [];
	await page.route('**/api/v1/recipe-drafts/scans', async (route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		scans.push(route.request().postData() ?? '');
		await route.fulfill({ status: 202, json: { id: 'scan-1' } });
	});
	await openRefine(page);
	const d = refineDialog(page);
	await d.getByText('Photo', { exact: true }).click();
	await d
		.locator('input[type=file]')
		.first()
		.setInputFiles([{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }]);
	await d.getByRole('button', { name: 'Get suggestions' }).click();
	await expect.poll(() => seen.held.length).toBe(1);
	// The service read the page's title as another dish and left the answer out.
	await finish(answerFor(sse('other-recipe-photo'), recipe));
	const card = d.locator('[data-refine-notice="other-recipe"]');
	await expect(card).toContainText('No suggestion from the photo');
	await expect(card).toContainText(`a different recipe than “${recipe.title}”`);
	await expect(d.locator('#refine-card-title')).toBeFocused();
	await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeDisabled();
	// Discard is a pill like its siblings: one row from md, the touch floor
	// and the last line on a phone.
	const pills = ['Discard', 'Write a note', 'Import as a new recipe'].map((name) =>
		card.getByRole('button', { name })
	);
	const boxes = async () => Promise.all(pills.map(async (p) => (await p.boundingBox())!));
	if (isPhone(test.info())) {
		const [discard, ...rest] = await boxes();
		expect(discard.height).toBeGreaterThanOrEqual(44);
		for (const b of rest) expect(discard.y).toBeGreaterThan(b.y);
	} else
		for (const width of [768, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			const row = await boxes();
			for (const b of row) {
				expect(Math.round(b.y)).toBe(Math.round(row[0].y));
				expect(Math.round(b.height)).toBe(Math.round(row[0].height));
			}
		}
	await card.getByRole('button', { name: 'Write a note' }).click();
	await expect(d.locator('#refine-photo-note')).toBeFocused();
	await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
	await card.getByRole('button', { name: 'Import as a new recipe' }).click();
	await expect(d).toBeHidden();
	await expect(dialog(page)).toBeVisible();
	await expect.poll(() => scans.length).toBe(1);
	expect(scans[0]).toContain('name="mode"\r\n\r\nphoto');
	expect(scans[0]).toContain('name="photo"');
});

test(
	'an empty answer before the start returns gives the sent pages back',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		// As above the start's list read is held, but the scans stream names the job
		// meanwhile: the editor still holds the pages, and must not read them from the job.
		const lists: Route[] = [];
		await page.route(/\/api\/v1\/recipe-drafts\/scans$/, (route) =>
			route.request().method() === 'GET' ? void lists.push(route) : route.fallback()
		);
		const reads: Route[] = [];
		await page.route(/\/scans\/[^/]+\/photos\/0$/, (route) => void reads.push(route));
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await expect.poll(() => lists.length).toBeGreaterThan(0);
		// The page has read the stream's push of the start, which lists the job.
		await expect.poll(seen.heard).toBe(true);
		await finish(answerFor(sse('other-recipe-photo'), recipe));
		await expect(d.locator('[data-refine-notice="other-recipe"]')).toBeVisible();
		const listed = page.waitForResponse(/\/api\/v1\/recipe-drafts\/scans$/);
		for (const held of lists.splice(0)) await held.fallback();
		await listed;
		// A page read from the job would arrive after the start returned, and replace the tray's.
		for (const held of reads.splice(0)) await held.fallback();
		await frames(page);
		expect(reads).toEqual([]);
		await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
		await expect(d.getByRole('button', { name: 'Import as a new recipe' })).toBeVisible();
	}
);

test(
	'the other-recipe card and its pages come back after a reload',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await page.route(/\/scans\/[^/]+\/photos\/0$/, (route) =>
			route.fulfill({ contentType: 'image/png', body: tinyPng([40, 120, 200]) })
		);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('other-recipe-photo'), recipe));
		const card = d.locator('[data-refine-notice="other-recipe"]');
		await expect(card).toBeVisible();
		// The job stays for the card: nothing discarded yet.
		await flushed(page);
		expect(seen.deletes).toEqual([]);
		// As the service marks an answer without a change.
		seen.jobs[0].refine!.nothing = true;
		await page.reload();
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
			recipe.title
		);
		// The editor and the capsule say nothing was taken, never that suggestions wait.
		await expect(
			page.getByRole('button', { name: 'Refine – result open' }).filter({ visible: true })
		).toHaveCount(1);
		await expect(capsule(page)).toContainText('No suggestion');
		await expect(capsule(page)).toContainText(recipe.title);
		await openRefine(page);
		await expect(card).toContainText(`a different recipe than “${recipe.title}”`);
		await expect(card.getByRole('button', { name: 'Import as a new recipe' })).toBeVisible();
		await expect(card.getByRole('button', { name: 'Write a note' })).toBeVisible();
		await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
		// A new send lets the kept job go.
		await d.locator('#refine-photo-note').fill('Only the sauce.');
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.deletes).toEqual(['refine-1']);
	}
);

test(
	'after a reload Discard waits for the photos the job gives back',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.locator('#refine-photo-note').fill('Only the sauce.');
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('empty-photo'), recipe));
		const card = d.locator('[data-refine-notice="nothing"]');
		await expect(card).toBeVisible();
		seen.jobs[0].refine!.nothing = true;
		// After a reload the photos come from the job: held, the input is not back yet.
		const photos: Route[] = [];
		await page.route(/\/scans\/[^/]+\/photos\/0$/, (route) => void photos.push(route));
		await page.reload();
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
			recipe.title
		);
		await openRefine(page);
		await expect(card).toBeVisible();
		await expect.poll(() => photos.length).toBeGreaterThan(0);
		// Discarding now would drop the job before its photos are back.
		await expect(card.getByRole('button', { name: 'Discard' })).toHaveCount(0);
		for (const held of photos.splice(0))
			await held.fulfill({ contentType: 'image/png', body: tinyPng([40, 120, 200]) });
		await card.getByRole('button', { name: 'Discard' }).click();
		await expect.poll(() => seen.deletes).toEqual(['refine-1']);
		await expect(card).toHaveCount(0);
		await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
		await expect(d.locator('#refine-photo-note')).toHaveValue('Only the sauce.');
	}
);

test("Discard on an empty answer's card lets its job go, the input kept; closing keeps it", async ({
	page
}) => {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	const d = refineDialog(page);
	await d.getByText('Photo', { exact: true }).click();
	await d
		.locator('input[type=file]')
		.first()
		.setInputFiles([{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }]);
	await d.locator('#refine-photo-note').fill('Only the sauce.');
	await d.getByRole('button', { name: 'Get suggestions' }).click();
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(answerFor(sse('empty-photo'), recipe));
	seen.jobs[0].refine!.nothing = true;
	const card = d.locator('[data-refine-notice="nothing"]');
	await expect(card).toBeVisible();
	// The note went along: the card asks for a sharper one.
	await expect(card).toContainText('Say more precisely what should be different');
	const refine = page.getByRole('button', { name: /^Refine – / }).filter({ visible: true });
	// Closing without a choice keeps the job, as the review does.
	await page.keyboard.press('Escape');
	await expect(d).toBeHidden();
	await expect(refine).toHaveAccessibleName('Refine – result open');
	await flushed(page);
	expect(seen.deletes).toEqual([]);
	await openRefine(page);
	// "Your photo stays here": Discard lets go of the answer only.
	await expect(card).toContainText('Your photo stays here.');
	await card.getByRole('button', { name: 'Discard' }).click();
	await expect.poll(() => seen.deletes).toEqual(['refine-1']);
	await expect(card).toHaveCount(0);
	await expect(d).toBeVisible();
	await expect(d.locator('#refine-photo-note')).toHaveValue('Only the sauce.');
	await expect(desktop() ? d.locator('#refine-photo-note') : d).toBeFocused();
	await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
	await expect(capsule(page)).toHaveCount(0);
	// The same note may go again: the answer it brought is gone.
	await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeEnabled();
	// Leaving stays "Cancel"; the input outlives the dialog.
	await d.getByRole('button', { name: 'Cancel' }).click();
	await expect(d).toBeHidden();
	await expect(refine).toHaveAccessibleName('Refine – ask for suggestions');
});

test('a note that brings nothing asks for a sharper one, the field below it', async ({ page }) => {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	await sendNote(page);
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(emptyAnswer(answerFor(sse('happy'), recipe)));
	const d = refineDialog(page);
	const card = d.locator('[data-refine-notice="nothing"]');
	await expect(card).toContainText('Say more precisely what should be different');
	await expect(card).toContainText('Your note stays here.');
	// The field is right below and takes the focus by mouse: no "Write a note".
	await expect(d.locator(desktop() ? '#refine-field' : '#refine-card-title')).toBeFocused();
	await expect(card.getByRole('button', { name: 'Write a note' })).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'Discard' })).toBeVisible();
	// Discard keeps the note and the dialog, the field focused again by mouse;
	// a touch screen's keyboard stays down, the dialog holding the focus.
	await card.getByRole('button', { name: 'Discard' }).click();
	await expect.poll(() => seen.deletes).toEqual(['refine-1']);
	await expect(card).toHaveCount(0);
	await expect(d).toBeVisible();
	await expect(d.locator('#refine-field')).toHaveValue('Six rolls, please.');
	await expect(desktop() ? d.locator('#refine-field') : d).toBeFocused();
});

test('two pages say how to sort them, never naming a cover', async ({ page }) => {
	await stubAnswers(page);
	await editFixture(page);
	await openRefine(page);
	const d = refineDialog(page);
	await d.getByText('Photo', { exact: true }).click();
	await d
		.locator('input[type=file][multiple]')
		.first()
		.setInputFiles([
			{ name: 'page-1.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) },
			{ name: 'page-2.png', mimeType: 'image/png', buffer: tinyPng([200, 120, 40]) }
		]);
	await expect(d.getByRole('button', { name: 'Remove page 2' })).toBeVisible();
	const touch = isPhone(test.info());
	await expect(
		d.getByText(
			touch
				? 'In reading order. Hold and drag a page to sort.'
				: 'In reading order. Drag a page to sort.',
			{ exact: true }
		)
	).toHaveCount(1);
	await expect(d.getByText(/the first page is the cover/)).toHaveCount(0);
});

test('photos without a note that give nothing offer only a note', async ({ page }) => {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	const d = refineDialog(page);
	await d.getByText('Photo', { exact: true }).click();
	await d
		.locator('input[type=file]')
		.first()
		.setInputFiles([{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }]);
	await d.getByRole('button', { name: 'Get suggestions' }).click();
	await expect.poll(() => seen.held.length).toBe(1);
	// A blank page: the service answered no change at all.
	await finish(answerFor(sse('empty-photo'), recipe));
	const card = d.locator('[data-refine-notice="empty-pages"]');
	await expect(card).toContainText('No suggestion from the photo');
	await expect(card).toContainText('The photo holds nothing this recipe is missing.');
	await expect(card.getByRole('button', { name: 'Import as a new recipe' })).toHaveCount(0);
	await expect(d.locator('#refine-card-title')).toBeFocused();
	await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeDisabled();
	// Another scan mode is another request; the one sent is refused again.
	await d.getByText('Only the text', { exact: true }).click();
	await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeEnabled();
	await d.getByText('The photo', { exact: true }).click();
	await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeDisabled();
	// So is another page; without it the request is the one sent again.
	await d
		.locator('input[type=file]')
		.first()
		.setInputFiles([{ name: 'more.png', mimeType: 'image/png', buffer: tinyPng([200, 40, 40]) }]);
	await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeEnabled();
	await d.getByRole('button', { name: 'Remove page 2' }).click();
	await expect(d.getByRole('button', { name: 'Get suggestions' })).toBeDisabled();
	const note = card.getByRole('button', { name: 'Write a note' });
	// On a phone it fills its line, as the other-recipe card's buttons do.
	if (isPhone(test.info())) {
		const [button, box] = await Promise.all([note.boundingBox(), card.boundingBox()]);
		expect(button!.width).toBeGreaterThan(box!.width - 40);
	}
	await note.click();
	await expect(d.locator('#refine-photo-note')).toBeFocused();
	// A note's empty answer keeps the plain card.
	await d.locator('#refine-photo-note').fill('Only the sauce.');
	await d.getByRole('button', { name: 'Get suggestions' }).click();
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(answerFor(sse('empty-photo'), recipe), 'refine-2');
	await expect(d.locator('[data-refine-notice="nothing"]')).toContainText(
		'The AI suggests nothing'
	);
	// The note takes the focus instead, by mouse: no "Write a note" to it.
	await expect(d.locator(desktop() ? '#refine-photo-note' : '#refine-card-title')).toBeFocused();
	await expect(
		d.locator('[data-refine-notice="nothing"]').getByRole('button', { name: 'Write a note' })
	).toHaveCount(0);
});

test(
	"a started photo refine shows its own previews, the tray's gone",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await stubAnswers(page);
		await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		const preview = d.locator('img[src^="blob:"]').first();
		await expect(preview).toBeVisible();
		const tray = (await preview.getAttribute('src'))!;
		await d.getByRole('textbox', { name: 'Note (optional)' }).fill('Only the sauce.');
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		// The scan's stage: the page in the AI's glow while it looks.
		await expect(d.getByRole('img', { name: 'Page 1' })).toBeVisible();
		await expect(d.locator('[data-gaze]')).toBeVisible();
		await expect(d.locator('[data-sheen], [data-word]')).toHaveCount(0);
		// Closed and opened again, the wait draws its page anew from the sent input's own preview.
		await page.keyboard.press('Escape');
		await expect(d).toBeHidden();
		await openRefine(page);
		const thumb = d.locator('img[src^="blob:"]').first();
		await expect(thumb).toBeVisible();
		await expect
			.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
			.toBeGreaterThan(0);
		const alive = (url: string) =>
			page.evaluate(
				(u) =>
					fetch(u).then(
						() => true,
						() => false
					),
				url
			);
		await expect.poll(() => alive(tray)).toBe(false);
	}
);

/** A printed page text recognition reads, from the scan's fixtures. */
const pageJpg = {
	name: 'page.jpg',
	mimeType: 'image/jpeg',
	buffer: readFileSync(join(import.meta.dirname, 'fixtures', 'scan', 'page.jpg'))
};

/** A printed page whose last step runs past the photo's edge. */
const cutOffPng = {
	name: 'cut-off.png',
	mimeType: 'image/png',
	buffer: readFileSync(join(import.meta.dirname, 'fixtures', 'scan', 'cut-off.png'))
};

test(
	'the photo side keeps its height while a note is typed',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
		const note = d.getByRole('textbox', { name: 'Note (optional)' });
		await expect(note).toBeVisible();
		const place = async () => {
			const box = (await d.boundingBox())!;
			return [Math.round(box.y), Math.round(box.height)];
		};
		// Measured once the page's tile has drawn.
		await frames(page);
		const empty = await place();
		await note.fill('Only the sauce.');
		await expect(note).toHaveValue('Only the sauce.');
		await expect.poll(place).toEqual(empty);
	}
);

/** Holds the refine's start until the returned release: the run stays sending. */
async function holdStart(page: Page) {
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/v1/recipe-drafts/refine', async (route) => {
		await held;
		await route.fallback();
	});
	return release;
}

test(
	'after a reload the wait shows the job’s photos from the service',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await page.route(/\/scans\/[^/]+\/photos\/0$/, (route) =>
			route.fulfill({ contentType: 'image/png', body: tinyPng([40, 120, 200]) })
		);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('textbox', { name: 'Note (optional)' }).fill('Only the sauce.');
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await page.goto(`/recipes/${recipe.slug}/edit?refine=refine-1`);
		await expect(d.getByRole('img', { name: 'Page 1' })).toBeVisible();
	}
);

test(
	'a photo refine finished before a reload still offers its page, from the job',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		// The page arrives only after the review opened, as from a slow service.
		const photos: Route[] = [];
		await page.route(/\/scans\/[^/]+\/photos\/0$/, (route) => void photos.push(route));
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe, true));
		await page.goto(`/recipes/${recipe.slug}/edit?refine=refine-1`);
		await toReview(page);
		await expect.poll(() => photos.length).toBeGreaterThan(0);
		for (const held of photos.splice(0))
			await held.fulfill({ contentType: 'image/png', body: tinyPng([40, 120, 200]) });
		const group = review(page).getByRole('group', { name: 'New: Title image' });
		await expect(group.getByRole('checkbox', { name: 'Take Title image' })).toBeChecked();
		await expect(group.locator('img[src^="blob:"]')).toHaveCount(1);
		// A page without a note asks for no removal.
		await expect(picked(page, 'Remove: Gewürzgurken', 'Keep')).toBeChecked();
	}
);

test('cancel returns to the input', { tag: '@desktop-only' }, async ({ page }) => {
	const { seen } = await stubAnswers(page);
	await editFixture(page);
	await openRefine(page);
	await sendNote(page, 'Six rolls.');
	await expect.poll(() => seen.held.length).toBe(1);
	await refineDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(field(page)).toHaveValue('Six rolls.');
	await expect.poll(() => seen.deletes).toEqual(['refine-1']);
});

/** A saved recipe refined with the happy answer, its review open. */
async function openHappyReview(page: Page) {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	await sendNote(page, 'Six rolls and parsley.');
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(answerFor(sse('happy'), recipe));
	await toReview(page);
	return { seen, recipe };
}

/** A change's or delete's choice: the radiogroup its verb names. */
const pair = (page: Page, verb: string) => review(page).getByRole('radiogroup', { name: verb });
/** Taps a tile by its caption, as a finger does. */
const picked = (page: Page, verb: string, caption: string) =>
	pair(page, verb).getByRole('radio', { name: new RegExp(`^${caption}`) });
const tap = (page: Page, verb: string, caption: string) =>
	picked(page, verb, caption).locator('xpath=ancestor::label').click();
const unsaved = (page: Page) => page.getByText('Unsaved changes');

test('the review and its confirm keep the foot 20px from the line and the edge', async ({
	page
}) => {
	await openHappyReview(page);
	// The review's own frame, then a plain `ConfirmDialog` over it.
	await expect.poll(() => footGaps(review(page), 'Discard')).toEqual([20, 20, 0, 0]);
	await review(page).getByRole('button', { name: 'Discard' }).click();
	const confirm = page.getByRole('dialog', { name: 'Discard the suggestions?' });
	await expect.poll(() => footGaps(confirm, 'Keep checking')).toEqual([20, 20, 0, 0]);
});

test(
	'the review shows each change in its block, with its context',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		const r = review(page);
		for (const heading of ['Basics', 'Ingredients', 'Steps'])
			await expect(r.getByRole('heading', { name: heading, exact: true })).toBeVisible();
		await expect(pair(page, 'Change: Servings')).toBeVisible();
		await expect(pair(page, 'Change: Senf')).toBeVisible();
		// "Remove" names what goes with its amount, struck.
		await expect(pair(page, 'Remove: Gewürzgurken').locator('del')).toHaveText('Gewürzgurken 2');
		await expect(pair(page, 'Change: Step 3')).toBeVisible();
		await expect(
			r.getByRole('group', { name: 'New group “Zum Servieren” after “Für die Soße”' })
		).toBeVisible();
		await expect(r.getByRole('group', { name: 'New step' })).toBeVisible();
		await expect(r.getByRole('group', { name: 'New tag' })).toBeVisible();
		await expect(r).toContainText('Rinderrouladen – unchanged');
		await expect(r).toContainText('Steps 1 and 2 – unchanged');
		// Every change starts on "New", so the words that go are struck from the start.
		await expect(picked(page, 'Change: Step 3', 'New')).toBeChecked();
		await expect(pair(page, 'Change: Step 3').locator('del.line-through')).not.toHaveCount(0);
		await tap(page, 'Change: Step 3', 'Before');
		await expect(pair(page, 'Change: Step 3').locator('del.line-through')).toHaveCount(0);
	}
);

test(
	'edit the form while it runs, the review says it changed, shows the suggestions read-only and offers only Ask again and Discard',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await page.keyboard.press('Escape');
		await page.getByRole('textbox', { name: 'Title', exact: true }).fill(`${recipe.title} mine`);
		await page.getByRole('textbox', { name: 'Title', exact: true }).blur();
		await finish(answerFor(sse('happy'), recipe));
		await refocus(page);
		await capsule(page).getByRole('button').click();
		await toReview(page);
		const r = review(page);
		await expect(r).toContainText('You changed the recipe after asking the AI');
		// A text refine is asked again with its note only, and the callout leads: no subtitle.
		await expect(r).toContainText('ask again, with the same note.');
		await expect(r.locator('[data-dialog-description]')).toHaveCount(0);
		await expect(r.getByRole('button', { name: 'Ask again' })).toBeVisible();
		await expect(r.getByRole('button', { name: 'Discard' })).toBeVisible();
		await expect(r.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
		await expect(r.getByRole('button', { name: /select all/i })).toHaveCount(0);
		// Going back to the wait loses nothing, so the chevron stays.
		await expect(r.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
		// What the AI proposed stays readable under the notice, but takes no choice.
		const list = r.locator('[data-refine-readonly]');
		await expect(list).toContainText('Senf');
		await expect(list.locator('del', { hasText: 'Gewürzgurken' })).toBeVisible();
		await expect(list).toHaveAttribute('inert', '');
		await expect(list.locator('[data-pencil]').first()).toBeHidden();
		// The notice keeps its distance from the footer below it.
		const notice = await r
			.getByRole('status')
			.filter({ hasText: 'You changed the recipe' })
			.boundingBox();
		const footer = await r.getByRole('button', { name: 'Ask again' }).boundingBox();
		expect(footer!.y - (notice!.y + notice!.height)).toBeGreaterThanOrEqual(16);
	}
);

test('reject all leaves the form pristine', { tag: '@desktop-only' }, async ({ page }) => {
	const { seen } = await openHappyReview(page);
	const r = review(page);
	await r.getByRole('button', { name: 'Deselect all' }).click();
	// The removal the note asked for stays chosen until kept by hand.
	await expect(r.getByRole('button', { name: 'Apply 1' })).toBeVisible();
	await tap(page, 'Remove: Gewürzgurken', 'Keep');
	await expect(r.getByRole('button', { name: 'Nothing chosen' })).toBeDisabled();
	await r.getByRole('button', { name: 'Discard' }).click();
	await page
		.getByRole('dialog', { name: 'Discard the suggestions?' })
		.getByRole('button', { name: 'Discard' })
		.click();
	await expect(review(page)).toBeHidden();
	await expect(unsaved(page)).toHaveCount(0);
	await expect.poll(() => seen.deletes).toEqual(['refine-1']);
});

test(
	'close and reopen from the marked Refine keeps every choice',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await openHappyReview(page);
		await tap(page, 'Change: Senf', 'Before');
		await review(page).getByRole('checkbox', { name: 'Take schmorgericht' }).uncheck();
		await tap(page, 'Remove: Gewürzgurken', 'Remove');
		await page.keyboard.press('Escape');
		await expect(review(page)).toBeHidden();
		// Its editor leads back itself: no capsule for the review it holds.
		await refocus(page);
		await expect(capsule(page)).toHaveCount(0);
		await reopen(page);
		await expect(picked(page, 'Change: Senf', 'Before')).toBeChecked();
		await expect(picked(page, 'Change: Servings', 'New')).toBeChecked();
		await expect(picked(page, 'Remove: Gewürzgurken', 'Remove')).toBeChecked();
		await expect(
			review(page).getByRole('checkbox', { name: 'Take schmorgericht' })
		).not.toBeChecked();
		await expect(review(page).getByRole('switch', { name: 'Rescale amounts too' })).toBeChecked();
		await flushed(page);
		expect(seen.deletes).toEqual([]);
		// Reopened on the review, its wait keeps the review's width.
		const width = (await refineDialog(page).boundingBox())!.width;
		await review(page).getByRole('button', { name: 'Back', exact: true }).click();
		await expect(review(page)).toBeHidden();
		await expect.poll(async () => (await refineDialog(page).boundingBox())!.width).toBe(width);
	}
);

test(
	'the chevron steps back to the finished wait and keeps the choices',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await openHappyReview(page);
		const d = refineDialog(page);
		const width = (await d.boundingBox())!.width;
		await tap(page, 'Change: Senf', 'Before');
		await review(page).getByRole('button', { name: 'Back', exact: true }).click();
		await expect(review(page)).toBeHidden();
		const go = d.getByRole('button', { name: 'Review suggestions', exact: true });
		await expect(go).toBeFocused();
		await expect.poll(async () => (await d.boundingBox())!.width).toBe(width);
		// Closed on the wait, it reopens there, the choices kept.
		await page.keyboard.press('Escape');
		await expect(d).toBeHidden();
		await reopen(page);
		await go.click();
		await expect(picked(page, 'Change: Senf', 'Before')).toBeChecked();
		await flushed(page);
		expect(seen.deletes).toEqual([]);
	}
);

test(
	'Back to your input asks only once something is chosen, and restores the input',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await openHappyReview(page);
		const d = refineDialog(page);
		const toInput = d.getByRole('button', { name: 'Back to your input' });
		const confirm = page.getByRole('dialog', { name: 'Back to your input?' });
		await tap(page, 'Change: Senf', 'Before');
		await review(page).getByRole('button', { name: 'Back', exact: true }).click();
		await toInput.click();
		await expect(confirm).toContainText('Your choices in the review will be lost.');
		await confirm.getByRole('button', { name: 'Stay' }).click();
		await expect(toInput).toBeVisible();
		await flushed(page);
		expect(seen.deletes).toEqual([]);
		// The pick put back is no choice: the way to the input asks nothing.
		await d.getByRole('button', { name: 'Review suggestions', exact: true }).click();
		await tap(page, 'Change: Senf', 'New');
		await review(page).getByRole('button', { name: 'Back', exact: true }).click();
		await toInput.click();
		await expect(confirm).toHaveCount(0);
		await expect(field(page)).toHaveValue('Six rolls and parsley.');
		await expect.poll(() => seen.deletes).toEqual(['refine-1']);
	}
);

test('an edit alone makes Back to your input ask', { tag: '@desktop-only' }, async ({ page }) => {
	await openHappyReview(page);
	const r = review(page);
	await pair(page, 'Change: Senf').getByRole('button', { name: 'Adjust new value' }).click();
	await r.getByRole('textbox', { name: 'Amount' }).fill('4');
	await r.getByRole('button', { name: 'Done' }).click();
	await r.getByRole('button', { name: 'Back', exact: true }).click();
	await refineDialog(page).getByRole('button', { name: 'Back to your input' }).click();
	await expect(page.getByRole('dialog', { name: 'Back to your input?' })).toBeVisible();
});

test(
	'choices left by the chevron survive leaving the editor',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { recipe } = await openHappyReview(page);
		await tap(page, 'Change: Servings', 'Before');
		await review(page).getByRole('button', { name: 'Back', exact: true }).click();
		await expect(review(page)).toBeHidden();
		await page.keyboard.press('Escape');
		await expect(refineDialog(page)).toBeHidden();
		// Leaving within the app: the editor goes, the session stays.
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
		await capsule(page).getByRole('button').click();
		await refineDialog(page)
			.getByRole('button', { name: 'Review suggestions', exact: true })
			.click();
		await expect(picked(page, 'Change: Servings', 'Before')).toBeChecked();
	}
);

test(
	'a new send after a reopened review waits at the full width again',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		await page.keyboard.press('Escape');
		await reopen(page);
		await expect(review(page)).toBeVisible();
		await review(page).getByRole('button', { name: 'Back', exact: true }).click();
		await refineDialog(page).getByRole('button', { name: 'Back to your input' }).click();
		await sendNote(page, 'Eight rolls.');
		await expect(refineDialog(page).getByRole('button', { name: 'Get suggestions' })).toBeHidden();
		await expect.poll(async () => (await refineDialog(page).boundingBox())!.width).toBe(960);
	}
);

test(
	'To your input in the confirm restores the input',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen } = await openHappyReview(page);
		await tap(page, 'Change: Senf', 'Before');
		await review(page).getByRole('button', { name: 'Back', exact: true }).click();
		await refineDialog(page).getByRole('button', { name: 'Back to your input' }).click();
		await page
			.getByRole('dialog', { name: 'Back to your input?' })
			.getByRole('button', { name: 'To your input' })
			.click();
		await expect(field(page)).toHaveValue('Six rolls and parsley.');
		await expect.poll(() => seen.deletes).toEqual(['refine-1']);
	}
);

test('Discard confirms', { tag: '@desktop-only' }, async ({ page }) => {
	const { seen } = await openHappyReview(page);
	const confirm = page.getByRole('dialog', { name: 'Discard the suggestions?' });
	await review(page).getByRole('button', { name: 'Discard' }).click();
	await expect(confirm).toContainText('What you chose and adjusted will be lost.');
	await confirm.getByRole('button', { name: 'Keep checking' }).click();
	await expect(review(page)).toBeVisible();
	await flushed(page);
	expect(seen.deletes).toEqual([]);
	await review(page).getByRole('button', { name: 'Discard' }).click();
	await confirm.getByRole('button', { name: 'Discard' }).click();
	await expect(refineDialog(page)).toBeHidden();
	await expect.poll(() => seen.deletes).toEqual(['refine-1']);
});

test(
	'Deselect all, then Select all and Deselect all keeps a later hand choice',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		const r = review(page);
		// Everything starts taken, the removal too: the note may have asked for it.
		await expect(picked(page, 'Change: Servings', 'New')).toBeChecked();
		await expect(picked(page, 'Remove: Gewürzgurken', 'Remove')).toBeChecked();
		await r.getByRole('button', { name: 'Deselect all' }).click();
		await expect(picked(page, 'Change: Servings', 'Before')).toBeChecked();
		await expect(picked(page, 'Change: Senf', 'Before')).toBeChecked();
		await r.getByRole('button', { name: 'Select all' }).click();
		await expect(picked(page, 'Change: Servings', 'New')).toBeChecked();
		await expect(picked(page, 'Change: Senf', 'New')).toBeChecked();
		// Never a deletion.
		await expect(picked(page, 'Remove: Gewürzgurken', 'Remove')).toBeChecked();
		await tap(page, 'Change: Senf', 'Before');
		await tap(page, 'Change: Senf', 'New');
		await r.getByRole('button', { name: 'Deselect all' }).click();
		await expect(picked(page, 'Change: Servings', 'Before')).toBeChecked();
		await expect(picked(page, 'Change: Senf', 'New')).toBeChecked();
	}
);

test(
	'servings switch shows only on New, its caption states what it does',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		const r = review(page);
		const toggle = r.getByRole('switch', { name: 'Rescale amounts too' });
		await expect(toggle).toBeChecked();
		// The removed Gewürzgurken has no amount left to rescale.
		const more = r.getByRole('button', { name: '5 amounts rescaled to 6 servings' });
		await more.click();
		await expect(r).toContainText('Rotwein');
		await expect(r).toContainText('375');
		// The old amount muted, never struck.
		await expect(r.locator('li s')).toHaveCount(0);
		// The caption says it once: the footer keeps no tally of its own.
		await expect(r.getByText(/rescaled to \d+ servings/)).toHaveCount(1);
		await toggle.click();
		await expect(r).toContainText('Amounts stay for 4 servings');
		await tap(page, 'Change: Servings', 'Before');
		await expect(toggle).toHaveCount(0);
	}
);

test('an adjusted ingredient says so and picks New', { tag: '@desktop-only' }, async ({ page }) => {
	await openHappyReview(page);
	const r = review(page);
	await pair(page, 'Change: Senf').getByRole('button', { name: 'Adjust new value' }).click();
	await r.getByRole('textbox', { name: 'Amount' }).fill('4');
	await r.getByRole('button', { name: 'Done' }).click();
	await expect(picked(page, 'Change: Senf', 'New')).toBeChecked();
	await expect(r).toContainText('Change: Senf · adjusted');
	await expect(pair(page, 'Change: Senf')).toContainText('4 EL');
});

const apply = (page: Page) =>
	review(page)
		.getByRole('button', { name: /^Apply \d+$/ })
		.click();
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();

/** The editor's amount of the row named `name`. */
async function amountOf(page: Page, name: string) {
	const names = await page.getByRole('textbox', { name: 'Ingredient', exact: true }).all();
	const amounts = await page.getByRole('textbox', { name: 'Amount', exact: true }).all();
	for (const [n, field] of names.entries())
		if ((await field.inputValue()) === name) return amounts[n].inputValue();
	return null;
}

test(
	'Apply, another pencil and closing keep an open edit, and a refused one stays open',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		const r = review(page);
		const amount = r.getByRole('textbox', { name: 'Amount' });
		// Another pencil takes the typed amount, as Done would.
		await pair(page, 'Change: Senf').getByRole('button', { name: 'Adjust new value' }).click();
		await amount.fill('4');
		await r.getByRole('button', { name: 'Adjust new value' }).nth(1).click();
		await expect(pair(page, 'Change: Senf')).toContainText('4 EL');
		await r.getByRole('button', { name: 'Cancel', exact: true }).click();
		// Back to the wait, and closing by the backdrop, keep it for the next opening.
		await pair(page, 'Change: Senf').getByRole('button', { name: 'Adjust new value' }).click();
		await amount.fill('5');
		await r.locator('#refine-review-back').click();
		await toReview(page);
		await expect(pair(page, 'Change: Senf')).toContainText('5 EL');
		await pair(page, 'Change: Senf').getByRole('button', { name: 'Adjust new value' }).click();
		await amount.fill('6');
		await page.mouse.click(4, 4);
		await expect(r).toBeHidden();
		await openRefine(page);
		await expect(pair(page, 'Change: Senf')).toContainText('6 EL');
		// One Save would refuse holds Apply back, the edit open.
		await pair(page, 'Change: Senf').getByRole('button', { name: 'Adjust new value' }).click();
		await amount.fill('abc');
		await r.getByRole('button', { name: /^Apply \d+$/ }).click();
		await expect(amount).toHaveAttribute('aria-invalid', 'true');
		await expect(r).toBeVisible();
		// Typed and never confirmed, the amount still goes in, rescaled from 4 to 6 servings.
		await amount.fill('8');
		await apply(page);
		await expect(r).toBeHidden();
		expect(await amountOf(page, 'Senf')).toBe('12');
	}
);

const desktop = () => !isPhone(test.info());
/** The apply's count: the rail's first line, or the phone bar's shorter marker. */
const marker = (page: Page) =>
	desktop()
		? page.getByTestId('save-actions').getByText(/^\d+ applied$/)
		: page.locator('[data-editor-bar]').getByText(/^\d+ applied$/);
/**
 * Where the apply's lines, its jumps and Undo live: the rail, or the head of
 * the contents sheet the phone bar's middle opens.
 */
async function changes(page: Page) {
	if (desktop()) return page.getByTestId('save-actions');
	// Every caller finds it shut: an Undo closes it with its tap.
	const sheet = page.getByRole('dialog', { name: 'Contents' });
	await page
		.locator('[data-editor-bar]')
		.getByRole('button', { name: /open contents/ })
		.click();
	await expect(sheet).toBeVisible();
	return sheet;
}
async function undo(page: Page) {
	const where = await changes(page);
	await where.getByRole('button', { name: /^Undo/ }).click();
	// The phone's sheet closes with it, onto the restored form.
	if (!desktop()) await expect(where).toBeHidden();
}
/** "Refine" while a review is kept: marked, and named for it. */
const pendingRefine = (page: Page) =>
	(desktop() ? page : page.locator('[data-editor-bar]')).getByRole('button', {
		name: 'Refine – suggestions open',
		exact: true
	});
/** After an Undo, the marked "Refine" opens the kept review. */
async function reopen(page: Page) {
	await expect(pendingRefine(page).locator('[data-refine-pending]')).toBeVisible();
	await pendingRefine(page).click();
}

test('Save after apply returns no 422', { tag: '@desktop-only' }, async ({ page }) => {
	await openHappyReview(page);
	await tap(page, 'Remove: Gewürzgurken', 'Remove');
	await apply(page);
	await expect(refineDialog(page)).toBeHidden();
	const saved = page.waitForResponse(
		(r) => r.url().includes('/api/v1/recipes/') && r.request().method() === 'PUT'
	);
	await save(page);
	expect((await saved).status()).toBe(200);
	await expect(page).not.toHaveURL(/\/edit$/);
	// Saved, the "not saved yet" and its Undo go with the editor.
	await expect(marker(page)).toHaveCount(0);
});

test(
	'leaving the editor or editing after the apply drops its Undo',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		await apply(page);
		await expect(marker(page)).toBeVisible();
		// An edit since the apply leaves nothing to undo; the count stays, the changes are still in.
		await page.getByRole('textbox', { name: 'Servings', exact: true }).fill('5');
		await expect(marker(page)).toBeVisible();
		const lines = await changes(page);
		await expect(lines.getByText(/^\d+ applied$/)).toBeVisible();
		await expect(lines.getByRole('button', { name: /^Undo/ })).toHaveCount(0);

		await openHappyReview(page);
		await apply(page);
		await expect(marker(page)).toBeVisible();
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await page
			.getByRole('dialog', { name: 'Discard changes?' })
			.getByRole('button', { name: 'Discard' })
			.click();
		await expect(page).not.toHaveURL(/\/edit$/);
		await expect(marker(page)).toHaveCount(0);
	}
);

test(
	'a review rebuilt after a reload keeps its choices across a new editor',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe));
		await page.reload();
		await capsule(page).getByRole('button').click();
		await toReview(page);
		await tap(page, 'Change: Servings', 'Before');
		await page.keyboard.press('Escape');
		await expect(review(page)).toBeHidden();
		// Leaving within the app: the editor goes, the session stays.
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
		await expect(capsule(page)).toHaveAttribute('data-scan-capsule', 'done');
		await capsule(page).getByRole('button').click();
		await expect(review(page)).toBeVisible();
		await expect(picked(page, 'Change: Servings', 'Before')).toBeChecked();
	}
);

test(
	'Save of an untitled recipe whose proposed title was refused still asks for a title',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		await newUntitled(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		const answer = {
			fields: { title: 'Pancakes' },
			ingredients: [],
			steps: [],
			tags: [{ op: 'add', tag: 'quick' }],
			unreadable: 0
		};
		await finish(
			`event: refine\ndata: ${JSON.stringify({ recipe: seen.starts[0].recipe, answer })}\n\n`
		);
		await toReview(page);
		// An empty title is filled, not changed: an add row, ticked.
		await expect(review(page).getByRole('group', { name: 'New: Title' })).toContainText('Pancakes');
		await expect(pair(page, 'Change: Title')).toHaveCount(0);
		const title = review(page).getByRole('checkbox', { name: 'Take Title' });
		await expect(title).toBeChecked();
		await title.uncheck();
		await review(page).getByRole('button', { name: 'Apply 1' }).click();
		await expect(refineDialog(page)).toBeHidden();
		await save(page);
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveAttribute(
			'aria-invalid',
			'true'
		);
		await expect(page).toHaveURL('/recipes/new');
	}
);

test('Undo restores the form and stays; Reopen suggestions brings the choices back', async ({
	page
}) => {
	await openHappyReview(page);
	await tap(page, 'Change: Servings', 'New');
	await review(page).getByRole('checkbox', { name: 'Take schmorgericht' }).uncheck();
	await apply(page);
	await expect(refineDialog(page)).toBeHidden();
	const servings = page.getByRole('textbox', { name: 'Servings', exact: true });
	await expect(servings).toHaveValue('6');
	// No toast repeats the count: the rail or the bar's marker holds it, with Undo.
	await expect(page.locator('[data-sonner-toast]', { hasText: 'changes applied' })).toHaveCount(0);
	await undo(page);
	// Undo only undoes: the editor stays, with no dialog over it.
	await expect(servings).toHaveValue('4');
	await expect(review(page)).toBeHidden();
	await expect(page.locator('[data-changed]')).toHaveCount(0);
	// The toast only says it; the way back stays in the rail or the marker.
	const toast = page.locator('[data-sonner-toast]', { hasText: 'Undone' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button')).toHaveCount(0);
	await reopen(page);
	await expect(review(page)).toBeVisible();
	await expect(picked(page, 'Change: Servings', 'New')).toBeChecked();
	await expect(
		review(page).getByRole('checkbox', { name: 'Take schmorgericht' })
	).not.toBeChecked();
	// Closing it asks nothing: the review stays for the next opening, and so does its way back.
	await page.keyboard.press('Escape');
	await expect(review(page)).toBeHidden();
	await expect(page.getByRole('dialog', { name: 'Discard the suggestions?' })).toHaveCount(0);
	await openRefine(page);
	await expect(picked(page, 'Change: Servings', 'New')).toBeChecked();
	// Discarded, the review is gone, and with it the way back.
	await review(page).getByRole('button', { name: 'Discard', exact: true }).click();
	await page
		.getByRole('dialog', { name: 'Discard the suggestions?' })
		.getByRole('button', { name: 'Discard' })
		.click();
	await expect(review(page)).toBeHidden();
	await expect(pendingRefine(page)).toHaveCount(0);
	await expect(page.locator('[data-refine-pending]')).toHaveCount(0);
});

test('the rail or the phone sheet counts the changes per section, each a jump to it', async ({
	page
}) => {
	await openHappyReview(page);
	await apply(page);
	await expect(refineDialog(page)).toBeHidden();
	await expect(marker(page)).toHaveText('7 applied');
	// The dialog's button went: the focus is on what the apply did, the rail's count
	// or the phone bar's button that carries the marker, never on the page's body.
	await expect(page.locator('[data-applied-status]:visible')).toBeFocused();
	if (desktop()) await expect(page.locator(':focus')).toHaveText('7 applied');
	if (!desktop())
		// The marker fits the bar, unclipped.
		await expect
			.poll(() => marker(page).evaluate((el) => el.scrollWidth <= el.clientWidth))
			.toBe(true);
	if (!desktop()) {
		// The first change, Servings, comes to rest right under the bar.
		const bar = (await page.locator('[data-editor-bar]').boundingBox())!;
		const first = async () => (await page.locator('[data-changed]').first().boundingBox())!.y;
		await expect.poll(first).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
		await expect.poll(first).toBeLessThan(bar.y + bar.height + 60);
	}
	const card = await changes(page);
	await expect(card.getByText('7 applied', { exact: true })).toBeVisible();
	// Unsaved and the servings share one line, never a count of amounts beside
	// the count. Each part keeps to one line; the narrow rail breaks only between them.
	const unsaved = card.getByText(/^·not saved yet$/);
	const rescaled = card.getByText(/^·rescaled to 6 servings$/);
	const [a, b, clip] = await unsaved.evaluate((el) => {
		const next = el.nextElementSibling!;
		const box = el.parentElement!.parentElement!.getBoundingClientRect();
		return [el, next].map((e) => e.getBoundingClientRect().toJSON()).concat(box.toJSON());
	});
	expect(a.height).toBeLessThan(20);
	expect(b.height).toBeLessThan(20);
	if (!desktop()) expect(b.top).toBe(a.top);
	// A line's leading dot lies outside the clip: the first part's always does.
	expect(a.left + 12).toBeCloseTo(clip.left, 0);
	await expect(rescaled).toBeVisible();
	// One row per section the apply touched, with the review's verbs counted:
	// what the picks did, no item named.
	const rows = card.locator('[data-applied-section]');
	const sections = [
		['Basics', 'Basics 1 changed 1 new'],
		['Ingredients', 'Ingredients 1 changed 1 new 1 removed'],
		['Steps', 'Steps 1 changed 1 new']
	];
	await expect(rows).toHaveCount(sections.length);
	for (const [n, [, name]] of sections.entries())
		await expect(rows.nth(n)).toHaveAccessibleName(name);
	await expect(rows.nth(1).locator('svg.lucide-minus')).toHaveCount(1);
	// Nothing in the card is cut, and a phone's row is a 44px target.
	for (const row of await rows.all()) {
		await expect.poll(() => row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		if (!desktop())
			await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	}
	await expect(card.getByRole('button', { name: 'Undo all 7' })).toBeVisible();
	// A row closes the sheet and goes to its section, as the sections' own entries do.
	await rows.nth(2).click();
	if (!desktop()) await expect(card).toBeHidden();
	const steps = page.locator('#editor-section-steps');
	await expect
		.poll(async () => (await steps.boundingBox())!.y)
		.toBeLessThan(page.viewportSize()!.height / 2);
});

test(
	'every field that differs from the saved recipe wears the changed frame',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openHappyReview(page);
		await apply(page);
		await expect(refineDialog(page)).toBeHidden();
		const changed = page.locator('[data-changed]');
		const servings = page.locator('[data-changed]:has(#editor-servings)');
		await expect(servings).toHaveCount(1);
		await expect(page.locator('[data-changed]:has(#editor-tags)')).toHaveCount(1);
		// The changed row marks its changed amount, not its name; the added row
		// each field it fills, in its new group, whose name is new too. An amount
		// only the rescale changed stays unmarked.
		const rows = page.locator('#editor-section-ingredients');
		await expect(rows.locator('[data-changed]:has([id^="ingredient-quantity-"])')).toHaveCount(2);
		await expect(rows.locator('[data-changed]:has([id^="ingredient-name-"])')).toHaveCount(1);
		await expect(rows.locator('[data-changed]:has([id^="ingredient-unit-"])')).toHaveCount(1);
		await expect(
			rows.locator('label[data-changed]:has([id^="ingredient-group-name-"])')
		).toHaveCount(1);
		await expect(page.locator('#editor-section-steps [data-changed]')).toHaveCount(2);
		await expect(changed).toHaveCount(9);
		await expect(page.locator('[data-changed]:has(#editor-title)')).toHaveCount(0);
		// Drawn on the box in its own color, light and dark.
		const frame = () =>
			servings.evaluate((el) => {
				const before = getComputedStyle(el, '::before');
				const probe = document.body.appendChild(document.createElement('i'));
				probe.style.color = 'var(--color-changed)';
				const token = getComputedStyle(probe).color;
				probe.remove();
				return { left: before.borderLeftColor, width: before.borderLeftWidth, token };
			});
		const light = await frame();
		expect(light).toEqual({ left: light.token, width: '2px', token: light.token });
		await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
		const dark = await frame();
		expect(dark.left).toBe(dark.token);
		expect(dark.token).not.toBe(light.token);
		await page.evaluate(() => delete document.documentElement.dataset.theme);
		// Focus owns the border: the frame goes while the field is focused.
		await page.locator('#editor-servings').focus();
		await expect
			.poll(() => servings.evaluate((el) => getComputedStyle(el, '::before').content))
			.toBe('none');
		await page.locator('#editor-servings').blur();
		// Undo puts the saved recipe back: nothing differs.
		await undo(page);
		await expect(changed).toHaveCount(0);

		// A manual edit marks its field; typing the old value back unmarks it.
		const title = page.getByRole('textbox', { name: 'Title', exact: true });
		const saved = await title.inputValue();
		await title.fill(`${saved} mit Rotkohl`);
		await title.blur();
		const titleBox = page.locator('[data-changed]:has(#editor-title)');
		await expect(titleBox).toHaveCount(1);
		// The length line paints above the frame, in the box's bottom-left corner
		// too (8px in, inside the 12px radius the line is clipped to).
		const hit = await titleBox.evaluate((box) => {
			const style = document.head.appendChild(document.createElement('style'));
			style.textContent =
				'[data-changed]::before, [data-limit-line] { pointer-events: auto !important }';
			const line = box.querySelector<HTMLElement>('[data-limit-line]')!;
			const r = line.getBoundingClientRect();
			const at = document.elementFromPoint(r.left + 8, r.bottom - 1.5);
			style.remove();
			return { line: at === line, opacity: getComputedStyle(line).opacity, height: r.height };
		});
		expect(hit.line).toBe(true);
		expect(Number(hit.opacity)).toBeGreaterThan(0);
		await title.fill(saved);
		await expect(titleBox).toHaveCount(0);

		// A save is the new saved recipe: its editor marks nothing.
		await title.fill(`${saved}!`);
		await expect(titleBox).toHaveCount(1);
		const edit = page.url();
		await save(page);
		await expect(page).toHaveURL(/\/recipes\/(?!new$)[^/]+$/);
		await page.goto(edit);
		await expect(title).toHaveValue(`${saved}!`);
		await expect(changed).toHaveCount(0);
	}
);

test(
	'the description wears the frame after an apply and an edit, never while invalid',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page, 'A shorter description.');
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(
			answerFor(sse('happy'), recipe).replace(
				'"fields":{"servings":6}',
				'"fields":{"servings":6,"description":"Rinderrouladen in Rotweinsoße."}'
			)
		);
		await toReview(page);
		await apply(page);
		await expect(refineDialog(page)).toBeHidden();
		// The frame sits on a wrapper: the box's own ::before is its scroll fade.
		const box = page.locator('[data-changed]:has(#editor-description)');
		const drawn = () =>
			box.evaluate((el) => {
				const before = getComputedStyle(el, '::before');
				return { width: before.borderLeftWidth, opacity: before.opacity };
			});
		await expect(box).toHaveCount(1);
		expect(await drawn()).toEqual({ width: '2px', opacity: '1' });
		await undo(page);
		await expect(box).toHaveCount(0);
		const description = page.locator('#editor-description');
		await description.fill('Rouladen für Gäste.');
		await description.blur();
		await expect(box).toHaveCount(1);
		expect(await drawn()).toEqual({ width: '2px', opacity: '1' });

		// An invalid field shows its problem's border, not the frame.
		const title = page.locator('#editor-title');
		await title.fill('');
		await save(page);
		await expect(title).toHaveAttribute('aria-invalid', 'true');
		const titleBox = page.locator('[data-changed]:has(#editor-title)');
		await expect(titleBox).toHaveCount(1);
		await title.blur();
		await expect
			.poll(() => titleBox.evaluate((el) => getComputedStyle(el, '::before').content))
			.toBe('none');
	}
);

test('a new recipe marks no field', { tag: '@desktop-only' }, async ({ page }) => {
	await login(page);
	await page.goto('/recipes/new');
	const title = page.getByRole('textbox', { name: 'Title', exact: true });
	await title.fill('Rotkohl');
	await title.blur();
	await expect(page.locator('[data-changed]')).toHaveCount(0);
});

test(
	'at 360 a tap moves neither the bulk button nor the review',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 780 });
		await openHappyReview(page);
		const r = review(page);
		const none = r.getByRole('button', { name: 'Deselect all', exact: true });
		const servings = pair(page, 'Change: Servings');
		const before = {
			button: await none.boundingBox(),
			block: await servings.boundingBox()
		};
		await none.click();
		const all = r.getByRole('button', { name: 'Select all', exact: true });
		await expect(all).toBeVisible();
		// The link ends on the content's edge whatever its label.
		await expect
			.poll(async () => {
				const [button, block] = [(await all.boundingBox())!, (await servings.boundingBox())!];
				return [button.x + button.width, button.y, block.y];
			})
			.toEqual([before.button!.x + before.button!.width, before.button!.y, before.block!.y]);
	}
);

test(
	'at 360 the review keeps its chrome light: count and bulk on one row, the tally under it, a one-row footer',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 780 });
		await openHappyReview(page);
		const r = review(page);
		await expect(r.locator('[data-dialog-description]')).toHaveCount(0);
		const tally = r.locator('[data-tally]');
		await expect(tally).toHaveText('·3 New·3 Changed·1 Removed');
		await expect(async () => {
			const count = (await r.getByText(/of \d+ selected/).boundingBox())!;
			const bulk = (await r.getByRole('button', { name: 'Deselect all' }).boundingBox())!;
			expect(Math.abs(count.y + count.height / 2 - (bulk.y + bulk.height / 2))).toBeLessThan(4);
			// No subtitle: under the count one line says what was found, one that
			// removals go in only on request, and the first proposal still starts high.
			const line = (await tally.boundingBox())!;
			expect(line.y).toBeGreaterThan(count.y + count.height);
			expect(line.height).toBeLessThan(20);
			const hint = (await r
				.getByText('Removals are chosen one by one', { exact: true })
				.boundingBox())!;
			expect(hint.y).toBeGreaterThanOrEqual(line.y + line.height);
			expect(hint.height).toBeLessThan(20);
			// Under the first card's title, the editor's heading.
			const first = (await r.getByText('Change: Servings').boundingBox())!;
			expect(first.y).toBeLessThanOrEqual(260);
			const discard = (await r
				.getByRole('button', { name: 'Discard', exact: true })
				.boundingBox())!;
			const submit = (await r.getByRole('button', { name: /^Apply/ }).boundingBox())!;
			expect(submit.y).toBe(discard.y);
			expect(submit.width).toBeGreaterThanOrEqual((discard.width + submit.width) * 0.6);
			const box = (await r.boundingBox())!;
			expect(box.y + box.height - submit.y).toBeLessThanOrEqual(88);
		}).toPass();
	}
);

test(
	'at 360 the footer of a few proposals stays one row through every tap',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 780 });
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		await sendNote(page);
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('partial'), recipe));
		await toReview(page);
		const r = review(page);
		const discard = r.getByRole('button', { name: 'Discard', exact: true });
		const submit = r.getByRole('button', { name: /^(Nothing chosen|Apply)/ });
		const at = async () => ({
			discard: await discard.boundingBox(),
			submit: await submit.boundingBox()
		});
		await expect(submit).toHaveText(/Apply 2/);
		const start = await at();
		// One row: Discard at its own width, the submit beside it.
		expect(start.submit!.y).toBe(start.discard!.y);
		await tap(page, 'Change: Senf', 'Before');
		await expect(submit).toHaveText(/Apply 1/);
		await expect.poll(at).toEqual(start);
		await tap(page, 'Change: Step 3', 'Before');
		await expect(submit).toHaveText('Nothing chosen');
		await expect.poll(at).toEqual(start);
	}
);

test(
	'a photo refine of a recipe without a photo offers page 1 as the title image',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe, true));
		// The done step announces what the review shows, the page offered as a
		// title image among the new: its kinds, counted alike.
		await expect(d.getByRole('button', { name: 'Review suggestions', exact: true })).toBeVisible();
		const announced = await d
			.locator('[data-tally]')
			.first()
			.locator(':scope > div')
			.evaluateAll((cells) =>
				cells.map(
					(c) =>
						`${c.querySelector('dd > span:last-child')!.textContent} ${c.querySelector('dt')!.textContent}`
				)
			);
		await toReview(page);
		const r = review(page);
		const head = await r.locator('[data-tally]').textContent();
		expect(head!.split('·').filter(Boolean)).toEqual(announced);
		await expect(r.getByRole('heading', { name: 'Photos', exact: true })).toBeVisible();
		const cover = r.getByRole('group', { name: 'New: Title image' });
		await expect(cover).toContainText('Page 1 as the title image');
		await expect(cover.locator('img[src^="blob:"]')).toBeVisible();
		await expect(cover.getByRole('checkbox', { name: 'Take Title image' })).toBeChecked();
		// An answer without hints shows none.
		await expect(aiHints(page)).toHaveCount(0);
		// Between the basics and the ingredients, as the editor orders them.
		const at = async (name: string) =>
			(await r.getByRole('heading', { name, exact: true }).boundingBox())!.y;
		expect(await at('Photos')).toBeGreaterThan(await at('Basics'));
		expect(await at('Photos')).toBeLessThan(await at('Ingredients'));
		// The count holds it: 6 changes and the title image.
		await expect(r.getByRole('button', { name: 'Apply 7' })).toBeVisible();
	}
);

test(
	'after a reload the done wait announces what the review shows, photos fetched late',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		// The job's photo comes only once the answer has opened its review.
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(/\/scans\/[^/]+\/photos\/0$/, async (route) => {
			await held;
			await route.fulfill({ contentType: 'image/png', body: tinyPng([40, 120, 200]) });
		});
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe, true));
		await page.goto(`/recipes/${recipe.slug}/edit?refine=refine-1`);
		await expect(d.getByRole('button', { name: 'Review suggestions', exact: true })).toBeVisible();
		release();
		await expect(d.getByRole('img', { name: 'Page 1' })).toBeVisible();
		const announced = await d
			.locator('[data-tally]')
			.first()
			.locator(':scope > div')
			.evaluateAll((cells) =>
				cells.map(
					(c) =>
						`${c.querySelector('dd > span:last-child')!.textContent} ${c.querySelector('dt')!.textContent}`
				)
			);
		await toReview(page);
		const head = await review(page).locator('[data-tally]').textContent();
		expect(head!.split('·').filter(Boolean)).toEqual(announced);
	}
);

test(
	'a saved recipe left without saving after a title-image apply keeps no photo',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe, true));
		await toReview(page);
		const uploaded = page.waitForResponse(
			(r) => r.url().includes(`/recipes/${recipe.id}/images`) && r.request().method() === 'POST'
		);
		await apply(page);
		await expect(refineDialog(page)).toBeHidden();
		await uploaded;
		// The card counts the photo under its section.
		await expect(
			(await changes(page)).locator('[data-applied-section="editor-section-images"]')
		).toHaveAccessibleName('Photos 1 new');
		// Photos save at once, but not this one: the card says so until Save or Undo.
		await expect(page.locator('#editor-section-images')).toContainText(
			'The photos taken from the AI suggestions are saved only with the recipe.'
		);
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await page
			.getByRole('dialog', { name: 'Discard changes?' })
			.getByRole('button', { name: 'Discard' })
			.click();
		await expect(page).not.toHaveURL(/\/edit$/);
		const stored = (await (
			await page.request.get(`/api/v1/recipes/${recipe.id}`)
		).json()) as Recipe;
		expect(stored.images).toEqual([]);
	}
);

/** A photo refine of a saved recipe with three pages, answered; `photo` gives the recipe one first. */
async function threePageReview(page: Page, photo = false) {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await createRecipeFromFixture(page);
	if (photo) await uploadImage(page, recipe.id, tinyPng([200, 200, 200]));
	await page.goto(`/recipes/${recipe.slug}/edit`);
	await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(recipe.title);
	await openRefine(page);
	const d = refineDialog(page);
	await d.getByText('Photo', { exact: true }).click();
	// The picker's gallery input, the one that takes several files.
	await d
		.locator('input[type=file][multiple]')
		.first()
		.setInputFiles(
			[
				[40, 120, 200],
				[200, 120, 40],
				[120, 200, 40]
			].map((rgb, n) => ({
				name: `page-${n + 1}.png`,
				mimeType: 'image/png',
				buffer: tinyPng(rgb as [number, number, number])
			}))
		);
	await d.getByRole('button', { name: 'Get suggestions' }).click();
	await expect.poll(() => seen.held.length).toBe(1);
	await finish(answerFor(sse('happy'), recipe, true));
	await toReview(page);
	return recipe;
}

/** How many photos recipe `id` holds on the service. */
const storedPhotos = async (page: Page, id: string) =>
	((await (await page.request.get(`/api/v1/recipes/${id}`)).json()) as Recipe).images.length;

test(
	'three pages on a recipe without a photo: page 1 is the title image, the others start unticked',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const recipe = await threePageReview(page);
		const photos = review(page).getByRole('group', { name: 'New: Photos' });
		await expect(photos.locator('img[src^="blob:"]')).toHaveCount(3);
		await expect(photos.getByRole('checkbox', { name: 'Take Title image' })).toBeChecked();
		await expect(photos.getByRole('checkbox', { name: 'Take Page 2' })).not.toBeChecked();
		await expect(photos.getByRole('checkbox', { name: 'Take Page 3' })).not.toBeChecked();
		await expect(photos).toContainText('Page 2 as a photo');
		// A page without a note asks for no removal: it starts on "Keep".
		await expect(picked(page, 'Remove: Gewürzgurken', 'Keep')).toBeChecked();
		// The bulk button leaves the unticked pages out: everything else is taken.
		await expect(review(page).getByRole('button', { name: 'Deselect all' })).toBeVisible();
		await photos.getByRole('checkbox', { name: 'Take Page 2' }).check();
		await expect(review(page).getByRole('button', { name: 'Apply 8' })).toBeVisible();
		await apply(page);
		await expect(refineDialog(page)).toBeHidden();
		await expect.poll(() => storedPhotos(page, recipe.id)).toBe(2);
		await expect(
			(await changes(page)).locator('[data-applied-section="editor-section-images"]')
		).toHaveAccessibleName('Photos 2 new');
	}
);

test(
	'three pages on a recipe that has a photo all start unticked',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await threePageReview(page, true);
		const photos = review(page).getByRole('group', { name: 'New: Photos' });
		for (const n of [1, 2, 3])
			await expect(photos.getByRole('checkbox', { name: `Take Page ${n}` })).not.toBeChecked();
		await expect(photos.getByRole('checkbox', { name: 'Take Title image' })).toHaveCount(0);
		await expect(review(page).getByRole('button', { name: 'Apply 6' })).toBeVisible();
	}
);

test('Undo takes out every photo the apply added', { tag: '@desktop-only' }, async ({ page }) => {
	const recipe = await threePageReview(page);
	const photos = review(page).getByRole('group', { name: 'New: Photos' });
	await photos.getByRole('checkbox', { name: 'Take Page 2' }).check();
	await photos.getByRole('checkbox', { name: 'Take Page 3' }).check();
	await apply(page);
	await expect(refineDialog(page)).toBeHidden();
	await expect.poll(() => storedPhotos(page, recipe.id)).toBe(3);
	await undo(page);
	await expect.poll(() => storedPhotos(page, recipe.id)).toBe(0);
	await expect(page.locator('[data-changed]')).toHaveCount(0);
});

test(
	'the phone sheet keeps its height from the input to the wait',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		const { seen } = await stubAnswers(page);
		await editFixture(page);
		await openRefine(page);
		await field(page).fill('Six rolls.');
		await expect(field(page)).toHaveValue('Six rolls.');
		// No fly-in under reduced motion: the sheet stands where it opened.
		const place = async () => {
			const box = (await refineDialog(page).boundingBox())!;
			return [Math.round(box.y), Math.round(box.height)];
		};
		const input = await place();
		await refineDialog(page).getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await expect(refineDialog(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
		await expect.poll(place).toEqual(input);
	}
);

for (const kinds of [2, 3])
	test(
		`at 1440 a finished wait's tally of ${kinds} kinds stays inside the photo column`,
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await page.setViewportSize({ width: 1440, height: 900 });
			const { seen, finish } = await stubAnswers(page);
			const recipe = await editFixture(page);
			await openRefine(page);
			await sendNote(page);
			await expect.poll(() => seen.held.length).toBe(1);
			const result = resultOf(sse('happy'));
			// Two kinds: Words, New and Changed. Three: Removed too, the words still there.
			const kept = <T extends { op: string }>(list: T[]) =>
				kinds === 3 ? list : list.filter((c) => c.op !== 'delete');
			const answer = {
				...result.answer,
				ingredients: kept(result.answer.ingredients),
				steps: kept(result.answer.steps),
				tags: kept(result.answer.tags)
			};
			const sent = { ...result.recipe, title: recipe.title, tags: recipe.tags };
			await finish(`event: refine\ndata: ${JSON.stringify({ recipe: sent, answer })}\n\n`);
			const d = refineDialog(page);
			await expect(
				d.getByRole('button', { name: 'Review suggestions', exact: true })
			).toBeVisible();
			const tally = d.locator('[data-tally]');
			await expect(tally.locator(':scope > div')).toHaveCount(kinds + 1);
			await expect(tally).toContainText('Words');
			if (kinds === 3) await expect(tally).toContainText('Removed');
			// Done, the column narrows to its side width; the tally fits it, and no
			// label is cut: each cell holds its own content.
			await frames(page);
			const fit = () =>
				tally.evaluate((el) => {
					const [own, column] = [el, el.parentElement!].map((e) => e.getBoundingClientRect());
					const cells = [...el.querySelectorAll(':scope > div > div')];
					return {
						inside: own.right <= column.right,
						clipped: cells.filter((c) => c.scrollWidth > c.clientWidth).length
					};
				});
			await expect.poll(fit).toEqual({ inside: true, clipped: 0 });
		}
	);

// ---- Stubbed answers for one look each ----

/** The happy fixture's recipe refined with `answer` alone, its review open. */
async function openReviewOf(page: Page, answer: Partial<RefineAnswer>) {
	const { seen, finish } = await stubAnswers(page);
	const recipe = await editFixture(page);
	await openRefine(page);
	await sendNote(page);
	await expect.poll(() => seen.held.length).toBe(1);
	const result = resultOf(sse('happy'));
	// The note asks for the removals, as the service reads it.
	const full = {
		fields: {},
		ingredients: [],
		steps: [],
		tags: [],
		unreadable: 0,
		removalsAsked: true,
		...answer
	};
	const sent = { ...result.recipe, title: recipe.title, tags: recipe.tags };
	await finish(`event: refine\ndata: ${JSON.stringify({ recipe: sent, answer: full })}\n\n`);
	await toReview(page);
}

test(
	'a review of only deletions has no bulk button and shows its hint',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openReviewOf(page, {
			ingredients: [{ op: 'delete', group: 0, ingredient: 4, check: false }],
			steps: [{ op: 'delete', step: 2 }]
		});
		const r = review(page);
		// A note was sent, which may ask for a removal: each starts on "Remove".
		await expect(r.getByText('2 of 2 selected')).toBeVisible();
		await expect(r.getByRole('button', { name: /^(Select|Deselect) all$/ })).toHaveCount(0);
		// Visible on every size, as nothing else says how to choose.
		await expect(r.getByText('Removals are chosen one by one')).toBeVisible();
		await expect(r.getByRole('button', { name: 'Apply 2' })).toBeVisible();
		await tap(page, 'Remove: Salz', 'Keep');
		await expect(r.getByRole('button', { name: 'Apply 1' })).toBeVisible();
		// A step's "Remove" shows the step itself struck, as "Keep" shows it,
		// never only its number: both tiles of one height.
		const step = pair(page, 'Remove: Step 3');
		const values = step.locator('label > [data-part]:last-child');
		const kept = (await values.first().textContent())!.trim();
		expect(kept).not.toBe('Step 3');
		await expect(step.locator('del')).toHaveText(kept);
		const heights = await step
			.locator('label')
			.evaluateAll((all) => all.map((label) => Math.round(label.getBoundingClientRect().height)));
		expect(heights[0]).toBe(heights[1]);
	}
);

/** The editor's ingredient names, in order. */
const rows = (page: Page) =>
	page
		.getByRole('textbox', { name: 'Ingredient', exact: true })
		.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));

test(
	'a page sent to a one-line recipe changes that line instead of removing it',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// The owner's trace: "200 g Weizenmehl" typed, the page's "250 g Weizenmehl".
		const { recipe: sent } = resultOf(sse('one-line-photo'));
		const recipe = await createRecipe(page, { ...sent, title: `${sent.title} ${uniqueToken()}` });
		// Stubbed first: the editor opens the scans stream as it loads.
		const { seen, finish } = await stubAnswers(page);
		await page.goto(`/recipes/${recipe.slug}/edit`);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('one-line-photo'), recipe));
		await toReview(page);
		const change = pair(page, 'Change: Weizenmehl');
		await expect(picked(page, 'Change: Weizenmehl', 'Before')).toHaveAccessibleName(/200 g/);
		await expect(picked(page, 'Change: Weizenmehl', 'New')).toBeChecked();
		await expect(change).toContainText('250 g');
		await expect(review(page).getByRole('radiogroup', { name: /^Remove:/ })).toHaveCount(0);
	}
);

/** A review of a related add: the page's "Dijon-Senf" after the recipe's "Senf", which the answer deletes. */
async function openRelated(page: Page, removalsAsked: boolean) {
	await openReviewOf(page, {
		ingredients: [
			{
				op: 'add',
				group: 0,
				ingredient: 1,
				value: { quantity: 1, unit: 'TL', name: 'Dijon-Senf', note: null },
				check: false,
				related: 1
			},
			{ op: 'delete', group: 0, ingredient: 1, check: false }
		],
		removalsAsked
	});
}

test('a related line on “Both” applies as it says', { tag: '@desktop-only' }, async ({ page }) => {
	await openRelated(page, true);
	const verb = 'Replace: Senf';
	await expect(pair(page, verb).getByRole('radio')).toHaveCount(3);
	await expect(picked(page, verb, 'Both')).toHaveAccessibleName(/Senf 2 EL \+ Dijon-Senf 1 TL/);
	await tap(page, verb, 'Both');
	await expect(picked(page, verb, 'Both')).toBeChecked();
	await review(page)
		.getByRole('button', { name: /^Apply/ })
		.click();
	await expect(review(page)).toBeHidden();
	expect((await rows(page)).filter((name) => name.includes('Senf'))).toEqual([
		'Senf',
		'Dijon-Senf'
	]);
});

test(
	'the bulk button takes a related line on Both and leaves it on Before',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openRelated(page, true);
		const verb = 'Replace: Senf';
		const r = review(page);
		// Taken by its preselection: "Deselect all" leaves every safe proposal out.
		await r.getByRole('button', { name: 'Deselect all' }).click();
		await expect(picked(page, verb, 'Before')).toBeChecked();
		// "Select all" takes the line without removing the row.
		await r.getByRole('button', { name: 'Select all' }).click();
		await expect(picked(page, verb, 'Both')).toBeChecked();
		await r.getByRole('button', { name: 'Deselect all' }).click();
		await expect(picked(page, verb, 'Before')).toBeChecked();
	}
);

test('a related line starts on New when the removal was asked, else on Both', async ({
	page,
	isMobile
}) => {
	await openRelated(page, false);
	const verb = 'Replace: Senf';
	await expect(picked(page, verb, 'Both')).toBeChecked();
	await expect(review(page).getByText('1 of 1 selected')).toBeVisible();
	// Three tiles side by side on a computer, stacked on a phone.
	const ys = await pair(page, verb)
		.locator('label')
		.evaluateAll((ls) => ls.map((l) => Math.round(l.getBoundingClientRect().top)));
	expect(new Set(ys).size).toBe(isMobile ? 3 : 1);
});

test(
	'an add after an unchanged step quotes that step above it',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openReviewOf(page, {
			steps: [
				{
					op: 'add',
					step: 1,
					text: 'Rundum scharf anbraten, mit Rotwein und Muskat ablöschen.'
				}
			]
		});
		const r = review(page);
		const quote = r.locator('[data-anchor-quote]');
		await expect(quote).toHaveText(/^Step 2: Rundum scharf anbraten/);
		// Step 1 stays in the context line, step 2 is the quote.
		await expect(r.getByText('Step 1\u00a0– unchanged', { exact: true })).toBeVisible();
		const group = r.getByRole('group', { name: 'New step after step 2' });
		await expect(group).toBeVisible();
		expect((await quote.boundingBox())!.y).toBeLessThan((await group.boundingBox())!.y);
	}
);

test(
	'an add after an unchanged first row names it once, in its label',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openReviewOf(page, {
			ingredients: [
				{
					op: 'add',
					group: 0,
					ingredient: 0,
					value: { quantity: 1, unit: 'TL', name: 'Paprika', note: null },
					check: false
				}
			]
		});
		const r = review(page);
		const group = r.getByRole('group', { name: /^New ingredient after / });
		await expect(group).toBeVisible();
		const anchor = (await group.getAttribute('aria-labelledby'))!;
		const label = await r.locator(`[id="${anchor}"]`).innerText();
		const name = label.replace(/^New ingredient after /, '').trim();
		// No "<name> – unchanged" above it: the label names it once.
		await expect(r).not.toContainText(`${name}\u00a0– unchanged`);
	}
);

test(
	'an add after a changed step has no quote: the pair shows the step',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openReviewOf(page, {
			steps: [
				{ op: 'change', step: 1, text: 'Rundum anbraten.' },
				{ op: 'add', step: 1, text: 'Ruhen lassen.' }
			]
		});
		const r = review(page);
		await expect(pair(page, 'Change: Step 2')).toBeVisible();
		await expect(r.getByRole('group', { name: 'New step after step 2' })).toBeVisible();
		await expect(r.locator('[data-anchor-quote]')).toHaveCount(0);
	}
);

test(
	'an unsure split says so under the add until it is adjusted',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await openReviewOf(page, {
			ingredients: [
				{
					op: 'add',
					group: 0,
					ingredient: 4,
					value: { quantity: 1, unit: 'Prise', name: 'Pfeffer', note: 'schwarz' },
					line: '1 Prise Pfeffer schwarz',
					check: true
				}
			]
		});
		const r = review(page);
		const caption = r.getByText('Please check · from “1 Prise Pfeffer schwarz”');
		await expect(caption).toBeVisible();
		await r.getByRole('button', { name: 'Adjust Pfeffer' }).click();
		await r.getByRole('textbox', { name: 'Ingredient' }).fill('Pfeffer, schwarz');
		await r.getByRole('button', { name: 'Done' }).click();
		await expect(caption).toHaveCount(0);
	}
);

test('a time edit keeps its unit beside the value', { tag: '@desktop-only' }, async ({ page }) => {
	await openReviewOf(page, { fields: { prepMinutes: 45 } });
	const r = review(page);
	await r.getByRole('button', { name: 'Adjust new value' }).click();
	const input = r.getByRole('textbox', { name: 'Prep time' });
	await expect(input).toHaveValue('45');
	await expect(r.getByText('min', { exact: true })).toBeVisible();
});

test('a section title stays pinned in its card while its steps scroll under it', async ({
	page
}) => {
	const add = (step: number, text: string) => ({ op: 'add' as const, step, text });
	await openReviewOf(page, {
		steps: [
			{ op: 'change', step: 0, text: 'Rouladen mit Senf bestreichen und mit Speck belegen.' },
			add(0, 'Gewürzgurken längs vierteln.'),
			{ op: 'change', step: 1, text: 'Rundum kräftig anbraten.' },
			add(1, 'Mit Rotwein ablöschen.'),
			add(1, 'Zugedeckt schmoren lassen.'),
			{ op: 'change', step: 2, text: 'Soße abschmecken.' },
			add(2, 'Mit Petersilie bestreuen.')
		]
	});
	const r = review(page);
	const title = r.locator('[data-section-title]', { hasText: 'Steps' });
	// At rest the title sits in its card, not marked pinned, its ground clear.
	await expect(title).not.toHaveAttribute('data-stuck');
	await expect(title).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await r.getByRole('group', { name: /^New step after step 3/ }).scrollIntoViewIfNeeded();
	// Nothing may pull the scroll back: the sheet once revealed the focused title
	// on every measure of the visible area (a resize, a focusout's settle).
	await expect(title).toHaveAttribute('data-stuck', '');
	// A measure now, not a timer that may have run before the scroll.
	await page.evaluate(() => window.dispatchEvent(new Event('resize')));
	await frames(page);
	await expect(title).toHaveAttribute('data-stuck', '');
	await expect(async () => {
		const pinned = await title.evaluate((el) => {
			const scroller = el.closest<HTMLElement>('.overflow-y-auto')!;
			const b = el.getBoundingClientRect();
			const top = Math.max(b.top, scroller.getBoundingClientRect().top) + 2;
			// On top: the rows under it never win the hit test inside its box.
			const points = [
				[b.left + 24, top + 12],
				[b.left + b.width / 2, b.bottom - 2],
				[b.right - 24, b.bottom - 2]
			];
			const span = getComputedStyle(el.firstElementChild!);
			return {
				gap: b.top - scroller.getBoundingClientRect().top,
				onTop: points.every(([x, y]) => el.contains(document.elementFromPoint(x, y))),
				// The ground in the corners outside the curve, the card's fill, the hairline.
				ground: getComputedStyle(el).backgroundColor,
				card: span.backgroundColor,
				hairline: span.borderBottomColor
			};
		});
		// Pinned to its scroller's top (under the dialog's 8px strip); the
		// phone's starts 1px above its edge, so no text peeks over it.
		expect(pinned.gap).toBeGreaterThanOrEqual(-1);
		expect(pinned.gap).toBeLessThan(10);
		expect(pinned.onTop).toBe(true);
		expect(pinned.ground).not.toBe('rgba(0, 0, 0, 0)');
		expect(pinned.card).not.toBe('rgba(0, 0, 0, 0)');
		expect(pinned.hairline).not.toBe('rgba(0, 0, 0, 0)');
		const first = (await pair(page, 'Change: Step 1').boundingBox())!;
		const pinnedAt = (await title.boundingBox())!;
		expect(first.y).toBeLessThan(pinnedAt.y);
	}).toPass();
});

test('a section title leaves with its card, so one title shows at the top at any scroll', async ({
	page
}) => {
	await openHappyReview(page);
	const r = review(page);
	// Every 4px through the review: the titles whose text shows between the
	// scroller's top and a pinned title's bottom, and the titles marked pinned.
	// A title leaving while the next one pins showed an empty title stacked
	// over the new one.
	const most = await r.evaluate(async (root) => {
		const scroller = root
			.querySelector<HTMLElement>('[data-section-title]')!
			.closest<HTMLElement>('.overflow-y-auto')!;
		const titles = [...scroller.querySelectorAll<HTMLElement>('[data-section-title]')];
		const top = scroller.getBoundingClientRect().top;
		// A pinned title's bottom: its sticky inset counts from inside the padding.
		const area =
			top +
			parseFloat(getComputedStyle(scroller).paddingTop) +
			parseFloat(getComputedStyle(titles[0]).top) +
			titles[0].getBoundingClientRect().height;
		let shown = 0;
		let stuck = 0;
		for (let y = 0; y <= scroller.scrollHeight - scroller.clientHeight; y += 4) {
			scroller.scrollTop = y;
			// The mark follows the scroll event.
			await new Promise((done) => requestAnimationFrame(done));
			const texts = titles.filter((t) => {
				// The text itself, without the title's padding.
				const range = document.createRange();
				range.selectNodeContents(t.firstElementChild!);
				const box = range.getBoundingClientRect();
				return Math.min(box.bottom, area) - Math.max(box.top, top) > 1;
			}).length;
			shown = Math.max(shown, texts);
			stuck = Math.max(stuck, titles.filter((t) => t.hasAttribute('data-stuck')).length);
		}
		scroller.scrollTop = 0;
		await new Promise((done) => requestAnimationFrame(done));
		return { shown, stuck, atTop: titles.filter((t) => t.hasAttribute('data-stuck')).length };
	});
	expect(most).toEqual({ shown: 1, stuck: 1, atTop: 0 });
});

test(
	'at 360 the section cards scroll no part of the review sideways',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 780 });
		await openHappyReview(page);
		const r = review(page);
		await expect(r.locator('[data-section-title]').first()).toBeVisible();
		const wide = await r.evaluate((root) => {
			const scroller = root.querySelector<HTMLElement>('[data-sheet-body]')!;
			return {
				page: document.documentElement.scrollWidth - innerWidth,
				sheet: scroller.scrollWidth - scroller.clientWidth
			};
		});
		expect(wide).toEqual({ page: 0, sheet: 0 });
	}
);

test(
	'a text refine after a photo refine waits on its note from the send, no photo',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await page.route(/\/scans\/[^/]+\/photos\/0$/, (route) =>
			route.fulfill({ contentType: 'image/png', body: tinyPng([40, 120, 200]) })
		);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length).toBe(1);
		await d.getByRole('button', { name: 'Let it run' }).click();
		await expect(d).toBeHidden();
		await finish(answerFor(sse('happy'), recipe));
		// The photo refine, never opened, is found again after a reload.
		await page.reload();
		await openRefine(page);
		await d.getByRole('button', { name: 'Back to your input' }).click();
		await d.getByRole('button', { name: 'Back to the photo choice' }).click();
		await d.getByText('Text', { exact: true }).click();
		// The start held open: the wait already stands on what was sent.
		const release = await holdStart(page);
		await sendNote(page, 'Six rolls and parsley.');
		const stage = async () => {
			await expect(d.locator('[data-sheet]')).toHaveText('Six rolls and parsley.');
			await expect(d.getByRole('img', { name: 'Page 1' })).toHaveCount(0);
		};
		await stage();
		release();
		await expect.poll(() => seen.held.length).toBe(1);
		expect(seen.starts[1]).toMatchObject({ mode: 'text' });
		await stage();
		await finish(answerFor(sse('happy'), recipe), 'refine-2');
		await expect(d.getByRole('button', { name: 'Review suggestions', exact: true })).toBeVisible();
		await stage();
	}
);

test(
	'Discard on the done step drops the suggestions after its confirm, the recipe unchanged',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		const servings = page.getByRole('textbox', { name: 'Servings', exact: true });
		const before = await servings.inputValue();
		await openRefine(page);
		await sendNote(page, 'Six rolls and parsley.');
		await expect.poll(() => seen.held.length).toBe(1);
		await finish(answerFor(sse('happy'), recipe));
		const d = refineDialog(page);
		await expect(d.getByRole('button', { name: 'Review suggestions', exact: true })).toBeVisible();
		await d.getByRole('button', { name: 'Discard', exact: true }).click();
		await page
			.getByRole('dialog', { name: 'Discard the suggestions?' })
			.getByRole('button', { name: 'Discard' })
			.click();
		await expect(d).toBeHidden();
		await expect.poll(() => seen.deletes).toEqual(['refine-1']);
		await expect(page.locator('[data-refine-pending]')).toHaveCount(0);
		await expect(page.locator('[data-changed]')).toHaveCount(0);
		await expect(servings).toHaveValue(before);
		await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
			recipe.title
		);
		// Nothing is left to review: "Refine" opens a fresh input.
		await openRefine(page);
		await expect(field(page)).toBeVisible();
	}
);

// Text recognition on the device, for real: the only tests that read a page
// with Tesseract, so the only ones given its time.
test.describe('the device reads the page', { tag: '@ocr' }, () => {
	test.describe.configure({ timeout: 3 * OCR });

	test('pages read as nothing offer “The photo” in one tap, the card in view', async ({ page }) => {
		const { seen } = await stubAnswers(page);
		await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d
			.locator('input[type=file]')
			.first()
			.setInputFiles([
				{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([40, 120, 200]) }
			]);
		await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
		// A refine's pages make no cover: that is the import's.
		await expect(d.getByText('Cover', { exact: true })).toHaveCount(0);
		await d.getByText('Only the text', { exact: true }).click();
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		const card = d.locator('[data-refine-notice="unread-pages"]');
		// Only after the page's sweep, as the import's reading paces it.
		await expect(card).toContainText('No text on the photo “', { timeout: OCR });
		await expect(card).toContainText('Your photo stays here.');
		await expect(card).toBeInViewport();
		await expect(d.locator('#refine-card-title')).toBeFocused();
		expect(seen.starts).toEqual([]);
		await d.getByRole('button', { name: 'Again with “The photo”' }).click();
		await expect.poll(() => seen.starts.map((start) => start.mode)).toEqual(['photo']);
	});

	test(
		'a text-mode photo refine waits on the scan’s text stage: the words boxed, no sweep',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			const { seen } = await stubAnswers(page);
			await editFixture(page);
			await openRefine(page);
			const d = refineDialog(page);
			await d.getByText('Photo', { exact: true }).click();
			await d.locator('input[type=file]').first().setInputFiles([pageJpg]);
			await expect(d.getByRole('button', { name: 'Remove page 1' })).toBeVisible();
			await d.getByText('Only the text', { exact: true }).click();
			const release = await holdStart(page);
			await d.getByRole('button', { name: 'Get suggestions' }).click();
			// Still sending, the wait stands on the sent page, never on an empty note.
			await expect(d.getByRole('img', { name: 'Page 1' })).toBeVisible();
			await expect(d.locator('[data-sheet]')).toHaveCount(0);
			release();
			await expect.poll(() => seen.held.length, { timeout: OCR }).toBe(1);
			expect(seen.starts[0]).toMatchObject({ mode: 'text' });
			// Read whole: nothing for the service to hint.
			expect(seen.starts[0].unreadable).toBeUndefined();
			await expect(d.getByRole('img', { name: 'Page 1' })).toBeVisible();
			await expect.poll(() => d.locator('[data-word]').count()).toBeGreaterThan(10);
			// The wait swept the page while reading it; read and sent, the sweep is gone.
			await expect(d.locator('[data-sheen], [data-gaze]')).toHaveCount(0);
		}
	);

	test(
		'a text-mode photo refine plays the import’s whole sweep, however fast the answer',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			// The sweep is motion: reduced, there is no sheen to wait for.
			await page.emulateMedia({ reducedMotion: 'no-preference' });
			// The answer is there the moment the job is watched. Stubbed first:
			// the editor opens the scans stream as it loads.
			const made: { recipe?: Awaited<ReturnType<typeof editFixture>> } = {};
			await stubRefine(page, () => answerFor(sse('happy'), made.recipe!, true));
			made.recipe = await editFixture(page);
			await openRefine(page);
			const d = refineDialog(page);
			await d.getByText('Photo', { exact: true }).click();
			await d.locator('input[type=file]').first().setInputFiles([pageJpg]);
			await d.getByText('Only the text', { exact: true }).click();
			await d.getByRole('button', { name: 'Get suggestions' }).click();
			await expect(d.locator('[data-sheen]')).toBeVisible({ timeout: OCR });
			// Done never shows while the sheen still sweeps, as the import's does.
			await expect(d.getByRole('button', { name: 'Review suggestions', exact: true })).toHaveCount(
				0
			);
			await expect(d.locator('[data-sheen]')).toHaveCount(0, { timeout: OCR });
			await expect(
				d.getByRole('button', { name: 'Review suggestions', exact: true })
			).toBeVisible();
		}
	);

	test('a page text recognition finds cut off says so on the done step and in the review', async ({
		page,
		isMobile
	}) => {
		if (isMobile) await page.setViewportSize({ width: 390, height: 844 });
		const { seen, finish } = await stubAnswers(page);
		const recipe = await editFixture(page);
		await openRefine(page);
		const d = refineDialog(page);
		await d.getByText('Photo', { exact: true }).click();
		await d.locator('input[type=file]').first().setInputFiles([cutOffPng]);
		await d.getByText('Only the text', { exact: true }).click();
		await d.getByRole('button', { name: 'Get suggestions' }).click();
		await expect.poll(() => seen.held.length, { timeout: OCR }).toBe(1);
		// The device's text recognition found the cut: the service hints it.
		expect(seen.starts[0].unreadable).toBe(true);
		// Quiet while the answer runs: hints show once it is done.
		await expect(aiHints(page)).toHaveCount(0);
		const result = resultOf(answerFor(sse('happy'), recipe, true));
		result.answer.hints = ['unreadable'];
		await finish(`event: refine\ndata: ${JSON.stringify(result)}\n\n`);
		await expect(d.getByRole('button', { name: 'Review suggestions', exact: true })).toBeVisible();
		const text =
			'Please check · Part of the page was unreadable. Compare the amounts with the photo.';
		// Right under "Suggestions written": in the card's head, or under the phone's status row.
		await expect(aiHints(page)).toHaveCount(1);
		await expect(aiHints(page)).toHaveText(text);
		if (isMobile) {
			const status = d.locator('[data-row=status]');
			expect((await status.boundingBox())!.height).toBe(48);
			const [row, hint] = [(await status.boundingBox())!, (await aiHints(page).boundingBox())!];
			expect(hint.y - (row.y + row.height)).toBeLessThan(4);
		}
		await noOverflow(page);
		await toReview(page);
		const r = review(page);
		const hint = r.locator('[data-ai-hints]');
		await expect(hint).toHaveText(text);
		const title = (await r.getByRole('heading', { name: 'Review suggestions' }).boundingBox())!;
		expect((await hint.boundingBox())!.y).toBeLessThan(title.y + title.height + 12);
		await noOverflow(page);
	});
});
