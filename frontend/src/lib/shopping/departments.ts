import { m } from '#lib/paraglide/messages.js';
import type { Department } from '#lib/api/shopping.js';

/** Aisle order of a shopping trip. */
export const DEPARTMENTS: Department[] = [
	'produce',
	'bakery',
	'chilled',
	'meat',
	'pantry',
	'frozen',
	'drinks',
	'household',
	'other'
];

// One call per key, as in #lib/user/color-label.ts: a computed `m[...]` lookup
// keeps every message of both languages, mail and AI prompts included, in
// the eager bundle, since the compiler can no longer tell which ones are used.
const LABELS: Record<Department, () => string> = {
	produce: m.shopping_department_produce,
	bakery: m.shopping_department_bakery,
	chilled: m.shopping_department_chilled,
	meat: m.shopping_department_meat,
	pantry: m.shopping_department_pantry,
	frozen: m.shopping_department_frozen,
	drinks: m.shopping_department_drinks,
	household: m.shopping_department_household,
	other: m.shopping_department_other
};

export function departmentLabel(d: Department): string {
	return LABELS[d]();
}
