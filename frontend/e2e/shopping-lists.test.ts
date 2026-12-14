import { expect, test, type Page, type Route } from '@playwright/test';
import {
	createRecipe,
	createUser,
	frames,
	haloRoom,
	isPhone,
	loadFixture,
	signIn,
	uniqueToken,
	signedInAs,
	type Refusal
} from './helpers';
import { stubAi } from './scan-helpers';

// A list is its creator's alone, so each test signs in as a person of its
// own: the desktop and mobile projects run at the same time on one instance.
// German data on purpose - the department sorting reads German and English
// names, and "Zwiebel" and "Kapern" are what it has to place.

// The list import follows the instance's AI model, which ai-settings.test.ts
// sets while this file runs: pinned to none, a test that wants one stubs it.
test.beforeEach(async ({ page }) => {
	await stubAi(page, { text: null, image: null });
});
// A page that reads the settings again as the test ends leaves a stub inside
// route.fetch(); the context's teardown then disposes its response.
test.afterEach(async ({ page }) => {
	await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** The department block headed `label` on the list page. */
const department = (page: Page, label: string) =>
	page
		.locator('section')
		.filter({ has: page.getByRole('heading', { name: new RegExp(`^${label}`) }) });

/** The place's switch, whose Lists segment carries the invitation dot. */
const phone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

/** Where the sides are picked: the switch under the title on a phone, the top bar's segments from `md`. */
const switchOf = (page: Page) =>
	phone(page)
		? page.getByRole('radiogroup', { name: 'Lists or plans' })
		: page.getByRole('banner').getByRole('navigation');

/** "New list" or the import: the top bar's on a desktop, the "+" sheet's on a phone. */
async function startFromLists(page: Page, way: 'new' | 'import') {
	if (phone(page)) {
		await page.getByRole('button', { name: 'New list', exact: true }).click();
		const sheet = page.getByRole('dialog', { name: 'New list' });
		await sheet
			.getByRole('button', { name: way === 'new' ? /Start one yourself/ : /Import/ })
			.click();
		return;
	}
	await page
		.getByRole('banner')
		.getByRole('button', { name: way === 'new' ? 'New list' : 'Import list', exact: true })
		.click();
}

async function newList(page: Page, name: string) {
	await page.goto('/lists');
	await startFromLists(page, 'new');
	await page.getByLabel('Name').fill(name);
	await page.getByRole('button', { name: 'Create list' }).click();
	await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/** Types into the name field alone: the server still reads "2 l Milch" as amount, unit and name. */
async function addFree(page: Page, text: string) {
	await page.getByLabel('What do you need?').fill(text);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(page.getByLabel('What do you need?')).toHaveValue('');
}

test('a person without lists sees the steps, and the button starts one', async ({ page }) => {
	const person = `empty${uniqueToken()}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	await page.goto('/lists');

	await expect(page.getByRole('heading', { level: 2, name: 'No shopping list yet' })).toBeVisible();
	const steps = page.getByRole('list').filter({ hasText: 'Add recipes' });
	await expect(steps.getByRole('listitem')).toHaveText([
		/Start a list/,
		/Add recipes/,
		/Add and share/
	]);
	// The note's own button from md; on a phone the bar's "+" right under it.
	const startEmpty = () =>
		phone(page)
			? startFromLists(page, 'new')
			: page.getByRole('main').getByRole('button', { name: 'New list' }).click();
	if (phone(page))
		await expect(page.getByRole('main').getByRole('button', { name: 'New list' })).toBeHidden();
	await startEmpty();

	// The draft: the name has the caret, "Create" waits for one, and the rest is not there yet.
	await expect(page).toHaveURL(/\/lists\/new$/);
	const name = page.getByLabel('Name');
	await expect(name).toBeFocused();
	await expect(page.getByRole('button', { name: 'Create list' })).toBeDisabled();
	await expect(page.locator('[inert] input[placeholder="What do you need?"]')).toHaveCount(1);

	// Cancel leaves nothing behind, a typed name included.
	await name.fill('Wochenmarkt');
	await page.getByRole('link', { name: 'Cancel' }).filter({ visible: true }).click();
	await expect(page).toHaveURL(/\/lists$/);
	await expect(page.getByRole('heading', { level: 2, name: 'No shopping list yet' })).toBeVisible();

	// Enter creates it, its page replaces the draft, and the caret waits for the first item.
	await startEmpty();
	await page.getByLabel('Name').fill('Wochenmarkt');
	await page.getByLabel('Name').press('Enter');
	await expect(page.getByRole('heading', { level: 1, name: 'Wochenmarkt' })).toBeVisible();
	await expect(page.getByLabel('What do you need?')).toBeFocused();
	await expect(
		page.getByRole('button', { name: 'Share' }).filter({ visible: true }).first()
	).toBeVisible();
	await page.goBack();
	await expect(page).toHaveURL(/\/lists$/);
	await expect(page.getByRole('link', { name: /Wochenmarkt/ })).toBeVisible();
});

test(
	'a rename shows Saved on its button before the dialog closes',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const person = `ren${token}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: person, role: 'user' });
		await signIn(page, person);
		const now = Date.now();
		await page.clock.install({ time: now });
		await newList(page, `Markt ${token}`);

		// A paused clock holds the 420ms green pause, so Saved is seen, not raced.
		await page.clock.pauseAt(now + 30 * 60_000);
		await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
		await page.getByRole('menuitem', { name: 'Rename' }).click();
		const dialog = page.getByRole('dialog', { name: 'Rename' });
		await dialog.getByLabel('Name').fill(`Samstag ${token}`);
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		// Green with its check while the dialog is still open; no toast says it again.
		const saved = dialog.getByRole('button', { name: 'Saved', exact: true });
		await expect(saved).toBeVisible();
		await expect(saved).toHaveClass(/\bbg-success-foreground\b/);
		await expect(dialog.getByRole('status').filter({ hasText: 'Saved' })).toBeAttached();
		await page.clock.runFor(1000);
		await expect(dialog).toBeHidden();
		await expect(page.getByRole('heading', { level: 1, name: `Samstag ${token}` })).toBeVisible();
		await expect(page.locator('[data-sonner-toaster]').getByText(/saved/i)).toHaveCount(0);
	}
);

test(
	"a recipe's servings change, then the dialog closes on the new count",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const person = `srv${token}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: person, role: 'user' });
		await signIn(page, person);
		const title = `Klopse ${token}`;
		const recipe = await createRecipe(page, { ...loadFixture(0, 'de'), title });
		const made = await page.request.post('/api/v1/shopping-lists', { data: { name: 'Markt' } });
		expect(made.ok(), await made.text()).toBe(true);
		const listId = ((await made.json()) as { id: string }).id;
		const added = await page.request.post(`/api/v1/shopping-lists/${listId}/recipes`, {
			data: { recipeId: recipe.id, servings: 2, ingredients: [{ group: 0, index: 0 }] }
		});
		expect(added.ok(), await added.text()).toBe(true);
		await page.goto(`/lists/${listId}`);

		// The recipe's menu heads its group; from `lg` the side column has one too.
		await page.getByRole('radio', { name: 'Recipe' }).click();
		await page
			.getByRole('button', { name: `Actions for ${title}` })
			.first()
			.click();
		await page.getByRole('menuitem', { name: 'Change servings' }).click();
		const dialog = page.getByRole('dialog', { name: 'Change servings' });
		await dialog.getByRole('button', { name: 'More servings' }).click();
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByRole('main').getByText('3 servings').first()).toBeVisible();
	}
);

test('a shopping list fills from a recipe and by hand', async ({ page }) => {
	const token = uniqueToken();
	const person = `shop${token}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	const recipe = await createRecipe(page, { ...loadFixture(0, 'de'), title: `Klopse ${token}` });

	await newList(page, `Woche ${token}`);
	await expect(page.getByText('Nothing on the list yet')).toBeVisible();

	// From the recipe: six servings, without the salt kept at home.
	await page.goto(`/recipes/${recipe.slug}`);
	await page.getByRole('button', { name: 'Add to shopping list' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText('Ingredients · 14 of 14')).toBeVisible();
	const salt = dialog.getByRole('checkbox', { name: 'Salz', exact: true });
	await salt.first().click();
	await salt.last().click();
	const more = dialog.getByRole('button', { name: 'More servings' });
	await more.click();
	await more.click();
	await dialog.getByRole('button', { name: 'Add 12 ingredients' }).click();
	await page.getByRole('button', { name: 'Open list' }).click();
	await expect(page.getByRole('heading', { level: 1, name: `Woche ${token}` })).toBeVisible();

	// Adding it again, the dialog says it is there already.
	await page.goto(`/recipes/${recipe.slug}`);
	await page.getByRole('button', { name: 'Add to shopping list' }).click();
	await expect(
		page.getByRole('dialog').getByText('Already on this list: the amounts will be added to it.')
	).toBeVisible();
	await page.keyboard.press('Escape');
	await page.goto(page.url().replace(/\/recipes\/.*/, '/lists'));
	await page.getByRole('link', { name: new RegExp(`Woche ${token}`) }).click();
	await expect(page.getByRole('heading', { level: 1, name: `Woche ${token}` })).toBeVisible();

	// Scaled to six: 500 g mince for four becomes 750 g.
	await expect(page.getByRole('button', { name: 'Rinderhackfleisch', exact: true })).toBeVisible();
	await expect(page.getByText('750 g', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Salz', exact: true })).toHaveCount(0);

	await addFree(page, '2 l Milch');
	await expect(page.getByRole('button', { name: 'Milch', exact: true })).toBeVisible();
	// Amount and unit in their own fields; the toast names where it was sorted.
	await page.getByLabel('Amount', { exact: true }).fill('1,5');
	await page.getByLabel('Unit', { exact: true }).fill('Becher');
	await page.getByLabel('What do you need?').fill('Joghurt');
	await page.getByLabel('What do you need?').press('Enter');
	await expect(page.getByText('Joghurt sorted under Dairy & chilled')).toBeVisible();
	await expect(department(page, 'Dairy & chilled').getByText('1 ½ Becher')).toBeVisible();
	// "Eier" joins the recipe's "Ei": one row with two amounts.
	await addFree(page, '2 Eier');
	await expect(page.getByRole('button', { name: 'Check off Ei', exact: true })).toHaveCount(1);

	// The recipe view: the recipe's block at its servings, the typed-in one apart.
	await page.getByRole('radio', { name: 'Recipe' }).click();
	await expect(page.getByRole('heading', { level: 2, name: `Klopse ${token}` })).toBeVisible();
	await expect(page.getByText('6 servings', { exact: true }).first()).toBeVisible();
	await expect(page.getByRole('heading', { level: 2, name: 'Without a recipe' })).toBeVisible();
	await page.getByRole('radio', { name: 'Department' }).click();
	await expect(page.getByRole('heading', { level: 2, name: 'Without a recipe' })).toHaveCount(0);

	// Ticked, it moves to Done; "Remove done" takes it off.
	await page.getByRole('button', { name: 'Check off Zwiebel' }).click();
	await expect(page.getByRole('heading', { name: 'Done · 1' })).toBeVisible();
	await page.getByRole('button', { name: 'Remove done' }).click();
	await expect(page.getByText('1 done item removed')).toBeVisible();
	await expect(page.getByRole('heading', { name: /^Done/ })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Check off Zwiebel' })).toHaveCount(0);

	// Moved to the chilled shelf, capers stay there on every list.
	await page.getByRole('button', { name: 'Kapern', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Kapern' });
	await sheet.getByRole('radio', { name: 'Dairy & chilled' }).click();
	// The phone sheet's handle is labeled "Done" too; the footer button is the one with the word.
	await sheet
		.getByRole('button', { name: 'Done', exact: true })
		.filter({ hasText: 'Done' })
		.click();
	await expect(
		department(page, 'Dairy & chilled').getByRole('button', { name: 'Kapern', exact: true })
	).toBeVisible();

	await newList(page, `Markt ${token}`);
	await addFree(page, 'Kapern');
	await expect(
		department(page, 'Dairy & chilled').getByRole('button', { name: 'Kapern', exact: true })
	).toBeVisible();

	// Deleted, the list leaves the overview; the other stays. A press on the
	// place's link preloaded the overview first (a tap preload, kept until a
	// navigation uses it): the delete's own way there must not show that read.
	// (The phone's list page hides the bar.)
	if (!phone(page)) {
		const overview = page.waitForResponse(
			(r) => r.url().endsWith('/api/v1/shopping-lists') && r.request().method() === 'GET'
		);
		await page
			.getByRole('link', { name: /^Lists/ })
			.filter({ visible: true })
			.dispatchEvent('mousedown');
		await overview;
	}
	// Opened from the keyboard, the row the arrows are on is highlighted, not
	// only outlined by the browser's focus ring (MenuItem).
	await page.getByRole('button', { name: 'More actions' }).focus();
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowDown');
	const highlighted = page.getByRole('menuitem').and(page.locator('[data-highlighted]'));
	await expect(highlighted).toHaveCount(1);
	await expect
		.poll(() => highlighted.evaluate((el) => getComputedStyle(el).backgroundColor))
		.not.toBe('rgba(0, 0, 0, 0)');
	await page.getByRole('menuitem', { name: 'Delete list' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page).toHaveURL('/lists');
	await expect(page.getByRole('heading', { level: 3, name: `Woche ${token}` })).toBeVisible();
	await expect(page.getByRole('heading', { level: 3, name: `Markt ${token}` })).toHaveCount(0);

	// The card and the list's header count the same rows ("Ei" and "Eier" are one).
	const card = page.getByRole('link', { name: new RegExp(`Woche ${token}`) });
	const counts = (await card.getByText(/^\d+ open · \d+ done$/).textContent())!.trim();
	await card.click();
	// Wait for the list first, or the card still on screen answers for it.
	// The page says its counts three ways (the phone's Shop button, that
	// button's description, the desktop list card), all from the same rows.
	await expect(page.getByRole('heading', { level: 1, name: `Woche ${token}` })).toBeVisible();
	await expect(page.locator('#list-shop-counts')).toHaveText(counts);
});

/** A second browser, signed in as `name`. */
/** Invites `name` from the open share dialog of the list page. */
async function shareWith(page: Page, name: string) {
	await page.getByRole('button', { name: 'Share', exact: true }).first().click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('combobox', { name: 'Invite people' }).click();
	await dialog.getByRole('option', { name }).click();
	await dialog.getByRole('button', { name: 'Invite 1 person' }).click();
	await expect(dialog.getByText('Waiting for an answer')).toBeVisible();
	return dialog;
}

test('people are picked first and invited together; closing drops the pick', async ({ page }) => {
	const token = uniqueToken();
	const owner = `own${token}`.slice(0, 20);
	const [a, b, c] = ['a', 'b', 'c'].map((s) => `in${s}${token}`.slice(0, 20));
	await signIn(page);
	await createUser(page, { username: owner, role: 'user' });
	// Two people with one first name tell apart by their username.
	await createUser(page, { username: a, role: 'user', displayName: `Mila ${token}` });
	await createUser(page, { username: b, role: 'user', displayName: `Mila ${token}` });
	await createUser(page, { username: c, role: 'user', displayName: `Jonas ${token}` });
	await signIn(page, owner);
	await newList(page, `Grill ${token}`);

	const invites: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && r.url().includes('/invitations')) invites.push(r.url());
	});
	await page.getByRole('button', { name: 'Share', exact: true }).first().click();
	const dialog = page.getByRole('dialog');
	const search = dialog.getByRole('combobox', { name: 'Invite people' });
	await search.click();
	// Suggested without typing; typing filters by name and username.
	await expect(dialog.getByRole('option', { name: `@${c}` })).toBeVisible();
	await search.fill(a);
	await expect(dialog.getByRole('option')).toHaveCount(1);
	await dialog.getByRole('option', { name: `@${a}` }).click();
	await search.fill(`jonas ${token}`);
	await dialog.getByRole('option', { name: `@${c}` }).click();
	// Backspace in the empty field takes the last pick off again.
	await search.press('Backspace');
	await expect(dialog.getByRole('button', { name: /off the selection$/ })).toHaveCount(1);
	await search.fill(`jonas ${token}`);
	await dialog.getByRole('option', { name: `@${c}` }).click();

	// Picking sends nothing yet.
	await expect(dialog.getByRole('button', { name: /off the selection$/ })).toHaveCount(2);
	await frames(page);
	expect(invites).toEqual([]);
	await expect(dialog.getByText('Waiting for an answer')).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Invite 2 people' }).click();
	await expect(dialog.getByRole('status')).toHaveText(
		`Invited: Mila ${token} and Jonas ${token}. Notifications are on their way.`
	);
	await expect(dialog.getByText('Waiting for an answer')).toHaveCount(2);
	await expect(dialog.getByRole('button', { name: /^Invite \d/ })).toHaveCount(0);

	// The invited ones are no longer suggested; picked and closed, nobody is invited.
	// Other tests' accounts share the instance, so this looks at these three only.
	await search.click();
	const other = dialog.getByRole('option', { name: `@${b}` });
	await expect(other).toBeVisible();
	await frames(page);
	await expect(dialog.getByRole('option', { name: `@${a}` })).toHaveCount(0);
	await expect(dialog.getByRole('option', { name: `@${c}` })).toHaveCount(0);
	await other.click();
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await page.getByRole('button', { name: 'Share', exact: true }).first().click();
	await expect(page.getByRole('dialog').getByText('Waiting for an answer')).toHaveCount(2);
	await expect(page.getByRole('dialog').getByRole('button', { name: /^Remove / })).toHaveCount(2);
	// Withdrawing an invitation asks first; Cancel keeps it.
	await page
		.getByRole('dialog')
		.getByRole('button', { name: `Remove Mila ${token}` })
		.click();
	const withdraw = page.getByRole('dialog', { name: `Withdraw the invitation to Mila ${token}?` });
	await withdraw.getByRole('button', { name: 'Cancel' }).click();
	await expect(withdraw).toHaveCount(0);
	await expect(page.getByRole('dialog').getByText('Waiting for an answer')).toHaveCount(2);
	// Reopened, the pick from before is gone.
	await expect(
		page.getByRole('dialog').getByRole('button', { name: /off the selection$/ })
	).toHaveCount(0);
});

test(
	'a failed invitation keeps its pick to try again',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const owner = `own${token}`.slice(0, 20);
		const [a, b] = ['a', 'b'].map((s) => `fl${s}${token}`.slice(0, 20));
		await signIn(page);
		await createUser(page, { username: owner, role: 'user' });
		await createUser(page, { username: a, role: 'user', displayName: `Ada ${token}` });
		const bea = await createUser(page, { username: b, role: 'user', displayName: `Bea ${token}` });
		await signIn(page, owner);
		await newList(page, `Fest ${token}`);

		// Bea's invitation fails once; Ada's goes through.
		let failOnce = true;
		await page.route('**/api/v1/shopping-lists/*/invitations', async (route) => {
			const body = route.request().postDataJSON() as { userId: string };
			if (failOnce && body.userId === bea.id) {
				failOnce = false;
				await route.fulfill({ status: 500, body: '{}' });
			} else await route.continue();
		});

		await page.getByRole('button', { name: 'Share', exact: true }).first().click();
		const dialog = page.getByRole('dialog');
		const search = dialog.getByRole('combobox', { name: 'Invite people' });
		await search.click();
		await search.fill(a);
		await dialog.getByRole('option', { name: `@${a}` }).click();
		await search.fill(b);
		await dialog.getByRole('option', { name: `@${b}` }).click();
		await dialog.getByRole('button', { name: 'Invite 2 people' }).click();

		await expect(dialog.getByRole('status')).toHaveText(
			`Could not invite Bea ${token}. They are still picked - try again.`
		);
		await expect(dialog.getByText('Waiting for an answer')).toHaveCount(1);
		await expect(dialog.getByText('Not invited')).toHaveCount(1);
		await expect(
			dialog.getByRole('button', { name: `Take Bea ${token} off the selection` })
		).toBeVisible();

		await dialog.getByRole('button', { name: 'Invite 1 person' }).click();
		await expect(dialog.getByRole('status')).toHaveText(
			`Invited: Bea ${token}. A notification is on its way.`
		);
		await expect(dialog.getByText('Waiting for an answer')).toHaveCount(2);
		await expect(dialog.getByRole('button', { name: /off the selection$/ })).toHaveCount(0);
	}
);

// Two people at once; the share flow is the same component on both viewports.
test(
	'a shared list is ticked by both, until the owner removes the member',
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		const token = uniqueToken();
		const owner = `own${token}`.slice(0, 20);
		const mila = `mil${token}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: owner, role: 'user' });
		await createUser(page, { username: mila, role: 'user' });
		await signIn(page, owner);

		await newList(page, `Grill ${token}`);
		await addFree(page, 'Kohle');
		await addFree(page, 'Brot');
		const listUrl = page.url();
		const dialog = await shareWith(page, mila);
		await dialog.getByRole('button', { name: 'Done' }).filter({ visible: true }).first().click();

		const guest = await signedInAs(browser, mila);
		try {
			const lists = guest.page;
			await lists.goto('/lists');
			await expect(lists.getByText(`${owner} invites you to “Grill ${token}”`)).toBeVisible();
			// The dot on the Lists segment says it to a screen reader.
			await expect(switchOf(lists).getByText('1 invitation', { exact: true })).toBeAttached();
			await lists.getByRole('button', { name: 'Accept' }).click();
			await expect(lists.getByRole('heading', { level: 1, name: `Grill ${token}` })).toBeVisible();
			// The member sees who is on the list, on any screen: the faces open it.
			await lists.getByRole('button', { name: '2 people on this list' }).click();
			const people = lists.getByRole('dialog', { name: 'Shared with' });
			await expect(people.getByText('You · can add and tick')).toBeVisible();
			await expect(people.getByText(owner, { exact: true })).toBeVisible();
			await people.getByRole('button', { name: 'Done' }).last().click();
			await lists.getByRole('button', { name: 'Check off Kohle' }).click();
			await expect(lists.getByRole('heading', { name: 'Done · 1' })).toBeVisible();

			// In shopping mode she sees whose ticks these are: hers, beside the owner's face.
			await lists.goto(`${listUrl}/shop`);
			await expect(lists.getByRole('img', { name: `Checking off as ${mila}` })).toBeVisible();
			await expect(lists.getByText(`Shared with ${owner}`, { exact: true })).toBeAttached();
			await lists.goto(listUrl);

			// The owner sees the tick, and who changed the list.
			await page.goto(listUrl);
			await expect(page.getByRole('heading', { name: 'Done · 1' })).toBeVisible();
			await page.goto('/lists');
			await expect(page.getByText(new RegExp(`Changed by ${mila}`))).toBeVisible();

			// Removed, she is sent away live: the change on the list's stream
			// refetches it, and its 404 says the list is gone.
			await page.goto(listUrl);
			await page.getByRole('button', { name: 'Share', exact: true }).first().click();
			await page
				.getByRole('dialog')
				.getByRole('button', { name: `Remove ${mila}` })
				.click();
			// Taking access away asks first.
			const ask = page.getByRole('dialog', { name: `Remove ${mila}?` });
			await expect(ask).toContainText(`${mila} loses access`);
			await ask.getByRole('button', { name: 'Remove', exact: true }).click();
			await expect(page.getByRole('dialog').getByText(mila)).toHaveCount(0);

			await expect(lists.getByText('This list is no longer there for you')).toBeVisible();
			await expect(lists).toHaveURL('/lists');
		} finally {
			await guest.context.close();
		}
	}
);

test(
	'an invitation is declined, and a member leaves',
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		const token = uniqueToken();
		const owner = `own${token}`.slice(0, 20);
		const mila = `mil${token}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: owner, role: 'user' });
		await createUser(page, { username: mila, role: 'user' });
		await signIn(page, owner);
		for (const name of [`Nein ${token}`, `Ja ${token}`, `Weg ${token}`]) {
			await newList(page, name);
			const dialog = await shareWith(page, mila);
			await dialog.getByRole('button', { name: 'Done' }).filter({ visible: true }).first().click();
		}
		const gone = page.url().split('/').pop();

		const guest = await signedInAs(browser, mila);
		try {
			const lists = guest.page;
			await lists.goto('/lists');
			await expect(switchOf(lists).getByText('3 invitations')).toBeAttached();

			// Withdrawn while the page is open: answering it drops the card.
			const withdrawn = await page.request.delete(`/api/v1/shopping-lists/${gone}`);
			expect(withdrawn.ok()).toBe(true);
			// The innermost element that holds both the text and the button is the card.
			const accept = lists.getByRole('button', { name: 'Accept' });
			await lists
				.locator('div', { hasText: `invites you to “Weg ${token}”` })
				.filter({ has: accept })
				.last()
				.getByRole('button', { name: 'Accept' })
				.click();
			await expect(lists.getByText('This list is no longer there for you')).toBeVisible();
			await expect(lists.getByText(`invites you to “Weg ${token}”`)).toHaveCount(0);
			await expect(switchOf(lists).getByText('2 invitations')).toBeAttached();

			await expect(lists.getByText(`invites you to “Nein ${token}”`)).toBeVisible();
			await lists
				.locator('div', { hasText: `invites you to “Nein ${token}”` })
				.getByRole('button', { name: 'Decline' })
				.last()
				.click();
			await expect(lists.getByText(`invites you to “Nein ${token}”`)).toHaveCount(0);

			await lists
				.locator('div', { hasText: `invites you to “Ja ${token}”` })
				.getByRole('button', { name: 'Accept' })
				.last()
				.click();
			await expect(lists.getByRole('heading', { level: 1, name: `Ja ${token}` })).toBeVisible();

			// A member may leave but not share or delete.
			await expect(lists.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
			await lists.getByRole('button', { name: 'More actions' }).click();
			await expect(lists.getByRole('menuitem', { name: 'Delete list' })).toHaveCount(0);
			await lists.getByRole('menuitem', { name: 'Leave list' }).click();
			await lists.getByRole('dialog').getByRole('button', { name: 'Leave list' }).click();
			await expect(lists).toHaveURL('/lists');
			await expect(lists.getByRole('heading', { level: 3, name: `Ja ${token}` })).toHaveCount(0);
			await expect(lists.getByRole('heading', { level: 3, name: `Nein ${token}` })).toHaveCount(0);
		} finally {
			await guest.context.close();
		}
	}
);

test(
	'a change by one member appears for the other without reload',
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		const token = uniqueToken();
		const owner = `own${token}`.slice(0, 20);
		const mila = `mil${token}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: owner, role: 'user' });
		await createUser(page, { username: mila, role: 'user', displayName: 'Mila Majoran' });
		await signIn(page, owner);

		await newList(page, `Live ${token}`);
		await addFree(page, 'Kohle');
		const dialog = await shareWith(page, `@${mila}`);
		await dialog.getByRole('button', { name: 'Done' }).filter({ visible: true }).first().click();

		const guest = await signedInAs(browser, mila);
		try {
			const b = guest.page;
			await b.goto('/lists');
			await b.getByRole('button', { name: 'Accept' }).click();
			await expect(b.getByRole('heading', { level: 1, name: `Live ${token}` })).toBeVisible();

			// B ticks; A, who did not reload, sees it under Done (the linger in place is list-state's unit).
			await b.getByRole('button', { name: 'Check off Kohle' }).click();
			await expect(page.getByRole('heading', { name: 'Done · 1' })).toBeVisible();
			// A shared list's done row shows who ticked it.
			await expect(page.getByRole('img', { name: 'Ticked by Mila Majoran' })).toBeVisible();

			// B types an item in; A sees whose it is: B's mark, then her first name.
			await b.getByLabel('What do you need?').fill('Salz');
			await b.getByRole('button', { name: 'Add', exact: true }).click();
			const salz = page.getByRole('main').locator('li').filter({ hasText: 'Salz' });
			const faces = salz.locator('.rounded-full[aria-hidden="true"]');
			await expect(salz.getByText('by Mila', { exact: true })).toBeVisible();
			await expect(faces).toHaveCount(1);
			// A ticks it: the row keeps one face, the ticker's, and names the adder in words.
			await page.getByRole('button', { name: 'Check off Salz' }).click();
			await expect(salz.getByRole('img', { name: `Ticked by ${owner}` })).toBeVisible();
			await expect(salz.getByText('by Mila', { exact: true })).toBeVisible();
			await expect(faces).toHaveCount(1);

			// A renames; B's heading follows.
			await page.getByRole('button', { name: 'More actions' }).click();
			await page.getByRole('menuitem', { name: 'Rename' }).click();
			await page.getByRole('dialog').getByLabel('Name').fill(`Neu ${token}`);
			await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
			await expect(b.getByRole('heading', { level: 1, name: `Neu ${token}` })).toBeVisible();
		} finally {
			await guest.context.close();
		}
	}
);

test('shopping mode ticks and collapses done items', async ({ page }, testInfo) => {
	const token = uniqueToken();
	const person = `mode${token}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	await newList(page, `Laden ${token}`);
	await addFree(page, 'Kohle');
	await addFree(page, 'Senf');

	const shop = page.getByRole('link', { name: 'Shop', exact: true }).filter({ visible: true });
	// On a phone the button carries the counts, read as its description.
	if (isPhone(testInfo)) await expect(shop).toHaveAccessibleDescription('2 open · 0 done');
	await shop.click();
	await expect(page).toHaveURL(/\/lists\/[^/]+\/shop$/);
	await expect(page.getByRole('main', { name: 'Shopping mode' })).toBeVisible();
	// The head names the account the ticks go to; a list of one shares with no one.
	await expect(page.getByRole('img', { name: `Checking off as ${person}` })).toBeVisible();
	await expect(page.getByText(/^Shared with/)).toHaveCount(0);
	// Nothing to type in the store: the list is kept before.
	await expect(page.getByRole('textbox')).toHaveCount(0);

	// A tap anywhere on the row ticks, not only on the circle; the row leaves the open groups.
	await page
		.getByRole('listitem')
		.filter({ has: page.getByText('Kohle', { exact: true }) })
		.click();
	const done = page.getByRole('button', { name: '1 done' });
	await expect(done).toHaveAttribute('aria-expanded', 'false');
	await expect(page.getByText('Kohle', { exact: true })).toHaveCount(0);
	await done.click();
	await expect(done).toHaveAttribute('aria-expanded', 'true');
	await expect(page.getByRole('button', { name: 'Check off Kohle' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);

	await page.getByRole('link', { name: 'Leave shopping mode' }).click();
	await expect(page.getByRole('heading', { level: 1, name: `Laden ${token}` })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Done · 1' })).toBeVisible();
});

/** The list from the spec's shopping-list format, as an AI chat answers it. */
const PASTED_LIST = [
	'Liste: Wocheneinkauf',
	'2 l Milch, 1,5 %',
	'500 g Mehl',
	'6 Eier',
	'1 Bund Petersilie, glatt',
	'1 Glas Kapern',
	'Zahnpasta'
].join('\n');

const openRows = (page: Page) => page.getByRole('button', { name: /^Check off / });

test('a pasted list becomes a new list; a paste too long makes none', async ({ page }) => {
	const person = `imp${uniqueToken()}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	await page.goto('/lists');

	// Without a list yet the import is there too, beside the steps' "New list".
	await startFromLists(page, 'import');
	let dialog = page.getByRole('dialog', { name: 'Import list' });
	const field = dialog.getByRole('textbox', { name: 'Shopping list as text' });
	// A touch screen's keyboard would cover the sheet: the dialog takes the focus, a tap the field.
	if (!isPhone(test.info())) await expect(field).toBeFocused();
	else {
		await expect(dialog).toBeFocused();
		await expect(field).not.toBeFocused();
	}
	const create = dialog.getByRole('button', { name: 'Import', exact: true });
	await expect(create).toBeDisabled();

	// 201 items are refused whole on the field, and no list is made.
	await field.fill(Array.from({ length: 201 }, (_, i) => `Artikel ${i + 1}`).join('\n'));
	await create.click();
	const bubble = dialog.locator('#list-import-field-error');
	await expect(bubble).toContainText('No more than 200 items');
	await expect(bubble).toContainText('Split the list and paste the rest afterwards');
	// Past the length limit the field says so at once, and the import sends nothing.
	await field.fill('x'.repeat(20001));
	await expect(bubble).toContainText('1 character too long');
	await expect(bubble).toContainText('Split the list and paste the rest afterwards.');
	await create.click();
	await expect(bubble).toContainText('1 character too long');
	await page.keyboard.press('Escape');
	await page.reload();
	await expect(page.getByRole('heading', { level: 2, name: 'No shopping list yet' })).toBeVisible();

	// The name line names it; the list page is the preview. A name typed
	// behind the toggle and folded away again does not count.
	await startFromLists(page, 'import');
	dialog = page.getByRole('dialog', { name: 'Import list' });
	await dialog.getByRole('textbox', { name: 'Shopping list as text' }).fill(PASTED_LIST);
	const naming = dialog.getByRole('button', { name: 'Choose a name' });
	await naming.click();
	await dialog.getByLabel('List name').fill('Vergessen');
	await naming.click();
	await dialog.getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Wocheneinkauf' })).toBeVisible();
	await expect(page).toHaveURL(/\/lists\/[^/]+$/);
	await expect(openRows(page)).toHaveCount(6);
	await expect(
		page
			.getByRole('listitem')
			.filter({ has: page.getByRole('button', { name: 'Milch', exact: true }) })
			.getByText('1,5 %', { exact: true })
	).toBeVisible();

	// A name typed behind the toggle beats the name line.
	await page.goto('/lists');
	await startFromLists(page, 'import');
	dialog = page.getByRole('dialog', { name: 'Import list' });
	await dialog.getByRole('textbox', { name: 'Shopping list as text' }).fill(PASTED_LIST);
	await dialog.getByRole('button', { name: 'Choose a name' }).click();
	await dialog.getByLabel('List name').fill('Samstag');
	await dialog.getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Samstag' })).toBeVisible();
});

// The import is a sheet on a phone only.
test(
	'the + on the lists starts a list; a sheet that scrolls shows its thumb',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await signIn(page);
		await page.goto('/lists');
		// The "+" on the lists makes a list, by the recipe's two ways; the
		// header has no import of its own.
		const plus = page.getByRole('button', { name: 'New list', exact: true });
		await expect(plus).toBeVisible();
		await frames(page);
		await expect(page.getByRole('button', { name: 'Import list' })).toHaveCount(0);
		await plus.click();
		const sheet = page.getByRole('dialog', { name: 'New list' });
		await expect(sheet.getByRole('button', { name: /Start one yourself/ })).toBeVisible();
		await expect(sheet.getByRole('button', { name: /Write it yourself/ })).toHaveCount(0);
		// Tall enough for all of it: no thumb.
		await sheet.getByRole('button', { name: /Import/ }).click();
		const dialog = page.getByRole('dialog', { name: 'Import list' });
		await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeInViewport();
		await expect(dialog.locator('[data-sheet-thumb]')).toHaveCount(0);
		// Short, as above a keyboard: the body scrolls, its thumb shows without
		// a swipe, and Import stays in view at the sheet's foot.
		await page.setViewportSize({ width: 412, height: 420 });
		await expect(dialog.locator('[data-sheet-thumb]')).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeInViewport();
	}
);

// The + is the phone's.
test(
	'"Start one yourself" hands the keyboard from the + sheet to the draft',
	{ tag: '@mobile-only' },
	async ({ page }) => {
		await signIn(page);
		await page.goto('/lists');
		await page.getByRole('button', { name: 'New list', exact: true }).click();
		const start = page
			.getByRole('dialog', { name: 'New list' })
			.getByRole('button', { name: /Start one yourself/ });
		// The sheet opens focused itself, no field and no keyboard yet;
		// recording starts once it has.
		await expect(page.getByRole('dialog', { name: 'New list' })).toBeFocused();
		// iOS keeps the keyboard only while focus goes from field to field: after
		// the tapped row, the stand-in and then the draft's name take it, never
		// the sheet or "+" in between.
		await page.evaluate(() => {
			const seen: string[] = [];
			Object.assign(window, { seen });
			document.addEventListener(
				'focusin',
				(e) => {
					const el = e.target as HTMLElement;
					seen.push(
						el.id ||
							el.getAttribute('aria-label') ||
							el.textContent?.trim().split(' ')[0] ||
							el.tagName
					);
				},
				true
			);
		});
		await start.click();
		await expect(page.getByLabel('Name')).toBeFocused();
		// The tapped row, the stand-in (no name), the draft's name field.
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { seen: string[] }).seen))
			.toEqual(['Start', 'INPUT', 'list-new-name']);
	}
);

test('text adds to a list, and Undo takes exactly that back', async ({ page }) => {
	const token = uniqueToken();
	const person = `add${token}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	await newList(page, `Vorrat ${token}`);
	await addFree(page, 'Zucker');
	await expect(openRows(page)).toHaveCount(1);

	await page.getByRole('button', { name: 'Add several', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: `Add to “Vorrat ${token}”` });
	// Adding has no name field: the list keeps its name.
	await expect(dialog.getByRole('button', { name: 'Choose a name' })).toHaveCount(0);
	await dialog
		.getByRole('textbox', { name: 'Shopping list as text' })
		.fill('Liste: Pfannkuchen\n250 g Mehl\n4 Eier');
	await dialog.getByRole('button', { name: 'Add', exact: true }).click();
	// The preview shows both before anything is added.
	const preview = page.getByRole('dialog', { name: 'Review suggestions' });
	await preview.getByRole('button', { name: 'Add 2 items' }).click();
	await expect(preview).toHaveCount(0);
	await expect(page.getByRole('heading', { level: 1, name: `Vorrat ${token}` })).toBeVisible();
	await expect(openRows(page)).toHaveCount(3);
	await expect(page.getByText('2 items added')).toBeVisible();

	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(openRows(page)).toHaveCount(1);
	await expect(page.getByRole('button', { name: 'Zucker', exact: true })).toBeVisible();
});

/**
 * A member of their own with the list `name`, holding "2 Stück Zwiebeln", made
 * through the API; opens the list, so a stub goes in before this call.
 */
async function onionList(page: Page, prefix: string) {
	const token = uniqueToken();
	const person = `${prefix}${token}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	const name = `Woche ${token}`;
	const made = await page.request.post('/api/v1/shopping-lists', { data: { name } });
	expect(made.ok(), await made.text()).toBe(true);
	const { id } = (await made.json()) as { id: string };
	const added = await page.request.post(`/api/v1/shopping-lists/${id}/items`, {
		data: { text: '2 Stück Zwiebeln' }
	});
	expect(added.ok(), await added.text()).toBe(true);
	await page.goto(`/lists/${id}`);
	await expect(openRows(page)).toHaveCount(1);
	return { name, id };
}

/** The owner's model: the AI's switch and the sparkle show. */
const qwen3 = { text: { name: 'qwen3', local: true }, image: null };

/** The preview's AI answer: the model is stubbed, a plain paste goes to the service. */
async function aiPreview(page: Page, answer: (route: Route) => Promise<void>) {
	await page.route('**/api/v1/shopping-lists/*/preview', (route) =>
		route.request().postDataJSON().ai ? answer(route) : route.fallback()
	);
}

/** The head's "Add several", with or without the AI's sparkle. */
const fromText = async (page: Page) => {
	await page.getByRole('button', { name: /^Add several/ }).click();
};

const AI_ITEMS = [
	{
		name: 'Zwiebeln',
		nameKey: 'zwiebel',
		quantity: 2,
		unit: 'Stück',
		note: null,
		department: 'produce'
	},
	{ name: 'Mehl', nameKey: 'mehl', quantity: 1, unit: 'kg', note: null, department: 'pantry' },
	{
		name: 'Leib Brot',
		nameKey: 'leib brot',
		quantity: 2,
		unit: null,
		note: null,
		department: 'pantry'
	}
];

test.describe('the list preview', () => {
	test('previews AI items, untick one, edit one, add', async ({ page }) => {
		await stubAi(page, qwen3);
		await aiPreview(page, (route) => route.fulfill({ json: { items: AI_ITEMS } }));
		const list = await onionList(page, 'pva');
		// The sparkle carries what was typed and reads it with the AI.
		await page.getByLabel('What do you need?').fill('zwiebeln, mehl, brot');
		await page.getByRole('button', { name: 'Add with AI, from this text' }).click();
		const dialog = page.getByRole('dialog', { name: `Add to “${list.name}”` });
		await expect(dialog.getByRole('switch', { name: 'AI writes the items' })).toBeChecked();
		await expect(dialog.getByRole('textbox', { name: 'Shopping list as text' })).toHaveValue(
			'zwiebeln, mehl, brot'
		);
		await dialog.getByRole('button', { name: 'Get suggestions' }).click();

		const preview = page.getByRole('dialog', { name: 'Review suggestions' });
		// The lead names no number: the count row says it.
		await expect(preview.getByText('Pick what should go on the list.')).toBeVisible();
		const count = preview.getByText('3 of 3 selected');
		await expect(count).toBeVisible();
		// The onions add up with the row on the list; the rest are new. The
		// row's caption keeps the sum short, the edit's hint says it all.
		await expect(preview.getByText('+ 2 Stück · 4 Stück in all')).toBeVisible();
		// The dialog is too narrow for the tally on every size: the count row never wraps.
		await frames(page);
		await expect(preview.locator('[data-tally]')).toHaveCount(0);
		const height = (await count.boundingBox())!.height;

		await preview.getByRole('checkbox', { name: 'Take Mehl' }).uncheck();
		await expect(preview.getByText('2 of 3 selected')).toBeVisible();
		await expect
			.poll(async () => (await preview.getByText('2 of 3 selected').boundingBox())?.height)
			.toBe(height);
		// The pencil opens the row in place; Escape closes only the edit.
		await preview.getByRole('button', { name: 'Adjust Leib Brot' }).click();
		const item = preview.getByRole('textbox', { name: 'Item' });
		await expect(item).toBeFocused();
		await item.fill('Brot');
		await page.keyboard.press('Escape');
		await expect(item).toHaveCount(0);
		await expect(preview).toBeVisible();
		await expect(preview.getByRole('checkbox', { name: 'Take Leib Brot' })).toBeVisible();
		// Done (Enter) takes the edit, read again as the list will read it.
		await preview.getByRole('button', { name: 'Adjust Leib Brot' }).click();
		await preview.getByRole('textbox', { name: 'Item' }).fill('Brot');
		await preview.getByRole('combobox', { name: 'Unit' }).fill('Stück');
		await page.keyboard.press('Enter');
		await expect(preview.getByRole('checkbox', { name: 'Take Brot' })).toBeVisible();
		await expect(preview.getByText('· adjusted')).toBeVisible();

		await preview.getByRole('button', { name: 'Add 2 items' }).click();
		await expect(preview).toHaveCount(0);
		await expect(page.getByText('2 items added')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Brot', exact: true })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Mehl', exact: true })).toHaveCount(0);
		await expect(page.getByText('4 Stück').first()).toBeVisible();
	});

	test(
		'marks an AI item whose number the text lacks until it is adjusted',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await stubAi(page, qwen3);
			const items = AI_ITEMS.map((it) => (it.name === 'Mehl' ? { ...it, check: true } : it));
			await aiPreview(page, (route) => route.fulfill({ json: { items } }));
			await onionList(page, 'pvc');
			await page.getByLabel('What do you need?').fill('zwiebeln, mehl, brot');
			await page.getByRole('button', { name: 'Add with AI, from this text' }).click();
			await page.getByRole('button', { name: 'Get suggestions' }).click();

			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			const mark = preview.locator('[data-check]');
			await expect(mark).toHaveCount(1);
			await expect(mark).toHaveText('Please check');
			// Adjusting Mehl's row is the member's look: its mark goes.
			await preview.getByRole('button', { name: 'Adjust Mehl' }).click();
			await preview.getByRole('textbox', { name: 'Amount' }).fill('2');
			await page.keyboard.press('Enter');
			await expect(preview.getByText('· adjusted')).toBeVisible();
			await expect(mark).toHaveCount(0);
		}
	);

	test('back from the review, the same text goes back to it without asking again', async ({
		page
	}) => {
		await stubAi(page, qwen3);
		let asked = 0;
		await aiPreview(page, (route) => {
			asked++;
			return route.fulfill({ json: { items: AI_ITEMS } });
		});
		const list = await onionList(page, 'pvb');
		await fromText(page);
		const dialog = page.getByRole('dialog', { name: `Add to “${list.name}”` });
		const field = dialog.getByRole('textbox', { name: 'Shopping list as text' });
		await field.fill('zwiebeln, mehl, brot');
		// The foot's line on where the text goes; the switch's own mark stays.
		const privacy = dialog.locator('p', { hasText: 'Your text stays in your network.' });
		await expect(privacy).toBeVisible();
		await dialog.getByRole('button', { name: 'Get suggestions' }).click();
		const preview = page.getByRole('dialog', { name: 'Review suggestions' });
		await preview.getByRole('checkbox', { name: 'Take Mehl' }).uncheck();
		await preview.getByRole('button', { name: 'Back to your input' }).click();
		// Back on the text, the keyboard stays down on a touch screen.
		await expect(isPhone(test.info()) ? dialog : field).toBeFocused();
		await expect(dialog.getByRole('button', { name: 'Get suggestions' })).toHaveCount(0);
		// Nothing goes anywhere: no AI mark, no line on where the text goes.
		await expect(privacy).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Review suggestions' }).click();
		await expect(preview.getByText('2 of 3 selected')).toBeVisible();
		expect(asked).toBe(1);
		// A changed text asks the AI again.
		await preview.getByRole('button', { name: 'Back to your input' }).click();
		await field.fill('zwiebeln, mehl');
		await expect(dialog.getByRole('button', { name: 'Review suggestions' })).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Get suggestions' }).click();
		await expect(preview.getByText('3 of 3 selected')).toBeVisible();
		expect(asked).toBe(2);
	});

	test(
		'the AI switch turned on after Back asks the AI',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await stubAi(page, qwen3);
			let asked = 0;
			await aiPreview(page, (route) => {
				asked++;
				return route.fulfill({ json: { items: AI_ITEMS } });
			});
			const list = await onionList(page, 'pvs');
			await fromText(page);
			const dialog = page.getByRole('dialog', { name: `Add to “${list.name}”` });
			const ai = dialog.getByRole('switch', { name: 'AI writes the items' });
			await ai.click();
			await expect(ai).not.toBeChecked();
			await dialog
				.getByRole('textbox', { name: 'Shopping list as text' })
				.fill('2 Zwiebeln\n1 kg Mehl');
			await dialog.getByRole('button', { name: 'Add', exact: true }).click();
			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			await expect(preview.getByText('2 of 2 selected')).toBeVisible();
			await preview.getByRole('button', { name: 'Back to your input' }).click();
			await expect(dialog.getByRole('button', { name: 'Review suggestions' })).toBeVisible();
			// The switch changes what is sent: the AI reads the text anew.
			await ai.click();
			await expect(dialog.getByRole('button', { name: 'Review suggestions' })).toHaveCount(0);
			await dialog.getByRole('button', { name: 'Get suggestions' }).click();
			await expect(preview.getByText('3 of 3 selected')).toBeVisible();
			expect(asked).toBe(1);
		}
	);

	test(
		"the AI's clock counts on this device and holds what the read took",
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await stubAi(page, qwen3);
			const held: Route[] = [];
			await aiPreview(page, async (route) => void held.push(route));
			const now = Date.now();
			await page.clock.install({ time: now });
			const list = await onionList(page, 'pvc');
			await fromText(page);
			const dialog = page.getByRole('dialog', { name: `Add to “${list.name}”` });
			await dialog.getByRole('textbox', { name: 'Shopping list as text' }).fill('zwiebeln, mehl');
			// Paused, the clock moves only when the test says so.
			await page.clock.pauseAt(now + 30 * 60_000);
			await dialog.getByRole('button', { name: 'Get suggestions' }).click();
			await expect.poll(() => held.length).toBe(1);
			const clock = page.locator('[data-ai-clock] > [aria-hidden="true"]');
			await expect(clock).toHaveText('0:00');
			await page.clock.runFor(12_000);
			await expect(clock).toHaveText('0:12');
			await held[0].fulfill({ json: { items: AI_ITEMS } });
			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			// The review names the model and what it took, frozen.
			await expect(preview).toContainText('qwen3');
			const took = preview.locator('[data-ai-clock="done"] > [aria-hidden="true"]');
			await expect(took).toHaveText('in 0:12');
			await page.clock.runFor(60_000);
			await expect(took).toHaveText('in 0:12');
		}
	);

	test(
		"the head's Add several opens with the AI choice last sent",
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await stubAi(page, qwen3);
			await aiPreview(page, (route) => route.fulfill({ json: { items: AI_ITEMS } }));
			const list = await onionList(page, 'pvh');
			const head = page.getByRole('button', { name: 'Add several, with AI' });
			// The visible label never names the AI.
			await expect(page.getByRole('main')).not.toContainText(/Add several.*AI/);
			await head.click();
			const dialog = page.getByRole('dialog', { name: `Add to “${list.name}”` });
			const ai = dialog.getByRole('switch', { name: 'AI writes the items' });
			// On until a choice was sent; the submit says which way the text goes.
			await expect(ai).toBeChecked();
			await expect(dialog.getByRole('button', { name: 'Get suggestions' })).toBeVisible();
			await ai.click();
			await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
			await dialog.getByRole('textbox', { name: 'Shopping list as text' }).fill('1 kg Mehl');
			await dialog.getByRole('button', { name: 'Add', exact: true }).click();
			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			await preview.getByRole('button', { name: 'Add 1 item' }).click();
			await expect(preview).toHaveCount(0);
			// Sent without the AI: the next opening starts without it.
			await head.click();
			await expect(ai).not.toBeChecked();
		}
	);

	test(
		'without a model the head shows the plain button',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await onionList(page, 'pvn');
			await expect(page.getByRole('button', { name: 'Add several', exact: true })).toBeVisible();
			await expect(page.getByRole('button', { name: 'Add several, with AI' })).toHaveCount(0);
			// The menu no longer repeats it.
			await page.getByRole('button', { name: 'More actions' }).click();
			await expect(page.getByRole('menuitem', { name: 'Add from text' })).toHaveCount(0);
		}
	);

	test('the add dialog keeps its place from the text to the review', async ({ page, isMobile }) => {
		await stubAi(page, qwen3);
		await aiPreview(page, (route) => route.fulfill({ json: { items: AI_ITEMS } }));
		const list = await onionList(page, 'pvc');
		await page.getByLabel('What do you need?').fill('zwiebeln, mehl, brot');
		await page.getByRole('button', { name: 'Add with AI, from this text' }).click();
		// Centered on the computer, as every dialog, so it grows from the middle;
		// a phone's sheet keeps its foot on the screen's.
		const off = async (name: string) => {
			const box = (await page.getByRole('dialog', { name }).boundingBox())!;
			const height = page.viewportSize()!.height;
			return Math.abs(isMobile ? height - box.y - box.height : box.y + box.height / 2 - height / 2);
		};
		await expect.poll(() => off(`Add to “${list.name}”`)).toBeLessThan(3);
		await page.getByRole('button', { name: 'Get suggestions' }).click();
		await expect(page.getByText('3 of 3 selected')).toBeVisible();
		await expect.poll(() => off('Review suggestions')).toBeLessThan(3);
	});

	test(
		'at 360 an untick moves neither the bulk button nor the rows',
		{ tag: '@mobile-only' },
		async ({ page }) => {
			await page.setViewportSize({ width: 360, height: 780 });
			await stubAi(page, qwen3);
			await aiPreview(page, (route) => route.fulfill({ json: { items: AI_ITEMS } }));
			await onionList(page, 'pvs');
			await page.getByLabel('What do you need?').fill('zwiebeln, mehl, brot');
			await page.getByRole('button', { name: 'Add with AI, from this text' }).click();
			await page.getByRole('button', { name: 'Get suggestions' }).click();
			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			const none = preview.getByRole('button', { name: 'Deselect all', exact: true });
			const mehl = preview.getByRole('checkbox', { name: 'Take Mehl' });
			// The link ends on the content's edge whatever its label.
			const place = async (button: typeof none) => {
				const [b, r] = [(await button.boundingBox())!, (await mehl.boundingBox())!];
				return { end: b.x + b.width, top: b.y, row: r.y };
			};
			await expect(preview.getByText('3 of 3 selected')).toBeVisible();
			await frames(page);
			const before = await place(none);
			await mehl.uncheck();
			const all = preview.getByRole('button', { name: 'Select all', exact: true });
			await expect(all).toBeVisible();
			await frames(page);
			expect(await place(all)).toEqual(before);
			// The footer says "Discard", as the refine's does.
			await expect(preview.getByRole('button', { name: 'Discard', exact: true })).toBeVisible();
		}
	);

	test('plain paste shows source lines', { tag: '@desktop-only' }, async ({ page }) => {
		await onionList(page, 'pvp');
		await fromText(page);
		await page
			.getByRole('textbox', { name: 'Shopping list as text' })
			.fill('1 kg Mehl\nzwei Leib Brot');
		await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
		const preview = page.getByRole('dialog', { name: 'Review suggestions' });
		await expect(preview.getByText('Pick what should go on the list.')).toBeVisible();
		// The bulk row shows at every count, so the header keeps its shape.
		await expect(preview.getByText('2 of 2 selected')).toBeVisible();
		await expect(preview.getByRole('button', { name: 'Deselect all' })).toBeVisible();
		await preview.getByRole('button', { name: 'Adjust zwei Leib Brot' }).click();
		await expect(preview.getByText('from “zwei Leib Brot”')).toBeVisible();
		await preview.getByRole('button', { name: 'Cancel', exact: true }).first().click();
		await expect(preview.getByText('from “zwei Leib Brot”')).toHaveCount(0);
	});

	test(
		'the edit shows what adding does; without a name it stays open',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await onionList(page, 'pve');
			await fromText(page);
			await page.getByRole('textbox', { name: 'Shopping list as text' }).fill('1 kg Mehl\nBrot');
			await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			await preview.getByRole('button', { name: 'Adjust Brot' }).click();
			// The hint follows the fields as they are typed, read by the service.
			await preview.getByRole('textbox', { name: 'Item' }).fill('Zwiebeln');
			await preview.getByRole('textbox', { name: 'Amount' }).fill('3');
			await preview.getByRole('combobox', { name: 'Unit' }).fill('Stück');
			await expect(preview.getByText('2 Stück already on it, 5 Stück in all')).toBeVisible();
			// Without a name: the hint says so, "Done" keeps the row open with its bubble.
			const item = preview.getByRole('textbox', { name: 'Item' });
			await item.fill('');
			await expect(preview.getByText('Goes on the list only once it has a name')).toBeVisible();
			await preview.getByRole('button', { name: 'Done' }).click();
			await expect(item).toHaveAttribute('aria-invalid', 'true');
			await expect(
				preview.getByText('Give it a name, or it does not go on the list.')
			).toBeVisible();
			await expect(preview.getByRole('button', { name: 'Add 1 item' })).toBeVisible();
		}
	);

	test(
		'another pencil and the add take an open edit; one without a name holds the add',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await onionList(page, 'pvo');
			await fromText(page);
			await page.getByRole('textbox', { name: 'Shopping list as text' }).fill('1 kg Mehl\nBrot');
			await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			const item = preview.getByRole('textbox', { name: 'Item' });
			// The count leaves out a row without a name.
			const add = preview.getByRole('button', { name: /^Add \d+ items?$/ });
			// Typed and never confirmed, the next pencil takes it as Done would.
			await preview.getByRole('button', { name: 'Adjust Brot' }).click();
			await preview.getByRole('textbox', { name: 'Amount' }).fill('3');
			await preview.getByRole('combobox', { name: 'Unit' }).fill('Stück');
			await preview.getByRole('button', { name: 'Adjust Mehl' }).click();
			await expect(preview.getByText('3 Stück', { exact: false })).toBeVisible();
			// Without a name the add stays, the edit open with its bubble.
			await item.fill('');
			await add.click();
			await expect(item).toHaveAttribute('aria-invalid', 'true');
			await expect(preview).toBeVisible();
			await item.fill('Weizenmehl');
			await add.click();
			await expect(preview).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Weizenmehl', exact: true })).toBeVisible();
			await expect(page.getByText('3 Stück', { exact: true })).toBeVisible();
		}
	);

	test(
		'a plain paste without items says so and keeps the text',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			await onionList(page, 'pvx');
			await fromText(page);
			const field = page.getByRole('textbox', { name: 'Shopping list as text' });
			await field.fill('Obst:');
			await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
			await expect(page.locator('#list-import-field-error')).toContainText('No items found');
			await expect(page.getByRole('dialog', { name: 'Review suggestions' })).toHaveCount(0);
			await expect(field).toHaveValue('Obst:');
		}
	);

	test('Escape in the wait goes back to the text', { tag: '@desktop-only' }, async ({ page }) => {
		await stubAi(page, qwen3);
		await aiPreview(page, () => new Promise(() => {}));
		await onionList(page, 'pvw');
		await fromText(page);
		const field = page.getByRole('textbox', { name: 'Shopping list as text' });
		await field.fill(RAMBLE);
		await page.getByRole('switch', { name: 'AI writes the items' }).check();
		await page.getByRole('button', { name: 'Get suggestions' }).click();
		await expect(page.getByText('Writing the suggestions …')).toBeVisible();
		// The quote's halo fades out before the dialog clips it.
		const quote = page.getByRole('dialog').locator('.ai-glow');
		await expect.poll(() => haloRoom(quote)).toBeGreaterThanOrEqual(34);
		await page.keyboard.press('Escape');
		await expect(field).toBeVisible();
		await expect(field).toHaveValue(RAMBLE);
		await expect(page.getByText('Writing the suggestions …')).toHaveCount(0);
	});

	test('merge caption sums onto an existing row', { tag: '@desktop-only' }, async ({ page }) => {
		await onionList(page, 'pvm');
		await fromText(page);
		await page
			.getByRole('textbox', { name: 'Shopping list as text' })
			.fill('3 Stück Zwiebeln\n200 g Zwiebeln\nrote Zwiebeln');
		await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
		const preview = page.getByRole('dialog', { name: 'Review suggestions' });
		// The sum counts the ticked items of the key together, the list's rules.
		await expect(preview.getByText('5 Stück + 200 g in all')).toBeVisible();
		await expect(preview.getByText('already on the list (2 Stück) – stays as it is')).toBeVisible();
		await expect(preview.getByText('own line, not with “Zwiebeln”')).toBeVisible();
		// The list dialog has no room for the tally on any size.
		await frames(page);
		await expect(preview.locator('[data-tally]')).toHaveCount(0);
	});

	test(
		'undo removes only my items while a concurrent add survives',
		{ tag: '@desktop-only' },
		async ({ page }) => {
			const list = await onionList(page, 'pvu');
			await fromText(page);
			await page.getByRole('textbox', { name: 'Shopping list as text' }).fill('2 Zwiebeln\nMehl');
			await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
			const preview = page.getByRole('dialog', { name: 'Review suggestions' });
			await expect(preview.getByText('4 Stück in all')).toBeVisible();
			// Onions land on the list while the preview is open: the total follows.
			const added = await page.request.post(`/api/v1/shopping-lists/${list.id}/items`, {
				data: { text: '1 Stück Zwiebeln' },
				headers: { Origin: new URL(page.url()).origin }
			});
			expect(added.ok()).toBe(true);
			await expect(preview.getByText(/just added 1 Stück Zwiebeln/)).toBeVisible();
			await expect(preview.getByText('5 Stück in all')).toBeVisible();

			await preview.getByRole('button', { name: 'Add 2 items' }).click();
			await expect(page.getByText('2 items added')).toBeVisible();
			await page.getByRole('button', { name: 'Undo' }).click();
			await expect(page.getByText('2 items taken back')).toBeVisible();
			await expect(page.getByRole('button', { name: 'Mehl', exact: true })).toHaveCount(0);
			await expect(page.getByText('3 Stück').first()).toBeVisible();
		}
	);

	test('closing the preview confirms', { tag: '@desktop-only' }, async ({ page }) => {
		await onionList(page, 'pvc');
		await fromText(page);
		const field = page.getByRole('textbox', { name: 'Shopping list as text' });
		await field.fill('Mehl\nBrot\nMilch');
		await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
		const preview = page.getByRole('dialog', { name: 'Review suggestions' });
		await expect(preview.getByText('3 of 3 selected')).toBeVisible();
		await page.keyboard.press('Escape');
		const confirm = page.getByRole('dialog', { name: 'Discard the suggestions?' });
		await confirm.getByRole('button', { name: 'Keep checking' }).click();
		await expect(confirm).toHaveCount(0);
		await expect(preview).toBeVisible();
		// The back chevron returns to the text as it was.
		await preview.getByRole('button', { name: 'Back to your input' }).click();
		await expect(field).toHaveValue('Mehl\nBrot\nMilch');
		// The text as it was read goes back to its review.
		await page.getByRole('dialog').getByRole('button', { name: 'Review suggestions' }).click();
		await expect(preview.getByText('3 of 3 selected')).toBeVisible();
		await page.keyboard.press('Escape');
		await confirm.getByRole('button', { name: 'Discard' }).click();
		await expect(preview).toHaveCount(0);
		await expect(openRows(page)).toHaveCount(1);
		// The text stays for the visit of the list page.
		await fromText(page);
		await expect(field).toHaveValue('Mehl\nBrot\nMilch');
	});

	test('nothing found says so calmly and keeps the text', async ({ page }) => {
		await stubAi(page, qwen3);
		await aiPreview(page, (route) => route.fulfill({ json: { items: [] } }));
		await onionList(page, 'pvn');
		await fromText(page);
		const field = page.getByRole('textbox', { name: 'Shopping list as text' });
		await field.fill('ach nee, doch nicht');
		const aiSwitch = page.getByRole('switch', { name: 'AI writes the items' });
		await aiSwitch.check();
		// The AI's own switch, as on every AI flow: its gradient once on.
		await expect(aiSwitch.locator('span').first()).toHaveCSS('background-image', /gradient/);
		await page.getByRole('button', { name: 'Get suggestions' }).click();
		const box = page.locator('[data-list-nothing]');
		await expect(box).toHaveRole('status');
		await expect(box).toContainText('The AI suggests nothing');
		// The one notice every AI state shares.
		await expect(box.locator('[data-notice]')).toBeVisible();
		await expect(page.locator('#list-import-field-error')).toHaveCount(0);
		await expect(field).toHaveValue('ach nee, doch nicht');
		// The field takes the focus by mouse; a touch screen reads the notice, its keyboard down.
		await expect(
			isPhone(test.info()) ? page.locator('#list-import-notice-title') : field
		).toBeFocused();
	});

	test('busy keeps the text', { tag: '@desktop-only' }, async ({ page }) => {
		await stubAi(page, qwen3);
		await aiPreview(page, (route) =>
			route.fulfill({
				status: 429,
				json: {
					status: 429,
					detail: 'busy',
					errors: [{ code: 'rate_limited' }] satisfies Partial<Refusal>[]
				}
			})
		);
		await onionList(page, 'pvb');
		await fromText(page);
		const field = page.getByRole('textbox', { name: 'Shopping list as text' });
		await field.fill(RAMBLE);
		await page.getByRole('switch', { name: 'AI writes the items' }).check();
		await page.getByRole('button', { name: 'Get suggestions' }).click();
		const busy = page.locator('[data-list-busy]');
		await expect(busy).toContainText('The AI is busy right now');
		await expect(busy).toContainText('Your text stays here');
		await expect(field).toHaveValue(RAMBLE);
	});
});

test("the AI writes a list from a member's own words; without a model the instruction stays", async ({
	page
}) => {
	const person = `ai${uniqueToken()}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	await page.goto('/lists');

	// Without a model the import is as before: no switch, the instruction for another AI.
	await startFromLists(page, 'import');
	let dialog = page.getByRole('dialog', { name: 'Import list' });
	await dialog.getByRole('textbox', { name: 'Shopping list as text' }).fill(RAMBLE);
	await expect(dialog.getByRole('button', { name: 'Copy AI instruction' })).toBeVisible();
	await expect(dialog.getByRole('switch')).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
	await page.keyboard.press('Escape');

	// With one, the service judges the text, and the model is stubbed: its
	// answer goes to the real import, so the list lands as the parser reads it.
	await stubAi(page, qwen3);
	const sent: string[] = [];
	// The model first has no slot free, then does not answer, then times out, then writes.
	await page.route('**/api/v1/shopping-lists/preview', async (route) => {
		const body = route.request().postDataJSON();
		if (!body.ai) return route.fallback();
		sent.push(body.text);
		if (sent.length === 1)
			return route.fulfill({
				status: 429,
				json: {
					status: 429,
					detail: 'busy',
					errors: [{ code: 'rate_limited' }] satisfies Partial<Refusal>[]
				}
			});
		if (sent.length === 2) {
			return route.fulfill({
				status: 502,
				json: {
					status: 502,
					detail: 'the AI model did not answer',
					errors: [{ code: 'unreachable' }] satisfies Partial<Refusal>[]
				}
			});
		}
		// The service's own timeout is a 504 too, with its code: not a proxy's.
		if (sent.length === 3)
			return route.fulfill({
				status: 504,
				json: {
					status: 504,
					detail: 'the AI model stopped answering',
					errors: [{ code: 'ai_timeout' }] satisfies Partial<Refusal>[]
				}
			});
		await answerWith(route, AI_ANSWER);
	});
	await page.reload();
	await startFromLists(page, 'import');
	dialog = page.getByRole('dialog', { name: 'Import list' });
	const field = dialog.getByRole('textbox', { name: 'Shopping list as text' });
	const ai = dialog.getByRole('switch', { name: 'AI writes the list' });
	await expect(ai).not.toBeChecked();
	// Off, the text stays home: no local mark, no line.
	const home = dialog.locator('p', { hasText: 'Your text stays in your network.' });
	await expect(dialog.getByTitle('Your text stays in your network.')).toHaveCount(0);
	await expect(home).toHaveCount(0);

	// A laid-out list imports as it is, the instruction for another AI under it.
	await field.fill(PASTED_LIST);
	await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
	await expect(ai).not.toBeChecked();
	await expect(dialog.getByRole('button', { name: 'Copy AI instruction' })).toBeVisible();

	// Rambling goes to the AI: the switch turns on, the button and the tip follow.
	await field.fill(RAMBLE);
	await expect(ai).toBeChecked();
	await expect(dialog.getByText('Rather talk?')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Copy AI instruction' })).toBeHidden();
	// On, the mark and the line say where the text goes, on phone and computer.
	await expect(dialog.getByTitle('Your text stays in your network.')).toBeVisible();
	await expect(home.filter({ visible: true })).toBeVisible();
	const write = dialog.getByRole('button', { name: 'Write list' });
	await write.click();
	// A model with no slot free says so calmly, the text kept.
	const busy = dialog.locator('[data-list-busy]');
	await expect(busy).toHaveRole('status');
	await expect(busy).toContainText('The AI is busy right now');
	await expect(busy).toContainText('Your text stays here');
	await expect(busy.locator('[data-notice] .text-destructive')).toHaveCount(0);
	await expect(field).toHaveValue(RAMBLE);
	await write.click();
	await expect(busy).toBeHidden();
	// A model that does not answer leaves the text in the field with a way on,
	// in the same quiet box: the text is not at fault.
	const failed = dialog.locator('[data-list-failed]');
	await expect(failed).toContainText('The AI isn’t answering right now');
	// The same notice; a real failure turns only its icon red.
	await expect(failed.locator('[data-notice] svg.text-destructive')).toBeVisible();
	await expect(dialog.locator('#list-import-field-error')).toHaveCount(0);
	await expect(field).toHaveValue(RAMBLE);
	await write.click();
	await expect(failed).toContainText('The AI took too long');
	await write.click();
	await page
		.getByRole('dialog', { name: 'Review suggestions' })
		.getByRole('button', { name: 'Create list with 3 items' })
		.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Wocheneinkauf' })).toBeVisible();
	await expect(openRows(page)).toHaveCount(3);
	await expect(page.getByRole('button', { name: 'Butter', exact: true })).toBeVisible();
	expect(sent).toEqual([RAMBLE, RAMBLE, RAMBLE, RAMBLE]);
});

test('a new list waits on the AI; leaving the wait sends nothing on', async ({ page }) => {
	const person = `aic${uniqueToken()}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	await stubAi(page, qwen3);
	// The model is slow: its answer never comes while the dialog is open.
	await page.route('**/api/v1/shopping-lists/preview', () => {});
	await page.goto('/lists');
	await startFromLists(page, 'import');
	const dialog = page.getByRole('dialog', { name: 'Import list' });
	await dialog.getByRole('textbox', { name: 'Shopping list as text' }).fill(RAMBLE);
	await expect(dialog.getByRole('switch', { name: 'AI writes the list' })).toBeChecked();
	const writing = page.waitForRequest('**/api/v1/shopping-lists/preview');
	await dialog.getByRole('button', { name: 'Write list' }).click();
	const request = await writing;
	// The add path's wait: the text quoted, the clock, the local line.
	await expect(dialog.getByText('In a moment you see what the AI would add.')).toBeVisible();
	await expect(dialog.getByText('Writing the list …')).toBeVisible();
	await expect(dialog.getByText(`“${RAMBLE}”`)).toBeVisible();
	await expect(dialog.getByText('A local model can take longer', { exact: false })).toBeVisible();
	// Where the text goes is the quote's chip alone, on phone and computer: no line.
	await expect(dialog.getByText('local', { exact: true })).toBeVisible();
	await expect(dialog.getByText('Your text stays in your network.')).toHaveCount(0);
	// The refine's wait foot without "Let it run": Cancel alone, no faded submit.
	await expect(dialog.getByRole('button', { name: 'Write list' })).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
	// Escape goes back to the text and ends the request, so the model stops.
	const failed = page.waitForEvent('requestfailed', (r) => r === request);
	await page.keyboard.press('Escape');
	await failed;
	const field = dialog.getByRole('textbox', { name: 'Shopping list as text' });
	await expect(field).toHaveValue(RAMBLE);
	await expect(dialog.getByText('Writing the list …')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
});

test(
	'closing the dialog while the AI writes a list leaves the next one fresh',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await signIn(page);
		await stubAi(page, qwen3);
		const held: Route[] = [];
		await page.route('**/api/v1/shopping-lists/preview', (route) => void held.push(route));
		await page.goto('/lists');
		const open = page.getByRole('banner').getByRole('button', { name: 'Import list' });
		const d = page.getByRole('dialog', { name: 'Import list' });
		const text = d.getByRole('textbox').first();
		await open.click();
		await text.fill('we need milk and two packs of butter, and something for pasta tonight');
		await d.getByRole('button', { name: 'Write list' }).click();
		await expect.poll(() => held.length).toBe(1);
		// Leaving the wait ends the request, so no list opens later; closing
		// then makes the next opening a fresh form, not one still sending.
		const ended = page.waitForEvent('requestfailed', (r) => r === held[0].request());
		await page.keyboard.press('Escape');
		await ended;
		await expect(text).toBeEnabled();
		await page.keyboard.press('Escape');
		await expect(d).toBeHidden();
		await open.click();
		await expect(text).toHaveValue('');
		await expect(text).toBeEnabled();
		await expect(page).toHaveURL(/\/lists$/);
	}
);

test(
	"a list write the model's provider refuses says so, the text kept",
	{ tag: '@desktop-only' },
	async ({ page }) => {
		await signIn(page);
		await stubAi(page, qwen3);
		await page.route('**/api/v1/shopping-lists/preview', (route) =>
			route.fulfill({
				status: 502,
				json: {
					status: 502,
					detail: 'refused',
					errors: [{ location: 'body', code: 'ai_refused' }] satisfies Refusal[]
				}
			})
		);
		await page.goto('/lists');
		await page.getByRole('banner').getByRole('button', { name: 'Import list' }).click();
		const d = page.getByRole('dialog', { name: 'Import list' });
		const text = d.getByRole('textbox').first();
		const ramble = 'we need milk and two packs of butter, and something for pasta tonight';
		await text.fill(ramble);
		await d.getByRole('button', { name: 'Write list' }).click();
		await expect(d.locator('[data-list-failed]')).toContainText(
			'The AI provider refused the request'
		);
		await expect(text).not.toHaveAttribute('aria-invalid');
		await expect(text).toHaveValue(ramble);
	}
);

test(
	'a submit before the verdict waits for it: prose goes to the AI',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const person = `aiv${uniqueToken()}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: person, role: 'user' });
		await signIn(page, person);
		await stubAi(page, qwen3);
		// The service's verdict is slow; the model's answer never comes.
		let release = () => {};
		const verdict = new Promise<void>((resolve) => (release = resolve));
		await page.route('**/api/v1/shopping-lists/check', async (route) => {
			await verdict;
			await route.fulfill({ json: { structured: false } }).catch(() => {});
		});
		const written: boolean[] = [];
		await page.route('**/api/v1/shopping-lists/preview', (route) => {
			written.push(route.request().postDataJSON().ai);
		});
		const imported: string[] = [];
		await page.route('**/api/v1/shopping-lists/import', (route) => {
			imported.push(route.request().url());
			return route.fallback();
		});
		await page.goto('/lists');
		await startFromLists(page, 'import');
		const dialog = page.getByRole('dialog', { name: 'Import list' });
		const checking = page.waitForRequest('**/api/v1/shopping-lists/check');
		await dialog.getByRole('textbox', { name: 'Shopping list as text' }).fill(RAMBLE);
		await checking;
		// Before the verdict the submit still reads Import: pressed, it waits.
		await dialog.getByRole('button', { name: 'Import', exact: true }).click();
		release();
		await expect(dialog.getByText('Writing the list …')).toBeVisible();
		await expect.poll(() => written).toEqual([true]);
		expect(imported).toEqual([]);
	}
);

test(
	'an unreadable AI answer for a new list says so and tries again',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const person = `aiu${uniqueToken()}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: person, role: 'user' });
		await signIn(page, person);
		await stubAi(page, { text: { name: 'qwen3', local: false }, image: null });
		// The model first answers prose (no_items), then the list.
		let calls = 0;
		await page.route('**/api/v1/shopping-lists/preview', async (route) => {
			if (!route.request().postDataJSON().ai) return route.fallback();
			if (++calls === 1)
				return route.fulfill({
					status: 422,
					json: {
						status: 422,
						detail: 'refused',
						errors: [{ code: 'no_items', location: 'body.text' }] satisfies Partial<Refusal>[]
					}
				});
			await answerWith(route, AI_ANSWER);
		});
		await page.goto('/lists');
		await startFromLists(page, 'import');
		const dialog = page.getByRole('dialog', { name: 'Import list' });
		const field = dialog.getByRole('textbox', { name: 'Shopping list as text' });
		await field.fill(RAMBLE);
		await expect(dialog.getByRole('switch', { name: 'AI writes the list' })).toBeChecked();
		const write = dialog.getByRole('button', { name: 'Write list' });
		await write.click();
		// The AI's failure in the dialog's quiet box, never "no items" for the
		// member's own words, nor a field error with its bubble and problem bar.
		const notice = dialog.locator('[data-list-failed]');
		await expect(notice).toHaveRole('status');
		await expect(notice).toContainText('The AI’s answer could not be read');
		await expect(notice).toContainText('A second try often helps');
		await expect(dialog).not.toContainText('No items found');
		await expect(field).not.toHaveAttribute('aria-invalid');
		await expect(dialog.locator('#list-import-field-error')).toHaveCount(0);
		await expect(page.locator('[data-problem-bar]')).toHaveCount(0);
		await expect(field).toHaveValue(RAMBLE);
		await write.click();
		await expect(page.getByRole('dialog', { name: 'Review suggestions' })).toBeVisible();
	}
);

/** The model stubbed: the service reads `answer` as a paste, as it reads a model's answer. */
const answerWith = async (route: Route, answer: string) =>
	route.fulfill({
		response: await route.fetch({ postData: JSON.stringify({ text: answer, ai: false }) })
	});

/** A member of their own on the lists, with a model, whose answer for a new list is `answer`; counts the AI's requests. */
async function aiNewList(page: Page, prefix: string, answer: (route: Route) => Promise<void>) {
	const person = `${prefix}${uniqueToken()}`.slice(0, 20);
	await signIn(page);
	await createUser(page, { username: person, role: 'user' });
	await signIn(page, person);
	await stubAi(page, qwen3);
	const asked = { count: 0 };
	await page.route('**/api/v1/shopping-lists/preview', (route) => {
		if (!route.request().postDataJSON().ai) return route.fallback();
		asked.count++;
		return answer(route);
	});
	const created: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && /\/shopping-lists\/(import|write)$/.test(r.url()))
			created.push(r.url());
	});
	await page.goto('/lists');
	await startFromLists(page, 'import');
	const dialog = page.getByRole('dialog', { name: 'Import list' });
	const field = dialog.getByRole('textbox', { name: 'Shopping list as text' });
	await field.fill(RAMBLE);
	await expect(dialog.getByRole('switch', { name: 'AI writes the list' })).toBeChecked();
	return {
		dialog,
		field,
		asked,
		created,
		write: dialog.getByRole('button', { name: 'Write list' })
	};
}

test(
	'a new list the AI writes is checked first and holds only what was picked',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { write, created } = await aiNewList(page, 'ain', (route) =>
			answerWith(route, AI_ANSWER)
		);
		await write.click();
		const preview = page.getByRole('dialog', { name: 'Review suggestions' });
		await expect(preview.getByText('3 of 3 selected')).toBeVisible();
		// Nothing exists before the confirm.
		expect(created).toEqual([]);
		await expect(page).toHaveURL(/\/lists$/);
		await preview.getByRole('checkbox', { name: 'Take Milch' }).uncheck();
		await preview.getByRole('button', { name: 'Create list with 2 items' }).click();
		await expect(page.getByRole('heading', { level: 1, name: 'Wocheneinkauf' })).toBeVisible();
		expect(created).toHaveLength(1);
		await expect(openRows(page)).toHaveCount(2);
		await expect(page.getByRole('button', { name: 'Butter', exact: true })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Milch', exact: true })).toHaveCount(0);
	}
);

test(
	'back from the preview keeps the picks; the same text asks no second time',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { dialog, field, write, asked } = await aiNewList(page, 'aib', (route) =>
			answerWith(route, AI_ANSWER)
		);
		await write.click();
		const preview = page.getByRole('dialog', { name: 'Review suggestions' });
		await preview.getByRole('checkbox', { name: 'Take Milch' }).uncheck();
		await expect(preview.getByText('2 of 3 selected')).toBeVisible();
		await preview.getByRole('button', { name: 'Back to your input' }).click();
		await expect(field).toHaveValue(RAMBLE);
		// The kept answer is the way on: the submit says it goes back to the review.
		await expect(write).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Review suggestions' }).click();
		await expect(preview.getByText('2 of 3 selected')).toBeVisible();
		await expect(preview.getByRole('checkbox', { name: 'Take Milch' })).not.toBeChecked();
		expect(asked.count).toBe(1);
		// A changed text is read again.
		await preview.getByRole('button', { name: 'Back to your input' }).click();
		await field.fill(`${RAMBLE} und Eier`);
		await write.click();
		await expect(preview.getByText('3 of 3 selected')).toBeVisible();
		expect(asked.count).toBe(2);
	}
);

test(
	'an empty AI answer for a new list says so calmly, the text kept',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const { dialog, field, write } = await aiNewList(page, 'aie', (route) =>
			route.fulfill({ json: { name: '', items: [] } })
		);
		await write.click();
		const box = dialog.locator('[data-list-nothing]');
		await expect(box).toHaveRole('status');
		await expect(box).toContainText('The AI suggests nothing');
		await expect(dialog.locator('#list-import-field-error')).toHaveCount(0);
		await expect(field).toHaveValue(RAMBLE);
	}
);

const RAMBLE = 'Wir brauchen Milch, zwei Packungen Butter und irgendwas für Pasta heute Abend';
const AI_ANSWER = '```\nListe: Wocheneinkauf\nMilch\n2 Packungen Butter\n500 g Spaghetti\n```';

/** How long the undo toast of a removal stays (`ui/undo.ts`). */
const UNDO_TOAST = 7_000;
/** The instant the undo tests pin the page to. */
const UNDO_NOW = new Date('2026-11-18T10:00:00Z');

/**
 * Opens the item's sheet and removes it on a paused clock, so its undo toast
 * runs only as far as the test moves time.
 */
async function removeOnPausedClock(page: Page, name: string) {
	await page.getByRole('button', { name, exact: true }).click();
	const remove = page.getByRole('dialog').getByRole('button', { name: 'Remove from list' });
	await expect(remove).toBeVisible();
	await page.clock.pauseAt(new Date(UNDO_NOW.getTime() + 10 * 60_000));
	await remove.click();
	await expect(page.getByText(`${name} removed from the list`)).toBeVisible();
}

test(
	'a removed item comes back with Undo, and a live change meanwhile keeps it hidden',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const person = `undo${uniqueToken()}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: person, role: 'user' });
		await signIn(page, person);
		await page.clock.install({ time: UNDO_NOW });
		await newList(page, 'Undo');
		await addFree(page, 'Brot');
		const id = new URL(page.url()).pathname.split('/')[2];
		const removes: string[] = [];
		page.on('request', (r) => {
			if (r.url().includes('/items/remove')) removes.push(r.url());
		});

		await removeOnPausedClock(page, 'Brot');
		await expect(page.getByRole('button', { name: 'Check off Brot' })).toHaveCount(0);

		// Another change to the list arrives live; the removed item stays off.
		await page.request.post(`/api/v1/shopping-lists/${id}/items`, { data: { text: 'Eier' } });
		// The live update coalesces for 150 ms (`live.ts`) on the paused clock:
		// each look moves it on by that much, far short of the toast's 7 s.
		const eggs = page.getByRole('button', { name: 'Check off Eier' });
		await expect
			.poll(async () => {
				await page.clock.runFor(150);
				return eggs.count();
			})
			.toBe(1);
		await expect(page.getByRole('button', { name: 'Check off Brot' })).toHaveCount(0);

		await page.getByRole('button', { name: 'Undo' }).click();
		await expect(page.getByRole('button', { name: 'Check off Brot' })).toBeVisible();
		// Past the toast's own close, nothing is sent.
		await page.clock.fastForward(UNDO_TOAST + 1_000);
		// Frames wait on the paused clock: running it renders them.
		await page.clock.runFor(100);
		expect(removes).toEqual([]);
		await page.reload();
		await expect(page.getByRole('button', { name: 'Check off Brot' })).toBeVisible();
	}
);

test(
	'a removed item is deleted once its toast closes',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const person = `gone${uniqueToken()}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: person, role: 'user' });
		await signIn(page, person);
		await page.clock.install({ time: UNDO_NOW });
		await newList(page, 'Gone');
		await addFree(page, 'Brot');

		await removeOnPausedClock(page, 'Brot');
		const sent = page.waitForResponse((r) => r.url().includes('/items/remove'));
		// Off the toast, so hovering does not hold its timer.
		await page.mouse.move(0, 0);
		await page.clock.fastForward(UNDO_TOAST);
		expect((await sent).ok()).toBe(true);
		await page.reload();
		await expect(page.getByRole('heading', { level: 1, name: 'Gone' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Check off Brot' })).toHaveCount(0);
	}
);

test(
	'a recipe leaves the list once its items are removed',
	{ tag: '@desktop-only' },
	async ({ page }) => {
		const token = uniqueToken();
		const person = `gone${token}`.slice(0, 20);
		await signIn(page);
		await createUser(page, { username: person, role: 'user' });
		await signIn(page, person);
		const title = `Klopse ${token}`;
		const recipe = await createRecipe(page, { ...loadFixture(0, 'de'), title });
		const made = await page.request.post('/api/v1/shopping-lists', {
			data: { name: `Lauf ${token}` }
		});
		const { id } = (await made.json()) as { id: string };
		const added = await page.request.post(`/api/v1/shopping-lists/${id}/recipes`, {
			data: {
				recipeId: recipe.id,
				servings: 4,
				ingredients: [
					{ group: 0, index: 0 },
					{ group: 0, index: 1 }
				]
			}
		});
		const { items } = (await added.json()) as { items: { name: string }[] };
		await page.request.post(`/api/v1/shopping-lists/${id}/items`, { data: { text: '2 l Milch' } });

		await page.goto(`/lists/${id}`);
		await page.getByRole('radio', { name: 'Recipe' }).click();
		await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible();
		for (const { name } of items)
			await page.getByRole('button', { name: `Check off ${name}` }).click();
		await page.getByRole('button', { name: 'Remove done' }).click();

		// Gone at once, while the toast still offers Undo, and after a reload.
		await expect(page.getByText('2 done items removed')).toBeVisible();
		await expect(page.getByText(title)).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Milch', exact: true })).toBeVisible();
		await page.reload();
		await expect(page.getByRole('button', { name: 'Milch', exact: true })).toBeVisible();
		await expect(page.getByText(title)).toHaveCount(0);
	}
);
