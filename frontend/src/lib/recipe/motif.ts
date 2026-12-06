// The line drawing on the cover of a recipe without a photo (`CoverArt`).

/** Drawings that carry no meaning, spread over recipes nothing names. */
const NEUTRAL = ['plate', 'cloche', 'pot', 'pan', 'whisk'] as const;

export type Motif =
	(typeof NEUTRAL)[number] | 'bowl' | 'cup' | 'coupe' | 'bread' | 'salad' | 'pasta';

// What a recipe's title words or tags say it is. Matched against a word's
// end, with an optional inflection: German puts a compound's head last, so
// "Linseneintopf" is a stew, "Bananenbrot" bread and "Brotsalat" a salad,
// and "tee" never matches "Steak". English titles keep their words apart,
// so the same rule finds "Lentil soup". The first rule that matches wins:
// pancakes come before cakes.
const RULES: [Motif, string[]][] = [
	['pan', ['pfannkuchen', 'eierkuchen', 'pancake']],
	['cup', ['getränk', 'tee', 'kaffee', 'kakao', 'punsch', 'drink', 'tea', 'coffee', 'cocoa']],
	['bowl', ['suppe', 'eintopf', 'brühe', 'soup', 'stew', 'broth']],
	['coupe', ['dessert', 'nachtisch', 'nachspeise', 'süß', 'kuchen', 'torte', 'cake', 'pudding']],
	['bread', ['brot', 'brötchen', 'backen', 'bread']],
	['salad', ['salat', 'salad']],
	['pasta', ['pasta', 'nudel', 'spaghetti', 'tagliatelle', 'penne', 'noodle']]
];
const MATCHERS = RULES.map(
	([motif, stems]) => [motif, new RegExp(`(${stems.join('|')})(e|en|n|s|es)?$`)] as const
);

type Covered = { id: string; title: string; tags: string[]; coverImageId: string | null };

/**
 * The motif a recipe's title or tags name, or null when nothing does. The
 * title first: a compound's head names the dish ("Bananenbrot" is bread),
 * where tags such as "süß" or "backen" only describe it.
 */
export function namedMotif(recipe: Pick<Covered, 'title' | 'tags'>): Motif | null {
	for (const text of [recipe.title, recipe.tags.join(' ')]) {
		const words = text.toLowerCase().split(/[^\p{L}]+/u);
		const hit = MATCHERS.find(([, pattern]) => words.some((word) => pattern.test(word)));
		if (hit) return hit[0];
	}
	return null;
}

function neutralIndex(id: string): number {
	const hash = [...id].reduce((h, char) => (h * 33 + char.charCodeAt(0)) | 0, 5) >>> 0;
	return hash % NEUTRAL.length;
}

/**
 * The motifs the overview last drew, by recipe id, so a recipe opened from
 * the list draws the card's motif on its cover and the glide joins the two
 * (`TextCover`). A recipe the list never showed takes its own pick.
 */
export const listedMotifs = new Map<string, Motif>();

/**
 * Each text card's motif, in list order. A named motif stays as it is; any
 * other recipe takes a neutral one from a hash of its id, stepped on past
 * the motifs of the last three text cards before it, so neighbors in the
 * list rarely repeat. Photo cards neither take one nor break the run. Only
 * earlier cards decide a card's motif, so "Load more" never changes one
 * already on screen.
 */
export function coverMotifs(recipes: Covered[]): Map<string, Motif> {
	const motifs = new Map<string, Motif>();
	const recent: Motif[] = [];
	for (const recipe of recipes) {
		if (recipe.coverImageId !== null) continue;
		let motif = namedMotif(recipe);
		if (!motif) {
			const start = neutralIndex(recipe.id);
			for (let step = 0; step < NEUTRAL.length; step++) {
				motif = NEUTRAL[(start + step) % NEUTRAL.length];
				if (!recent.includes(motif)) break;
			}
		}
		motifs.set(recipe.id, motif!);
		recent.push(motif!);
		if (recent.length > 3) recent.shift();
	}
	return motifs;
}
