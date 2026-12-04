import type { UserColor } from '#lib/user/color.js';
import { buildListQuery, DEFAULT_SORT, type ListQuery } from '#lib/recipe/query.js';
import type { ImageFocus } from '#lib/images/focus.js';
import { api } from './client';
import { uploadWithProgress } from './upload';

// Contract types (binding for both the backend and the frontend, see
// docs/superpowers/plans/2026-09-17-phase-3-recipe-core.md, "API contract").

/**
 * Somebody a recipe names - who wrote it, who last changed it. The service
 * sends the whole of it, so a card names and colors its author without a
 * second request, and a token scoped to recipes:read, which cannot read
 * /api/v1/people, still gets the names.
 */
export type Person = {
	id: string;
	/** The login name, which `?author=` filters by. */
	username: string;
	displayName: string;
	/** The palette token of the person, for the author circle. */
	color: UserColor;
	/** The current picture, null without one; see avatarUrl. */
	avatarId: string | null;
};

export type RecipeCard = {
	id: string;
	slug: string;
	title: string;
	/** The description's first sentence, at most 160 characters; empty without a description. */
	summary: string;
	tags: string[];
	totalMinutes: number | null;
	coverImageId: string | null;
	updatedAt: string;
	/** Whether the signed-in user has starred this recipe. */
	favorite: boolean;
	/** How many members marked this recipe tasty; the same for everyone. */
	tastyCount: number;
	/** Whether the signed-in user is one of them. */
	tasty: boolean;
	/** Photos on the recipe and the bytes their largest variants take. */
	imageCount: number;
	imageBytes: number;
	/** The cover's pixel size, so a card can hold its photo's shape before it loads. */
	coverWidth: number | null;
	coverHeight: number | null;
	/** The cover's focus point; null without a cover. */
	coverFocus: ImageFocus | null;
	/** Who wrote the recipe and who last changed it, shown as initials. */
	createdBy: Person;
	updatedBy: Person;
	/** Unseen diary entries the member should notice: they wrote the recipe or an entry on it. */
	newComments: boolean;
	/** Where a search found the recipe; only on a search's results. */
	match?: SearchMatch;
	/** How the recipe fits the ingredient chips; only when the search has chips or a pantry. */
	pantry?: { chips: number; used: string[]; missing: PantryItem[] };
};

/** An ingredient by its display name and the key recipes are matched by. */
export type PantryItem = { name: string; key: string };

/** The fields a search finds a word in, strongest first. */
export type SearchSection = 'title' | 'tags' | 'ingredients' | 'description';

/** A run of a find's text; `hit` marks what the search word matched. */
export type FindPart = { text: string; hit: boolean };

/**
 * Where search words were found outside the title, one per field: the field,
 * up to two matching tags or ingredients (or one excerpt of the description)
 * and how many more matched.
 */
export type SearchFind = {
	field: Exclude<SearchSection, 'title'>;
	items: { parts: FindPart[] }[];
	more: number;
};

/**
 * The section a search hit is grouped under and what it was found by; `title`
 * is the title with its hits marked, when a word was found in it.
 */
export type SearchMatch = { section: SearchSection; title?: FindPart[]; finds: SearchFind[] };

/** A photo as a gallery shows it, on the recipe page and on a share. */
export type GalleryImage = {
	id: string;
	width: number;
	height: number;
	position: number;
	/** The point every crop of the photo keeps in view. */
	focus: ImageFocus;
};

/** A recipe's photo as its editor knows it. */
export type Image = GalleryImage & {
	/** The disk space the photo takes, across its three variants. */
	sizeBytes: number;
	/** When the photo was added, as an ISO date. */
	createdAt: string;
};

export type ImageVariant = 'thumb' | 'detail' | 'original';

export type Ingredient = {
	quantity: number | null;
	unit: string | null;
	name: string;
	note: string | null;
};

export type IngredientGroup = {
	name: string | null;
	ingredients: Ingredient[];
};

/**
 * One word of a step's text, tied to an ingredient of the same recipe.
 * `word` and `ingredient` differ when the sentence says "Fleisch" and the list
 * says "Rinderbraten"; `group` breaks the tie between two entries of one name
 * and is null for the unnamed group.
 */
export type IngredientRef = { word: string; groupName: string | null; ingredientName: string };

export type StepTime = { phrase: string; seconds: number; maxSeconds?: number };
/** A phrase of a step's text that opens one of the recipe's photos. */
export type StepPhoto = { phrase: string; imageId: string };
export type Step = {
	text: string;
	references: IngredientRef[];
	times: StepTime[];
	photos?: StepPhoto[];
};

/** Who besides the author and admins may edit; `default` follows the instance-wide setting. */
export type EditPolicy = 'default' | 'open' | 'locked';

export type RecipeInput = {
	title: string;
	description: string;
	servings: number;
	prepMinutes: number | null;
	cookMinutes: number | null;
	sourceUrl: string | null;
	/** A book, a website or a person; printed after "Adapted from". */
	sourceName: string | null;
	tags: string[];
	ingredientGroups: IngredientGroup[];
	steps: Step[];
	/** Optional: an update without it keeps the stored policy. */
	editPolicy?: EditPolicy;
};

export type Recipe = RecipeInput & {
	id: string;
	slug: string;
	coverImageId: string | null;
	images: Image[];
	createdAt: string;
	createdBy: Person;
	updatedAt: string;
	updatedBy: Person;
	/** Prep plus cook time, as the cards count it; null when neither is set. */
	totalMinutes: number | null;
	/** Whether the signed-in user has starred this recipe. */
	favorite: boolean;
	/** How many members marked this recipe tasty, and who, in the order they did. */
	tastyCount: number;
	tastyBy: Person[];
	/** Whether the signed-in user is one of them. */
	tasty: boolean;
	/** The effective state: the policy resolved against the instance-wide setting. */
	locked: boolean;
	/** What the signed-in user may do with this recipe, decided by the server. */
	canEdit: boolean;
	canDelete: boolean;
	canChangePolicy: boolean;
};

/**
 * The fields `RecipeView` renders: both the signed-in detail page's `Recipe`
 * and the public share's `PublicRecipe` carry them. `id` is kept as a
 * client-side key only (servings memory, gallery keys) - `RecipeView` never
 * sends it to the server itself, only through `imageSrc`'s default.
 */
export type RecipeContent = Pick<
	Recipe,
	| 'id'
	| 'title'
	| 'description'
	| 'servings'
	| 'prepMinutes'
	| 'cookMinutes'
	| 'sourceUrl'
	| 'sourceName'
	| 'tags'
	| 'ingredientGroups'
	| 'steps'
	| 'coverImageId'
> & {
	// The share's photos carry no size or date: only the editor shows those.
	images: GalleryImage[];
};

export type RecipePage = {
	items: RecipeCard[];
	page: number;
	limit: number;
	total: number;
	/** A search's results counted by section, over all pages; only on a search. */
	sections?: Partial<Record<SearchSection, number>>;
	/** Ingredient search: recipes per chips-used count, the shared missing row and the ticks. */
	pantry?: { sections?: Record<number, number>; row: PantryItem[]; ticked: PantryItem[] };
};

export type Tag = { name: string; count: number };

/** Most images the API accepts per recipe. */
export const MAX_IMAGES = 20;

/** Upload types the API decodes; also the file input's `accept` list. */
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Largest upload the API accepts (10 MiB, `MaxUploadBytes` in the service).
 * Checked before the request so an oversized pick is refused right away
 * instead of after a pointless upload.
 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Lists recipe cards, optionally filtered by search term and/or a
 * combination of tags, paginated.
 *
 * The filters go through `buildListQuery`, the same serializer the
 * overview's URL uses, so both omit a default the same way; only `limit`,
 * which the URL never carries, is added here.
 *
 * `init` is forwarded to the underlying `fetch` call (e.g. `{ signal }` to
 * cancel a stale request when the overview page's filters change again
 * before this one resolves).
 */
export function listRecipes(
	params: Partial<ListQuery> & { limit?: number } = {},
	init: RequestInit = {}
): Promise<RecipePage> {
	const query = new URLSearchParams(
		buildListQuery({
			q: params.q ?? '',
			tags: params.tags ?? [],
			ingredients: params.ingredients ?? [],
			have: params.have ?? [],
			maxMinutes: params.maxMinutes ?? 0,
			favorites: params.favorites ?? false,
			author: params.author ?? '',
			sort: params.sort ?? DEFAULT_SORT,
			page: params.page ?? 1
		})
	);
	if (params.limit !== undefined) {
		query.set('limit', String(params.limit));
	}
	const qs = query.toString();
	return api<RecipePage>(`/recipes${qs ? `?${qs}` : ''}`, init);
}

/** Sets or clears the star on a recipe for the signed-in user. */
export async function setFavorite(id: string, on: boolean): Promise<void> {
	await api<void>(`/recipes/${encodeURIComponent(id)}/favorite`, {
		method: on ? 'PUT' : 'DELETE'
	});
}

/**
 * Sets or clears the signed-in user's tasty mark on a recipe. The service
 * answers 403 when the recipe is the user's own.
 */
export async function setTasty(id: string, on: boolean): Promise<void> {
	await api<void>(`/recipes/${encodeURIComponent(id)}/tasty`, {
		method: on ? 'PUT' : 'DELETE'
	});
}

/** Fetches a single recipe by its id. */
export function getRecipe(id: string): Promise<Recipe> {
	return api<Recipe>(`/recipes/${encodeURIComponent(id)}`);
}

/** Fetches a single recipe by its human-readable slug. */
export function getRecipeBySlug(slug: string): Promise<Recipe> {
	return api<Recipe>(`/recipes/by-slug/${encodeURIComponent(slug)}`);
}

/** Creates a new recipe. */
export function createRecipe(input: RecipeInput): Promise<Recipe> {
	return api<Recipe>('/recipes', { method: 'POST', body: JSON.stringify(input) });
}

/** Replaces a recipe's content. */
export function updateRecipe(id: string, input: RecipeInput): Promise<Recipe> {
	return api<Recipe>(`/recipes/${encodeURIComponent(id)}`, {
		method: 'PUT',
		body: JSON.stringify(input)
	});
}

/** Deletes a recipe. */
export function deleteRecipe(id: string): Promise<void> {
	return api<void>(`/recipes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/**
 * URL of one rendition of an image. Served outside `/api/v1` by a plain
 * file route (session cookie required) with a one-year immutable cache:
 * image ids are never reused, so the URL can be used as an `<img src>`
 * directly and cached freely.
 */
export function imageUrl(recipeId: string, imageId: string, variant: ImageVariant): string {
	return `/images/${encodeURIComponent(recipeId)}/${encodeURIComponent(imageId)}/${variant}.jpg`;
}

/** Uploads one image; the server appends it and makes it the cover if the recipe had none. */
export function uploadImage(
	recipeId: string,
	file: File,
	onProgress?: (f: number) => void
): Promise<Image> {
	const body = new FormData();
	body.append('file', file, file.name);
	return uploadWithProgress<Image>(`/recipes/${encodeURIComponent(recipeId)}/images`, body, {
		onProgress
	});
}

/**
 * Deletes an image; the server promotes the next image to cover if needed.
 * `keepalive` lets the request outlive the page that sends it.
 */
export function deleteImage(
	recipeId: string,
	imageId: string,
	{ keepalive = false } = {}
): Promise<void> {
	return api<void>(
		`/recipes/${encodeURIComponent(recipeId)}/images/${encodeURIComponent(imageId)}`,
		{ method: 'DELETE', keepalive }
	);
}

/** Sets the point every crop of the photo keeps in view. */
export function setImageFocus(
	recipeId: string,
	imageId: string,
	focus: ImageFocus
): Promise<Image> {
	return api<Image>(
		`/recipes/${encodeURIComponent(recipeId)}/images/${encodeURIComponent(imageId)}`,
		{ method: 'PATCH', body: JSON.stringify({ focus }) }
	);
}

/** Sets the display order; `imageIds` must list every image exactly once, and the first becomes the cover. */
export async function reorderImages(recipeId: string, imageIds: string[]): Promise<Image[]> {
	const page = await api<{ items: Image[] }>(
		`/recipes/${encodeURIComponent(recipeId)}/images/order`,
		{ method: 'PUT', body: JSON.stringify({ imageIds }) }
	);
	return page.items;
}

/**
 * Lists the tags in use, with how many recipes carry each. Given the
 * overview's filters, only the tags of the recipes they match, counted among
 * those; the order is not a filter here.
 */
export async function listTags(
	params: Partial<Pick<ListQuery, 'q' | 'tags' | 'maxMinutes' | 'favorites' | 'author'>> = {},
	init: RequestInit = {}
): Promise<Tag[]> {
	const qs = buildListQuery({
		q: '',
		tags: [],
		ingredients: [],
		have: [],
		maxMinutes: 0,
		favorites: false,
		author: '',
		...params,
		sort: DEFAULT_SORT,
		page: 1
	});
	const page = await api<{ items: Tag[] }>(`/tags${qs ? `?${qs}` : ''}`, init);
	return page.items;
}

/** `username` is what the ?author= filter matches; the rest is what the facet shows. */
export type Author = Person & { count: number };

/**
 * Everyone who wrote at least one recipe, most recipes first, for the
 * overview's "Added by" filter. A facet of the recipe list; who has an
 * account at all is `listPeople` in `#lib/api/users`.
 */
export async function listAuthors(): Promise<Author[]> {
	const page = await api<{ items: Author[] }>('/authors');
	return page.items;
}

/** A blank `RecipeInput` for the "new recipe" form: one unnamed ingredient group with one empty row, 4 servings, one empty step. */
export function emptyInput(): RecipeInput {
	return {
		title: '',
		description: '',
		servings: 4,
		prepMinutes: null,
		cookMinutes: null,
		sourceUrl: null,
		sourceName: null,
		tags: [],
		ingredientGroups: [
			{ name: null, ingredients: [{ quantity: null, unit: null, name: '', note: null }] }
		],
		steps: [{ text: '', references: [], times: [] }],
		editPolicy: 'default'
	};
}

/**
 * The address to share a recipe by. `path` carries a share token that shows
 * the recipe's title and cover in link previews until `expiresAt`, when the
 * instance shows recipes to share links; otherwise it is the plain path and
 * `expiresAt` is null.
 */
export type ShareLink = { path: string; expiresAt: string | null };

export function createShareLink(id: string): Promise<ShareLink> {
	return api<ShareLink>(`/recipes/${encodeURIComponent(id)}/share-link`, { method: 'POST' });
}
