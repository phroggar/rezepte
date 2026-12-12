import { limits } from '#lib/api/limits.gen.js';

const recipe = limits['create-recipe'];
const item = limits['add-shopping-item'];
const paste = limits['import-shopping-list'];

/**
 * The one place a form field meets its schema path. Components read
 * `rules.recipe.title`, never a number.
 */
export const rules = {
	recipe: {
		title: recipe.title,
		description: recipe.description,
		sourceName: recipe.sourceName,
		sourceUrl: recipe.sourceUrl,
		servings: recipe.servings,
		prepMinutes: recipe.prepMinutes,
		cookMinutes: recipe.cookMinutes,
		tag: recipe['tags[]'],
		tags: recipe.tags,
		groupName: recipe['ingredientGroups[].name'],
		ingredientGroups: recipe.ingredientGroups,
		ingredients: recipe['ingredientGroups[].ingredients'],
		quantity: recipe['ingredientGroups[].ingredients[].quantity'],
		unit: recipe['ingredientGroups[].ingredients[].unit'],
		name: recipe['ingredientGroups[].ingredients[].name'],
		note: recipe['ingredientGroups[].ingredients[].note'],
		steps: recipe.steps,
		stepText: recipe['steps[].text'],
		referenceWord: recipe['steps[].references[].word'],
		stepTime: recipe['steps[].times[].phrase'],
		stepSeconds: recipe['steps[].times[].seconds']
	},
	shopping: {
		quantity: item.quantity,
		unit: item.unit,
		text: item.text,
		listName: limits['create-shopping-list'].name,
		renameList: limits['rename-shopping-list'].name,
		paste: paste.text,
		pasteName: paste.name,
		/** Each text path by the endpoint it goes to: a paste into a list, or either preview (one limit). */
		pasteInto: limits['import-into-shopping-list'].text,
		preview: limits['preview-shopping-list'].text
	},
	plan: {
		name: limits['create-meal-plan'].name,
		renamePlan: limits['rename-meal-plan'].name,
		newListName: limits['plan-to-shopping-list'].newListName,
		entryTitle: limits['add-meal-plan-entry'].title,
		staple: limits['set-meal-plan-staple'].name,
		stapleSearch: limits['list-ingredients']['query.q']
	},
	diary: { body: limits['add-comment'].body },
	/** How many recipes one export or one PDF takes. */
	transfer: { export: limits['export-recipes'].recipeIds, pdf: limits['create-pdf'].recipes },
	settings: {
		displayName: limits['update-own-profile'].displayName,
		email: limits['update-own-profile'].email,
		// Sent as typed: spaces count.
		password: { ...limits['change-own-password'].password, trim: false }
	},
	users: {
		username: limits['create-user'].username,
		displayName: limits['create-user'].displayName,
		email: limits['create-user'].email
	},
	tokens: { name: limits['create-api-token'].name },
	mail: {
		from: limits['update-mail-settings'].from,
		host: limits['update-mail-settings'].host,
		port: limits['update-mail-settings'].port
	},
	ai: {
		baseUrl: limits['update-ai-settings'].baseUrl,
		model: limits['update-ai-settings'].model,
		key: limits['update-ai-settings'].key,
		name: limits['update-ai-settings'].name,
		scans: limits['update-ai-settings'].scans
	},
	oidc: {
		issuer: limits['update-sign-in-settings'].issuer,
		clientId: limits['update-sign-in-settings'].clientId
	},
	/** The recipe search, wherever it is typed: the palette, the list, a plan's add sheet. */
	recipeSearch: limits['list-recipes']['query.q'],
	recipeImport: {
		url: limits['create-recipe-draft'].url,
		text: limits['create-recipe-draft'].text,
		/** The member's own text to the AI: a scan of text alone. */
		aiText: limits['start-recipe-scan'].text
	},
	/** The note to the AI that refines the open recipe. */
	refineNote: limits['refine-recipe'].note,
	scan: {
		/** The most pages one scan takes. */
		maxPages: limits['start-recipe-scan'].photo.maxItems
	}
} as const;
