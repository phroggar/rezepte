import { describe, expect, test } from 'bun:test';
import { checkMigrationTable, checkPatchMigrations, latestMigration } from './migrations';

const table = `| Going back to | Migration |
| --- | --- |
| 1.7 | 33 |
| 1.6 | 32 |
`;

describe('latestMigration', () => {
	test('takes the highest numbered .sql file', () => {
		expect(latestMigration(['0001_init.sql', '0033_focus.sql', '0009_x.sql', 'embed.go'])).toBe(33);
	});

	test('counts a Go migration', () => {
		expect(latestMigration(['0040_x.sql', '0041_words.go', 'doc.go'])).toBe(41);
	});
});

describe('checkMigrationTable', () => {
	test('accepts the row of this minor with the latest migration', () => {
		expect(checkMigrationTable(table, 33, 'v1.7.0')).toBeNull();
		expect(checkMigrationTable(table, 33, 'v1.7.2')).toBeNull();
	});

	test('names a missing row', () => {
		expect(checkMigrationTable(table, 35, 'v1.8.0-rc1')).toContain('has no row for 1.8');
	});

	test('names a row that is behind', () => {
		expect(checkMigrationTable(table, 34, 'v1.7.0')).toContain('says 1.7 is at migration 33');
	});

});

describe('checkPatchMigrations', () => {
	test('refuses a patch release that adds a migration, even with its row updated', () => {
		expect(checkPatchMigrations('v1.7.1', ['0034_x.sql'])).toContain('a patch release adds no migration');
	});

	test('lets a minor release or a patch without migrations through', () => {
		expect(checkPatchMigrations('v1.8.0', ['0034_x.sql'])).toBeNull();
		expect(checkPatchMigrations('v1.8.0-rc1', ['0034_x.sql'])).toBeNull();
		expect(checkPatchMigrations('v1.7.1', [])).toBeNull();
	});

	test('does not read 1.10 as 1.1', () => {
		expect(checkMigrationTable('| 1.10 | 40 |\n', 40, 'v1.1.0')).toContain('has no row for 1.1');
	});
});
