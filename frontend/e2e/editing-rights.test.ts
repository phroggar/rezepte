import { expect, test } from '@playwright/test';
import {
	createRecipe,
	createUser,
	loadFixture,
	login,
	openRecipeMenu,
	patchSettings,
	switchTo,
	uniqueToken
} from './helpers';

// The editing lock is instance-wide and the suite shares one instance, so
// only the desktop project runs this file's one test: were both projects to
// flip it, one project's reset would open the instance in the middle of the
// other's test. The menu checked below is the same component on both
// viewports.
test(
	'the instance-wide lock hides editing from other members until the author opens the recipe',
	{ tag: '@desktop-only' },
	async ({ page, browser }) => {
		// The test starts from an open instance and opens it again whatever
		// happened.
		try {
			const token = uniqueToken();
			const anna = `anna${token}`.slice(0, 20);
			const ben = `ben${token}`.slice(0, 20);

			await login(page);
			await createUser(page, { username: anna, role: 'user' });
			await createUser(page, { username: ben, role: 'user' });
			await patchSettings(page, { recipesLockedByDefault: false });

			// The owner flips the instance-wide lock where the people are managed.
			await page.goto('/settings/users');
			const lock = page.getByRole('switch', { name: 'Only authors and admins edit recipes' });
			await expect(lock).not.toBeChecked();
			await lock.click();
			await expect(page.getByText('Recipes are now locked to their authors')).toBeVisible();
			await expect(lock).toBeChecked();

			await switchTo(page, anna);
			const recipe = await createRecipe(page, {
				...loadFixture(0),
				title: `Anna's bread ${token}`
			});

			// Ben reads the recipe but may neither edit nor delete it, and the
			// colophon says who can.
			await switchTo(page, ben);
			await page.goto(`/recipes/${recipe.slug}`);
			await expect(page.getByText(`Only ${anna} and admins can edit this recipe.`)).toBeVisible();
			await openRecipeMenu(page);
			await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Edit' })).toHaveCount(0);
			await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);

			// A bookmarked editor sends him back to the recipe.
			await page.goto(`/recipes/${recipe.slug}/edit`);
			await expect(page).toHaveURL(`/recipes/${recipe.slug}`);

			// Anna opens her recipe to everyone from the editor's last section.
			await switchTo(page, anna);
			await page.goto(`/recipes/${recipe.slug}`);
			await expect(page.getByText('Only you and admins can edit this recipe.')).toBeVisible();
			await page.goto(`/recipes/${recipe.slug}/edit`);
			await page.getByRole('radio', { name: 'Everyone' }).click();
			await expect(
				page.getByText('Everyone may edit this recipe. Only you and admins can delete it.')
			).toBeVisible();
			await page.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(page).toHaveURL(`/recipes/${recipe.slug}`);
			await expect(page.getByText('and admins can edit this recipe.')).toHaveCount(0);

			// Ben may edit it now - but opening a recipe never opens deleting it.
			await switchTo(page, ben);
			await page.goto(`/recipes/${recipe.slug}`);
			await expect(
				page.getByRole('heading', { level: 1, name: `Anna's bread ${token}` })
			).toBeVisible();
			await expect(page.getByText('and admins can edit this recipe.')).toHaveCount(0);
			await openRecipeMenu(page);
			await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
			await page.getByRole('menuitem', { name: 'Edit' }).click();
			await expect(page).toHaveURL(`/recipes/${recipe.slug}/edit`);
			// He is not the author, so he reads who opened it instead of a control.
			await expect(page.getByText(`${anna} has opened this recipe to everyone.`)).toBeVisible();
			await expect(page.getByRole('radio', { name: 'Everyone' })).toHaveCount(0);
		} finally {
			const admin = await browser.newPage();
			await login(admin);
			await patchSettings(admin, { recipesLockedByDefault: false });
			await admin.close();
		}
	}
);
