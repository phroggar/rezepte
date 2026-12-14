import { expect, test, type Locator } from '@playwright/test';
import {
	addDiaryEntry,
	createRecipe,
	createUser,
	frames,
	loadFixture,
	loginFresh,
	openFromPeopleList,
	search,
	setOwnAvatarViaApi,
	signIn,
	tinyPng,
	TOAST,
	uniqueToken
} from './helpers';

test('shows the picture in the profile and falls back when it fails', async ({ page }) => {
	const name = `pic${uniqueToken()}`.toLowerCase();
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	await signIn(page, name);
	const avatarId = await setOwnAvatarViaApi(page, tinyPng([30, 140, 90]));

	await page.goto('/settings');
	const img = page.locator(`img[src$="/${avatarId}.jpg"]:visible`).first();
	// `:visible` because the desktop top bar's menu trigger is hidden on a phone.
	await expect(img).toBeVisible();

	// A picture that cannot load must not leave a broken-image icon.
	await page.route(`**/avatars/**`, (route) => route.fulfill({ status: 404 }));
	const failed = page.waitForResponse((r) => r.url().includes('/avatars/') && r.status() === 404);
	await page.reload();
	await failed;
	await expect(
		page.getByText(name.charAt(0).toUpperCase(), { exact: true }).locator('visible=true').first()
	).toBeVisible();
	await frames(page);
	await expect(page.locator(`img[src$="/${avatarId}.jpg"]:visible`)).toHaveCount(0);
});

test('crops and sets the own picture, then removes it', async ({ page }) => {
	const name = `crop${uniqueToken()}`.toLowerCase();
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	await signIn(page, name);
	await page.goto('/settings');

	// Without a photo the camera on the circle opens the file picker at once.
	const chooser = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Add photo' }).click();
	await (
		await chooser
	).setFiles({
		name: 'me.png',
		mimeType: 'image/png',
		buffer: tinyPng([200, 60, 60])
	});
	const dialog = page.getByRole('dialog', { name: 'Crop the photo' });
	await expect(dialog).toBeVisible();
	// tinyPng is 64 px, the smallest the service takes, so the test keeps
	// zoom 1: any zoom would cut the square below 64 px and earn a 422.
	await expect(dialog.getByRole('application', { name: 'Photo section' })).toBeVisible();
	const put = page.waitForRequest(
		(r) => r.method() === 'PUT' && r.url().includes('/auth/me/avatar?crop=')
	);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await put;
	await expect(dialog).toBeHidden();
	// By its own file: the color picker's holders line shows other people's
	// faces, and some of them have pictures too.
	const me = (await (await page.request.get('/api/v1/auth/me')).json()) as { id: string };
	const own = page.locator(`img[src^="/avatars/${me.id}/"]:visible`);
	await expect(own.first()).toBeVisible();
	// The badge became a menu trigger; focus stayed on it.
	await expect(page.getByRole('button', { name: 'Change photo' })).toBeFocused();

	// With one, the camera opens a menu: change or remove.
	await page.getByRole('button', { name: 'Change photo' }).click();
	await expect(page.getByRole('menuitem', { name: 'Change photo' })).toBeVisible();
	await page.getByRole('menuitem', { name: 'Remove photo' }).click();
	await expect(page.getByText('Photo removed')).toBeVisible();
	await expect(own).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add photo' })).toBeFocused();
});

test('a removed picture comes back with Undo, and goes once its toast closes', async ({ page }) => {
	const name = `undo${uniqueToken()}`.toLowerCase();
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	await signIn(page, name);
	const avatarId = await setOwnAvatarViaApi(page, tinyPng([90, 60, 200]));
	// The toast's own timer, which holds the delete, runs on the page clock.
	await page.clock.install();
	await page.goto('/settings');
	const img = page.locator(`img[src$="/${avatarId}.jpg"]:visible`).first();
	await expect(img).toBeVisible();
	// Paused: under load the Undo click may land seconds later, never past the toast.
	await page.clock.pauseAt(Date.now() + 1000);
	const deletes: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'DELETE' && r.url().includes('/auth/me/avatar')) deletes.push(r.url());
	});

	// Gone from the screen at once; Undo brings it back and sends nothing.
	await page.getByRole('button', { name: 'Change photo' }).click();
	await page.getByRole('menuitem', { name: 'Remove photo' }).click();
	await expect(img).toHaveCount(0);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(img).toBeVisible();
	// Sonner unmounts a dismissed toast on a short timer of its own.
	await page.clock.runFor(1000);
	await expect(page.getByText('Photo removed')).toBeHidden();
	// Past the toast's lifetime: an Undo that left the delete armed sends it now.
	await page.clock.fastForward(TOAST);
	// Frames wait on the paused clock: running it renders them.
	await page.clock.runFor(100);
	expect(deletes).toEqual([]);

	// Left alone, the toast closes and the delete goes out.
	await page.getByRole('button', { name: 'Change photo' }).click();
	await page.getByRole('menuitem', { name: 'Remove photo' }).click();
	await expect(page.getByText('Photo removed')).toBeVisible();
	const sent = page.waitForRequest(
		(r) => r.method() === 'DELETE' && r.url().includes('/auth/me/avatar')
	);
	// Off the toast, so hovering does not hold its timer.
	await page.mouse.move(0, 0);
	await page.clock.fastForward(TOAST);
	await sent;
	await page.reload();
	await expect(page.getByRole('button', { name: 'Add photo' })).toBeVisible();
	await expect(page.locator(`img[src$="/${avatarId}.jpg"]:visible`)).toHaveCount(0);
});

test('a second file is cropped by its own size', async ({ page }) => {
	const name = `swap${uniqueToken()}`.toLowerCase();
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	await signIn(page, name);
	await page.goto('/settings');
	const input = page.locator('input[type=file]');
	const dialog = page.getByRole('dialog', { name: 'Crop the photo' });

	// A tall file centers with a vertical offset that a wide file cannot take.
	await input.setInputFiles({
		name: 'tall.png',
		mimeType: 'image/png',
		buffer: tinyPng([200, 60, 60], 64, 256)
	});
	await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();

	await input.setInputFiles({
		name: 'wide.png',
		mimeType: 'image/png',
		buffer: tinyPng([60, 60, 200], 256, 64)
	});
	const put = page.waitForRequest(
		(r) => r.method() === 'PUT' && r.url().includes('/auth/me/avatar?crop=')
	);
	await dialog.getByRole('button', { name: 'Save' }).click();
	const [x, y, size] = new URL((await put).url()).searchParams.get('crop')!.split(',').map(Number);
	// The wide file's centered square: a quarter of its width, all of its height.
	expect(y).toBe(0);
	expect(size).toBe(1);
	expect(x).toBeCloseTo(0.375, 3);
	await expect(dialog).toBeHidden();
});

test('the magnifiers zoom in steps and stop at the ends', async ({ page }) => {
	const name = `zoom${uniqueToken()}`.toLowerCase();
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	await signIn(page, name);
	await page.goto('/settings');
	await page.locator('input[type=file]').setInputFiles({
		name: 'square.png',
		mimeType: 'image/png',
		buffer: tinyPng([60, 140, 90], 256, 256)
	});
	const dialog = page.getByRole('dialog', { name: 'Crop the photo' });
	const zoomOut = dialog.getByRole('button', { name: 'Zoom out' });
	const zoomIn = dialog.getByRole('button', { name: 'Zoom in' });
	const slider = dialog.getByRole('slider', { name: 'Zoom' });
	await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
	await expect(zoomOut).toBeDisabled();
	await expect(slider).toHaveAttribute('aria-valuetext', '100%');

	await zoomIn.click();
	await zoomIn.click();
	await expect(slider).toHaveAttribute('aria-valuetext', '200%');
	await expect(zoomOut).toBeEnabled();
	// The rest by keyboard: at the end the button is only aria-disabled, so
	// the focus stays on it and one press too many changes nothing.
	await zoomIn.focus();
	for (let i = 0; i < 5; i++) await zoomIn.press('Enter');
	await expect(slider).toHaveAttribute('aria-valuetext', '400%');
	await expect(zoomIn).toBeDisabled();
	await expect(zoomIn).toBeFocused();
	await zoomOut.click();
	await zoomOut.click();
	await zoomOut.click();
	await zoomOut.click();

	// Zoom 2 shows half the shorter side, centered.
	const put = page.waitForRequest(
		(r) => r.method() === 'PUT' && r.url().includes('/auth/me/avatar?crop=')
	);
	await dialog.getByRole('button', { name: 'Save' }).click();
	const [x, y, size] = new URL((await put).url()).searchParams.get('crop')!.split(',').map(Number);
	expect(size).toBeCloseTo(0.5, 3);
	expect(x).toBeCloseTo(0.25, 3);
	expect(y).toBeCloseTo(0.25, 3);
});

test('a file over 10 MB is refused before the dialog', async ({ page }) => {
	await signIn(page);
	await page.goto('/settings');
	await page.locator('input[type=file]').setInputFiles({
		name: 'big.png',
		mimeType: 'image/png',
		buffer: Buffer.alloc(10 * 1024 * 1024 + 1)
	});
	await expect(page.getByText('That photo is larger than 10 MB.')).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Crop the photo' })).toHaveCount(0);
});

test("the owner sets another account's picture", async ({ page }) => {
	const name = `other${uniqueToken()}`.toLowerCase();
	await signIn(page);
	const user = await createUser(page, { username: name, role: 'user' });
	await page.goto('/settings/users');
	const row = page
		.getByRole('region', { name: 'People' })
		.getByRole('listitem')
		.filter({ has: page.getByText(name, { exact: true }) });
	await openFromPeopleList(row);
	// The camera's menu hands its pick to this input; setting it directly
	// skips the system file dialog.
	const head = page.getByRole('region', { name, exact: true });
	await expect(head.getByRole('button', { name: 'Add photo' })).toBeVisible();
	await head.locator('input[type=file]').setInputFiles({
		name: 'x.png',
		mimeType: 'image/png',
		buffer: tinyPng([60, 60, 200])
	});
	const crop = page.getByRole('dialog', { name: 'Crop the photo' });
	await crop.getByRole('button', { name: 'Save' }).click();
	await expect(crop).toBeHidden();
	await expect(head.locator(`img[src^="/avatars/${user.id}/"]`).first()).toBeVisible();
});

test('opens the author card from a recipe card and filters by author', async ({ page }) => {
	const token = uniqueToken();
	await signIn(page);
	const recipe = await createRecipe(page, { ...loadFixture(0), title: `Card ${token}` });
	await page.goto('/');
	await search(page, token);
	const card = page.getByRole('article', { name: recipe.title });
	await card.getByRole('button', { name: /Added by/ }).click();
	const link = page.getByRole('link', { name: /Recipes by/ });
	await expect(link).toBeVisible();
	await link.click();
	await expect(page).toHaveURL(/\?author=admin/);
	// The card stays in the filtered list; its popover must not stay open over it.
	await expect(card).toBeVisible();
	await expect(link).toBeHidden();
});

test('a picture fills its whole circle', async ({ page }) => {
	const name = `fill${uniqueToken()}`.toLowerCase();
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	await signIn(page, name);
	const avatarId = await setOwnAvatarViaApi(page, tinyPng([30, 140, 90]));

	await page.goto('/settings');
	const img = page.locator(`img[src$="/${avatarId}.jpg"]:visible`).first();
	await expect(img).toBeVisible();
	// Width, height and bottom edge against the circle's, until the picture has its size.
	await expect
		.poll(async () => {
			const pic = (await img.boundingBox())!;
			const circle = (await img.locator('..').boundingBox())!;
			return [
				pic.width - circle.width,
				pic.height - circle.height,
				pic.y + pic.height - (circle.y + circle.height)
			].every((d) => Math.abs(d) < 0.5);
		})
		.toBe(true);
});

/** The outline around the circle holding `img`, and the color it should have. */
function ring(img: Locator, tone: string) {
	return img.locator('..').evaluate((el, tone) => {
		const probe = document.createElement('span');
		probe.style.color = `var(${tone})`;
		document.body.append(probe);
		const want = getComputedStyle(probe).color;
		probe.remove();
		const cs = getComputedStyle(el);
		return {
			style: cs.outlineStyle,
			width: cs.outlineWidth,
			offset: cs.outlineOffset,
			matches: cs.outlineColor === want
		};
	}, tone);
}

test('a photo is ringed in its color from md up, a small mark is not', async ({ page }) => {
	const name = `ring${uniqueToken()}`.toLowerCase();
	await signIn(page);
	await createUser(page, { username: name, role: 'user' });
	await signIn(page, name);
	const avatarId = await setOwnAvatarViaApi(page, tinyPng([30, 140, 90]));
	const me = (await (await page.request.get('/api/v1/auth/me')).json()) as { color: string };
	const tone = `--color-user-${me.color}-foreground`;
	const recipe = await createRecipe(page, { ...loadFixture(0), title: `Ring ${uniqueToken()}` });
	await addDiaryEntry(page, recipe.id, 'Ringed or not?');
	const pic = (scope: Locator) => scope.locator(`img[src$="/${avatarId}.jpg"]:visible`).first();

	// The profile head: past its 4px cut-out, a 2.5px ring - which Chrome
	// floors to whole device pixels, 2px on this 1x screen.
	await page.goto('/settings');
	await expect(pic(page.locator('main'))).toBeVisible();
	const head = await ring(pic(page.locator('main')), tone);
	expect(head).toMatchObject({ style: 'solid', offset: '4px', matches: true });
	expect(parseFloat(head.width)).toBeGreaterThanOrEqual(2);

	// A diary entry's 28px mark stays plain.
	await page.goto(`/recipes/${recipe.slug}`);
	await page.getByRole('tab', { name: /^Comments/ }).click();
	const small = pic(page.getByRole('tabpanel', { name: /^Comments/ }));
	await expect(small).toBeVisible();
	expect((await ring(small, tone)).style).toBe('none');
});

test('a mark in a line of text grows with the text', async ({ page }) => {
	// A recipe of a person of its own, whose mark nobody else changes.
	const name = await loginFresh(page);
	const recipe = await createRecipe(page, { ...loadFixture(0), title: `Grow ${uniqueToken()}` });
	await page.goto(`/recipes/${recipe.slug}`);
	// The colophon's "Added by" face: an `xs` mark beside the name.
	const mark = page
		.locator('main footer')
		.getByRole('button', { name })
		.locator('span[aria-hidden="true"]')
		.first();
	await expect(mark).toBeVisible();
	await expect.poll(async () => Math.round((await mark.boundingBox())!.width)).toBe(20);
	// Android's 200% font size grows px text: the circle follows its letter.
	await page.addStyleTag({ content: ':root { --text-micro: 24px }' });
	await expect.poll(async () => Math.round((await mark.boundingBox())!.width)).toBe(40);
});
