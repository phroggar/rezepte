import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createUser, login, openDialog, openImport, tinyPng, uniqueToken } from './helpers';
import { dialog, pick } from './scan-helpers';

// The AI models are instance-wide, so this file owns them: serial, desktop
// only (the mobile project ignores it). The provider is a fake on loopback
// in this process, so no request leaves the machine.
test.describe.configure({ mode: 'serial' });

/** The test row's result: the dialog's other live regions (a count, the jump bar) are screen-reader only. */
const testResult = (scope: Locator) =>
	scope.getByRole('status').and(scope.locator('div:not(.sr-only)'));

const JOKE = 'Why did the tomato blush? It saw the salad dressing.';
const KEY = `sk-test-${uniqueToken()}`;

// What the fake saw, by path: the Authorization header of each request.
const seen: { path: string; auth: string }[] = [];
// When /slow last tried to answer.
let slowAnswered = 0;
let provider: Server;
let base = '';

// /joke answers with a joke, /apple reads the test image, /blind answers
// without having looked, /refuse turns the key down, /slow jokes late.
test.beforeAll(async () => {
	provider = createServer((req, res) => {
		seen.push({ path: req.url ?? '', auth: req.headers.authorization ?? '' });
		req.resume();
		req.on('end', async () => {
			if (req.url?.startsWith('/slow/')) {
				await new Promise((done) => setTimeout(done, 1500));
				slowAnswered = Date.now();
			}
			if (req.url?.startsWith('/refuse/')) {
				res.writeHead(401, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
				return;
			}
			const reply = req.url?.startsWith('/apple/')
				? 'Apfel'
				: req.url?.startsWith('/blind/')
					? 'I cannot see any image.'
					: JOKE;
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
			res.end('data: [DONE]\n\n');
		});
	});
	await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
	base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
});

test.afterAll(async ({ browser }) => {
	provider.close();
	// Leave the instance without models, as the other files expect it.
	const page = await browser.newPage();
	await login(page);
	for (const kind of ['text', 'image']) await page.request.delete(`/api/v1/settings/ai/${kind}`);
	await page.close();
});

/** Every API response body the page receives, to look for the key in. */
function recordBodies(page: Page): string[] {
	const bodies: string[] = [];
	page.on('response', async (response) => {
		if (!response.url().includes('/api/')) return;
		bodies.push(await response.text().catch(() => ''));
	});
	return bodies;
}

test('only the owner has Settings → AI', async ({ page, browser }) => {
	await login(page);
	await page.goto('/settings/ai');
	await expect(page.getByRole('heading', { name: 'Text model' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'AI', exact: true })).toBeVisible();

	for (const role of ['admin', 'user'] as const) {
		const username = `ai${role}${uniqueToken()}`;
		await createUser(page, { username, role });
		const context = await browser.newContext();
		const other = await context.newPage();
		await login(other, username);
		await other.goto('/settings');
		await expect(other.getByRole('link', { name: 'Notifications' })).toBeVisible();
		await expect(other.getByRole('link', { name: 'AI', exact: true })).toHaveCount(0);
		await other.goto('/settings/ai');
		await expect(other).toHaveURL('/settings');
		expect((await other.request.get('/api/v1/settings/ai')).status()).toBe(403);
		await context.close();
	}
});

test('a keyless model is tested before it is saved', async ({ page }) => {
	await login(page);
	await page.goto('/settings/ai');
	const card = page.getByRole('region', { name: 'Text model' });
	const dialog = await openDialog(page, card.getByRole('button', { name: 'Set up' }));
	await dialog.getByLabel('Base URL').fill(`${base}/joke/v1`);
	await dialog.getByLabel('Model ID').fill('qwen3:4b');
	await dialog.getByRole('button', { name: 'Test connection' }).click();
	await expect(testResult(dialog)).toContainText('Connected');
	await expect(testResult(dialog)).toContainText(JOKE);
	expect(seen.at(-1)).toEqual({ path: '/joke/v1/chat/completions', auth: '' });
	// One button turns into Stop and back, so focus never leaves it.
	await expect(dialog.getByRole('button', { name: 'Test connection' })).toBeFocused();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(card.getByRole('button', { name: 'Set up' })).toBeVisible();
});

test('a test still running when the dialog closes never shows in the next opening', async ({
	page
}) => {
	await login(page);
	await page.goto('/settings/ai');
	const card = page.getByRole('region', { name: 'Text model' });
	let dialog = await openDialog(page, card.getByRole('button', { name: 'Set up' }));
	await dialog.getByLabel('Base URL').fill(`${base}/slow/v1`);
	await dialog.getByLabel('Model ID').fill('qwen3:4b');
	const started = Date.now();
	await dialog.getByRole('button', { name: 'Test connection' }).click();
	await expect(dialog.getByText('Asking qwen3:4b for a joke')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Stop test' })).toBeFocused();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();

	dialog = await openDialog(page, card.getByRole('button', { name: 'Set up' }));
	await dialog.getByLabel('Base URL').fill(`${base}/blind/v1`);
	// The provider has answered the first test by now; its joke must not land.
	await expect.poll(() => slowAnswered > started, { timeout: 10_000 }).toBe(true);
	await page.waitForTimeout(300);
	await expect(testResult(dialog)).toHaveText('');
	await expect(dialog.getByText('Asking qwen3:4b for a joke')).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
});

test('a saved key is never shown and goes only to its own address', async ({ page }) => {
	const bodies = recordBodies(page);
	await login(page);
	await page.goto('/settings/ai');
	const card = page.getByRole('region', { name: 'Text model' });
	let dialog = await openDialog(page, card.getByRole('button', { name: 'Set up' }));
	await dialog.getByLabel('Base URL').fill(`${base}/joke/v1/`);
	await dialog.getByLabel('Model ID').fill('qwen3:4b');
	await dialog.getByLabel('API key').fill(KEY);
	await dialog.getByLabel('Name').fill('Qwen');
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog).toBeHidden();

	await expect(card).toContainText('Qwen');
	await expect(card).toContainText('Key set');
	await expect(card).toContainText(`${base}/joke/v1`);
	await expect(card).toContainText('On your network · Key set');
	// On the owner's own network one scan runs at a time, until the owner says more.
	await expect(card).toContainText('1 AI task at a time');

	// The card's test sends the stored key to the stored address.
	await card.getByRole('button', { name: 'Test connection' }).click();
	await expect(card.getByRole('status')).toContainText('Connected');
	await expect(card.getByRole('status')).toContainText(JOKE);
	expect(seen.at(-1)).toEqual({ path: '/joke/v1/chat/completions', auth: `Bearer ${KEY}` });

	// A new address does not get it: the test goes without, the save asks.
	dialog = await openDialog(page, card.getByRole('button', { name: 'Edit' }));
	await expect(dialog.getByLabel('API key')).toHaveValue('');
	await dialog.getByLabel('Base URL').fill(`${base}/refuse/v1`);
	await dialog.getByRole('button', { name: 'Test connection' }).click();
	await expect(testResult(dialog)).toContainText('The service refused (401)');
	await expect(testResult(dialog)).toContainText('Incorrect API key provided');
	expect(seen.at(-1)).toEqual({ path: '/refuse/v1/chat/completions', auth: '' });
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog).toContainText('The stored key belongs to the previous address.');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();

	// The image model takes the text model's connection over, its key too,
	// which stays in the service: the field stays empty and the test uses it.
	const imageCard = page.getByRole('region', { name: 'Image model' });
	dialog = await openDialog(page, imageCard.getByRole('button', { name: 'Set up' }));
	await dialog.getByRole('button', { name: 'From the text model' }).click();
	await expect(dialog.getByLabel('Base URL')).toHaveValue(`${base}/joke/v1`);
	await expect(dialog.getByLabel('API key')).toHaveValue('');
	await expect(dialog.getByRole('button', { name: 'From the text model' })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Test connection' }).click();
	await expect(testResult(dialog)).toContainText('This model does not read images.');
	expect(seen.at(-1)).toEqual({ path: '/joke/v1/chat/completions', auth: `Bearer ${KEY}` });
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(imageCard).toContainText('Key set');
	await page.request.delete('/api/v1/settings/ai/image');

	expect(await page.content()).not.toContain(KEY);
	expect(bodies.length).toBeGreaterThan(0);
	expect(bodies.filter((body) => body.includes(KEY))).toEqual([]);
});

test('an image model that does not look at the picture is named', async ({ page }) => {
	await login(page);
	await page.goto('/settings/ai');
	const card = page.getByRole('region', { name: 'Image model' });
	const dialog = await openDialog(page, card.getByRole('button', { name: 'Set up' }));
	await dialog.getByLabel('Base URL').fill(`${base}/blind/v1`);
	await dialog.getByLabel('Model ID').fill('qwen3:4b');
	await dialog.getByRole('button', { name: 'Test connection' }).click();
	await expect(testResult(dialog)).toContainText('This model does not read images.');
	await expect(testResult(dialog)).toContainText('It answered: “I cannot see any image.”');
	await dialog.getByLabel('Base URL').fill(`${base}/apple/v1`);
	await dialog.getByRole('button', { name: 'Test connection' }).click();
	await expect(testResult(dialog)).toContainText('Read “Apfel” in the test image.');
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog).toBeHidden();
	// Without a name the card, like members, sees the model ID.
	await expect(card.locator('dd').first()).toHaveText('qwen3:4b');
});

test('the import dialog names the saved models', async ({ page }) => {
	await login(page);
	await openImport(page);
	const d = dialog(page);
	await d.getByRole('radio', { name: 'Photo' }).click();
	await pick(page, [{ name: 'page.png', mimeType: 'image/png', buffer: tinyPng([240, 230, 210]) }]);
	// Saved above: the text model named Qwen, the image model without a name.
	await expect(d.getByRole('radio', { name: /The photo/ })).toContainText(/qwen3:4b\s*local/);
	await expect(d.getByRole('radio', { name: /Only the text/ })).toContainText(/Qwen\s*local/);
});

test('Remove clears a model', async ({ page }) => {
	await login(page);
	await page.goto('/settings/ai');
	// The image model first: while it is set, the text card shows it.
	for (const name of ['Image model', 'Text model']) {
		const card = page.getByRole('region', { name });
		await card.getByRole('button', { name: 'Remove' }).click();
		// Asked first, with what the instance loses.
		const ask = page.getByRole('dialog', { name: `Remove ${name}?` });
		await expect(ask).toContainText('Rezepte forgets its address');
		await ask.getByRole('button', { name: 'Remove' }).click();
		await expect(card.getByRole('button', { name: 'Set up' })).toBeVisible();
		await expect(card).toContainText('Off');
	}
	const settings = await (await page.request.get('/api/v1/settings')).json();
	expect(settings.ai).toEqual({ text: null, image: null });
});

test('without a text model the image model reads the text and lends its connection', async ({
	page
}) => {
	await login(page);
	const save = (kind: string, data: object) =>
		page.request.put(`/api/v1/settings/ai/${kind}`, { data });
	await save('image', { name: 'Claude', baseUrl: `${base}/joke/v1`, model: 'vision', key: KEY });
	await page.goto('/settings/ai');
	const card = page.getByRole('region', { name: 'Text model' });
	await expect(card).toContainText('Uses the image model');
	await expect(card).toContainText('Claude');
	// Its test asks the image model for the joke, the key staying on the service.
	await card.getByRole('button', { name: 'Test connection' }).click();
	await expect(card.getByRole('status')).toContainText(JOKE);
	expect(seen.at(-1)).toEqual({ path: '/joke/v1/chat/completions', auth: `Bearer ${KEY}` });

	// Its own model on the same service: only the model ID is left to type,
	// and the focus waits there.
	const dialog = await openDialog(page, card.getByRole('button', { name: 'Set up', exact: true }));
	await dialog.getByRole('button', { name: 'From the image model' }).click();
	await expect(dialog.getByLabel('Base URL')).toHaveValue(`${base}/joke/v1`);
	await expect(dialog.getByLabel('Model ID')).toBeFocused();
	await expect(dialog.getByLabel('Model ID')).toHaveValue('');
	await dialog.getByLabel('Model ID').fill('small');
	await dialog.getByRole('button', { name: 'Test connection' }).click();
	await expect(testResult(dialog)).toContainText('Connected');
	expect(seen.at(-1)).toEqual({ path: '/joke/v1/chat/completions', auth: `Bearer ${KEY}` });
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(card).toContainText('small');
	await expect(card).not.toContainText('Text and photos go to the same model.');

	// The same model twice is said calmly, and the text model can go.
	await save('text', { name: '', baseUrl: `${base}/joke/v1`, model: 'vision', keyFrom: 'image' });
	await page.reload();
	await expect(card).toContainText('Text and photos go to the same model.');
	await card.getByRole('button', { name: 'Use the image model for text' }).click();
	await expect(card).toContainText('Uses the image model');
	// The image model's limit, picked in its dialog, counts for the whole instance.
	const imageCard = page.getByRole('region', { name: 'Image model' });
	await expect(imageCard).toContainText('1 AI task at a time');
	const edit = await openDialog(page, imageCard.getByRole('button', { name: 'Edit' }));
	// Never set, it stays Auto: the card says what Auto comes to.
	await expect(edit.getByRole('radio', { name: 'Auto' })).toBeChecked();
	await edit.getByRole('radio', { name: '4' }).click();
	await edit.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(edit).toBeHidden();
	await expect(imageCard).toContainText('4 AI tasks at a time');
	expect(
		(await save('image', { baseUrl: `${base}/joke/v1`, model: 'vision', scans: 6 })).status()
	).toBe(422);
	await page.request.delete('/api/v1/settings/ai/image');
});
