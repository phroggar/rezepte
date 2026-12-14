import { expect, test, type Page } from '@playwright/test';
import type { Settings } from '../src/lib/api/settings';
import { createUser, footGaps, frames, login, openImport, tinyPng, uniqueToken } from './helpers';
import { dialog, pick, stubAi } from './scan-helpers';

// The photo side of the import dialog: pages as tiles, and what goes to the
// AI. The models come from a stubbed `get-settings`; the scan itself is not
// started here.

const page1 = { name: 'page-1.png', mimeType: 'image/png', buffer: tinyPng([240, 230, 210]) };
const page2 = { name: 'page-2.png', mimeType: 'image/png', buffer: tinyPng([200, 190, 170]) };
const broken = { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a photo') };

async function openPhotoSide(page: Page) {
	await openImport(page);
	await dialog(page).getByRole('radio', { name: 'Photo' }).click();
	await expect(dialog(page).getByText('Photograph the recipe page')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

// The AI stub awaits `route.fetch()`; it must not outlive the page.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

// A phone shows each side at its own height.
test(
	'from md the side switch keeps the dialog in place',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await stubAi(page, { text: { name: 'Qwen', local: true }, image: null });
		await openImport(page);
		const d = dialog(page);
		const box = async () => {
			const b = (await d.boundingBox())!;
			return [Math.round(b.y), Math.round(b.height)];
		};
		// Right after the opening, before the photo side's chunk may be in: its
		// stand-in already holds the picker's room.
		await expect(d.getByRole('radio', { name: 'Link or text' })).toBeChecked();
		await frames(page);
		const opened = await box();
		await d.getByRole('radio', { name: 'Photo' }).click();
		await expect(d.getByText('Photograph the recipe page')).toBeVisible();
		await expect.poll(box).toEqual(opened);
		// The text side stays laid out, out of reach: one submit, its field hidden.
		await expect(d.getByRole('button', { name: 'Scan', exact: true })).toHaveCount(1);
		await expect(d.locator('#import-field')).toBeHidden();
		await d.getByRole('radio', { name: 'Link or text' }).click();
		await expect(d.locator('#import-field')).toBeVisible();
		await expect.poll(box).toEqual(opened);
	}
);

// A phone mounts the photo side only while it shows.
test(
	'an image pasted on the text side adds no page',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await stubAi(page, { text: { name: 'Qwen', local: true }, image: null });
		await openImport(page);
		const d = dialog(page);
		await expect(d.getByText('Photograph the recipe page')).toBeAttached();
		await d.locator('#import-field').evaluate(
			(field, bytes) => {
				const data = new DataTransfer();
				data.items.add(new File([new Uint8Array(bytes)], 'page.png', { type: 'image/png' }));
				field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
			},
			[...page1.buffer]
		);
		await d.getByRole('radio', { name: 'Photo' }).click();
		await expect(d.getByText('Photograph the recipe page')).toBeVisible();
		await expect(d.getByRole('img', { name: /^Page \d$/ })).toHaveCount(0);
	}
);

test('pages become numbered tiles, an unreadable one is refused', async ({ page, isMobile }) => {
	await stubAi(page, {
		text: { name: 'Qwen', local: true },
		image: { name: 'GPT-4.1 mini', local: false }
	});
	await openPhotoSide(page);
	await pick(page, [page1, broken, page2]);

	const d = dialog(page);
	await expect(d.getByRole('heading', { name: 'Scan recipe' })).toBeVisible();
	await expect(d.getByRole('img', { name: /^Page \d$/ })).toHaveCount(2);
	await expect(d.getByRole('alert')).toHaveText('We couldn’t read one photo. Try another one.');
	await expect(d.getByText('Cover', { exact: true })).toBeVisible();

	// Photo mode is the default, naming its model and where the photos go.
	await expect(d.getByRole('radio', { name: /The photo/ })).toBeChecked();
	// One line, under the cards or over the phone's Scan bar: "the cloud",
	// with the model on its card.
	await expect(d.getByText('Your photos go to the cloud.').filter({ visible: true })).toBeVisible();
	// A cloud line carries the cloud, never a lock: it promises no safety.
	const privacy = (text: RegExp) =>
		d.locator('p', { hasText: text }).filter({ visible: true }).locator('svg');
	await expect(privacy(/^\s*Your photos go to/)).toHaveClass(/lucide-cloud/);
	// Beside the choice the pages share its top and bottom edges: the cover
	// with the first card, the tray's last row with the Scan button.
	if (!isMobile) {
		const edges = async () => {
			const [tray, card, scan] = await Promise.all([
				d.locator('#scan-side ol').boundingBox(),
				d.getByRole('radio', { name: /The photo/ }).boundingBox(),
				d.getByRole('button', { name: 'Scan', exact: true }).boundingBox()
			]);
			return [
				Math.round(tray!.y - card!.y),
				Math.round(tray!.y + tray!.height - (scan!.y + scan!.height))
			];
		};
		await expect.poll(edges).toEqual([0, 0]);
	}
	// Switching ways changes no height: not the dialog, not the rows, and on a
	// phone not the sheet's scroll area over the Scan bar.
	const heights = () =>
		page.evaluate(() => {
			const box = (el: Element | null | undefined) => el?.getBoundingClientRect().height;
			const dialog = document.querySelector('[role=dialog]');
			const rows = dialog?.querySelectorAll('[role=radiogroup] [role=radio]');
			const scroller = [...(dialog?.querySelectorAll('*') ?? [])].find((el) =>
				/auto|scroll/.test(getComputedStyle(el).overflowY)
			);
			return [
				box(dialog),
				...[...(rows ?? [])].map((row) => box(row.parentElement)),
				scroller?.clientHeight
			];
		});
	// Under reduced motion the refusal is in place once it shows.
	await frames(page);
	const before = await heights();
	expect(before).toHaveLength(4);
	await d.getByRole('radio', { name: /Only the text/ }).click();
	await expect(d.getByRole('radio', { name: /Only the text/ })).toBeChecked();
	await expect.poll(heights).toEqual(before);
	await expect(
		d.getByText('Text and photos stay in your network.').filter({ visible: true })
	).toBeVisible();
	await expect(privacy(/^\s*Text and photos stay/)).toHaveClass(/lucide-lock/);
	await expect(d.getByRole('button', { name: 'Scan', exact: true })).toBeEnabled();

	// The choice is remembered on the device.
	await page.reload();
	await openPhotoSide(page);
	await pick(page, [page1]);
	await expect(d.getByRole('radio', { name: /Only the text/ })).toBeChecked();

	// The last page removed, the picker is back and has the focus.
	await d.getByRole('button', { name: 'Remove page 1' }).click();
	await expect(d.getByRole('img', { name: /^Page \d$/ })).toHaveCount(0);
	await expect(d.getByRole('button', { name: /^(Upload photo|Camera)$/ })).toBeFocused();
});

test('each side keeps its own height; the foot sits 20px from its line and the edge', async ({
	page,
	isMobile
}) => {
	await stubAi(page, { text: { name: 'Qwen', local: true }, image: null });
	await openImport(page);
	const d = dialog(page);
	const foot = () => footGaps(d, 'Cancel');
	await expect.poll(foot).toEqual([20, 20, 0, 0]);
	// The field's edge: solid on a phone, dashed where a link can be dropped.
	await expect(d.locator('[data-limit-box]')).toHaveCSS(
		'border-top-style',
		isMobile ? 'solid' : 'dashed'
	);
	// Where the text goes only while the AI gets it: not with the AI off,
	// not for a link the service fetches.
	const home = d.locator('p', { hasText: 'Your text stays in your network.' });
	// Looked for once the AI's models have answered: the switch shows with them.
	const ai = d.getByRole('switch', { name: 'AI writes the recipe' });
	await expect(ai).toBeVisible();
	await expect(home).toHaveCount(0);
	await d.getByRole('textbox').fill('https://example.com/soup');
	// A link imports as it is: the switch goes off with it.
	await expect(ai).not.toBeChecked();
	await expect(home).toHaveCount(0);
	await expect(d.getByText('local', { exact: true })).toHaveCount(0);
	await d.getByRole('textbox').fill('');
	await d.getByRole('radio', { name: 'Photo' }).click();
	await expect(d.getByText('Photograph the recipe page')).toBeVisible();
	// The text side is gone, not laid out unseen under the picker.
	await expect(d.getByRole('textbox')).toHaveCount(0);
	await expect.poll(foot).toEqual([20, 20, 0, 0]);
	// Square on a computer; on a phone as tall as its content.
	const zone = async () => {
		const box = (await d.locator('#scan-side > div').first().boundingBox())!;
		return isMobile
			? box.height > 160 && box.height < 260
			: Math.round(box.height) === Math.round(box.width);
	};
	await expect.poll(zone).toBe(true);
	await d.getByRole('radio', { name: 'Link or text' }).click();
	await expect(d.getByRole('textbox')).toBeVisible();
});

test(
	'back returns to the picker and clears the pages',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await stubAi(page, { text: null, image: null });
		await openPhotoSide(page);
		await pick(page, [page1, page2]);
		const d = dialog(page);
		await expect(d.getByRole('img', { name: /^Page \d$/ })).toHaveCount(2);
		// Without AI there is no choice, and the button says what happens.
		await expect(d.getByText('What the AI gets')).toHaveCount(0);
		await expect(d.getByRole('button', { name: 'Recognize text' })).toBeVisible();
		// The column says what the scan does instead, and the owner where to fix it.
		await expect(d.getByText('Without an AI')).toBeVisible();
		await expect(d.getByRole('link', { name: 'Set up an AI in Settings' })).toBeVisible();
		await d.getByRole('button', { name: 'Back to the photo choice' }).click();
		await expect(d.getByText('Photograph the recipe page')).toBeVisible();
		await expect(d.getByRole('radio', { name: 'Photo' })).toBeChecked();
	}
);

test(
	'a member is pointed to the owner, never to Settings',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		// Settings → AI is the owner's alone: a member who followed the link would get a 403.
		const username = `scanmember${uniqueToken()}`;
		await createUser(page, { username, role: 'user' });
		await login(page, username);
		const d = dialog(page);
		for (const ai of [
			{ text: null, image: null },
			{ text: { name: 'Qwen', local: true }, image: null }
		] satisfies Settings['ai'][]) {
			await stubAi(page, ai);
			await openPhotoSide(page);
			await pick(page, [page1]);
			await expect(d.getByText('Whoever runs Rezepte sets that up.')).toBeVisible();
			await expect(d.getByRole('link', { name: 'Set up an AI in Settings' })).toHaveCount(0);
			await expect(d.locator('a[href$="/settings/ai"]')).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect(d).toBeHidden();
		}
	}
);

test('a single model is stated, not offered', { tag: '@desktop-only' }, async ({ page }) => {
	await stubAi(page, { text: { name: 'Qwen', local: true }, image: null });
	await openPhotoSide(page);
	await pick(page, [page1]);
	const d = dialog(page);
	await expect(d.getByText('Only the text', { exact: true })).toBeVisible();
	await expect(d.getByRole('radio', { name: /Only the text/ })).toHaveCount(0);
	await expect(d.getByRole('button', { name: 'Scan', exact: true })).toBeVisible();
});

test(
	'models that fail to load offer a retry, not the no-AI path',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await page.route('**/api/v1/settings', (route) => route.abort());
		await openPhotoSide(page);
		await pick(page, [page1]);
		const d = dialog(page);
		await expect(d.getByText('We couldn’t load the AI models.')).toBeVisible();
		await expect(d.getByRole('button', { name: 'Scan', exact: true })).toBeDisabled();
		// The text side says so too: its AI switch is missing for the same reason.
		await d.getByRole('button', { name: 'Back to the photo choice' }).click();
		await d.getByRole('radio', { name: 'Link or text' }).click();
		await expect(d.getByText('We couldn’t load the AI models.')).toBeVisible();
		await d.getByRole('radio', { name: 'Photo' }).click();
		await pick(page, [page1]);
		await stubAi(page, { text: { name: 'Qwen', local: true }, image: null });
		await d.getByRole('button', { name: 'Try again' }).click();
		await expect(d.getByText('Only the text', { exact: true })).toBeVisible();
		await expect(d.getByRole('button', { name: 'Scan', exact: true })).toBeEnabled();
	}
);

// The New sheet is the phone's.
test(
	"the phone's New sheet opens the dialog on the photo side",
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await page.getByRole('button', { name: 'New', exact: true }).click();
		await page
			.getByRole('dialog')
			.getByRole('button', { name: /^Scan recipe/ })
			.click();
		await expect(dialog(page).getByRole('radio', { name: 'Photo' })).toBeChecked();
		await expect(dialog(page).getByText('Photograph the recipe page')).toBeVisible();
	}
);
