// The user docs list, for every minor release, the last migration it knows,
// so someone going back can run --migrate-down-to with that number. Only a
// release knows its own row, so release:finish refuses one whose row is
// missing or behind the migrations directory. See
// docs/memory/content/howtos/release.mdx.

export const UPDATES_PATH = 'docs/user/content/(hosting)/operations/updates.mdx';
export const MIGRATIONS_DIR = 'service/internal/db/migrations';

/** The highest number among goose's migration files, `0033_focus.sql` → 33; a Go one (`0041_x.go`) counts too. */
export function latestMigration(files: string[]): number {
	return Math.max(0, ...files.map((f) => /^(\d+)_.*\.(?:sql|go)$/.exec(f)).filter((m) => m !== null).map((m) => Number(m[1])));
}

/** Why the table lacks the release's row with the latest migration, or null when it has it. */
export function checkMigrationTable(src: string, latest: number, tag: string): string | null {
	const minor = tag.replace(/^v/, '').split('.').slice(0, 2).join('.');
	const row = new RegExp(`^\\| ${minor.replace('.', '\\.')} \\| (\\d+) \\|$`, 'm').exec(src);
	if (row && Number(row[1]) === latest) return null;
	const found = row ? `says ${minor} is at migration ${row[1]}` : `has no row for ${minor}`;
	return `${UPDATES_PATH}: the table under "Take the database back" ${found}, but the last migration is ${latest} - put "| ${minor} | ${latest} |" at its top and commit it`;
}

/**
 * Why a patch release may not ship, given the migration files added since the
 * release before it, or null. The table has one row per minor version; a
 * patch that added a migration would make its row wrong for the .0 before
 * it, so that change ships as a minor.
 */
export function checkPatchMigrations(tag: string, added: string[]): string | null {
	const patch = Number(tag.replace(/^v/, '').split(/[.-]/)[2] ?? 0);
	if (patch === 0 || added.length === 0) return null;
	return `${tag} adds ${added.join(', ')}: a patch release adds no migration - release it as the next minor version`;
}
