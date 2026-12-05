import { expect, test } from 'bun:test';
import { blocksOf, budget, budgetOf, copies, COPIED_RUN, MAX_PARAGRAPH_WORDS, MAX_SENTENCE_WORDS, MAX_TRAP_WORDS } from './memory-audit';

const w = (n: number, word = 'word') => Array(n).fill(word).join(' ');
// Sentences of ten words, so only the block's size is under test.
const prose = (n: number) => Array(n / 10).fill(`Word ${w(8)} end.`).join(' ');
const distinct = (n: number, stem: string) => Array.from({ length: n }, (_, i) => `${stem}${i}`).join(' ');

test('a page budget follows the folder, and an index page has its own', () => {
	expect(budgetOf('features/meal-plan.mdx').max).toBe(1500);
	expect(budgetOf('conventions/go.mdx').max).toBe(1500);
	expect(budgetOf('architecture/design-system/sheets.mdx').max).toBe(2000);
	expect(budgetOf('howtos/run-dev.mdx').max).toBe(1000);
	expect(budgetOf('howtos/index.mdx').max).toBe(800);
	expect(budgetOf('roadmap.mdx').max).toBe(800);
});

test('code, headings, frontmatter and tag lines are not counted; table cells count toward the page only', () => {
	const src = ['---', `title: ${w(500)}`, '---', `## ${w(500)}`, '```', w(500), '```', '<Callout type="warn" title="Traps">', '</Callout>', '| a | b |', '| --- | --- |', `| ${w(200)} | ${w(100)} |`].join('\n');
	const r = budget('howtos/x.mdx', src);
	expect(r.words).toBe(302);
	expect(r.problems).toEqual([]);
});

test('a page past its budget is told to cut or split', () => {
	const src = Array(11).fill(prose(100)).join('\n\n');
	const r = budget('howtos/x.mdx', src);
	expect(r.words).toBe(1100);
	expect(r.problems).toHaveLength(1);
	expect(r.problems[0]).toContain('1,100 words (max 1,000 for a how-to)');
	expect(budget('features/x.mdx', src).problems).toEqual([]);
});

test('a paragraph and a list item are each held to the paragraph budget', () => {
	expect(budget('features/x.mdx', prose(MAX_PARAGRAPH_WORDS)).problems).toEqual([]);
	const long = budget('features/x.mdx', `intro\n\n- ${prose(MAX_PARAGRAPH_WORDS)} More.\n- short`);
	expect(long.long.paragraphs).toBe(1);
	expect(long.problems[0]).toContain('features/x.mdx:3: paragraph of 121 words');
});

test('a sentence past its budget is quoted', () => {
	const r = budget('features/x.mdx', `Short one. Word ${w(MAX_SENTENCE_WORDS)}.`);
	expect(r.long.sentences).toBe(1);
	expect(r.problems[0]).toContain(`sentence of ${MAX_SENTENCE_WORDS + 1} words`);
});

test('a bold lead sentence ends at its full stop, inside the markup', () => {
	const half = w(MAX_SENTENCE_WORDS - 15);
	expect(budget('features/x.mdx', `**Rule ${half}.** Reason ${half}.`).problems).toEqual([]);
	expect(budget('features/x.mdx', `"Quote ${half}." Reason ${half}.`).problems).toEqual([]);
	expect(budget('features/x.mdx', `**Rule ${half}** reason ${half}.`).long.sentences).toBe(1);
});

test('a Traps bullet has the smaller budget; the same bullet elsewhere does not', () => {
	const bullet = `- ${prose(MAX_TRAP_WORDS)} More.`;
	const r = budget('features/x.mdx', ['<Callout type="warn" title="Traps">', '', bullet, '', '</Callout>', '', bullet].join('\n'));
	expect(r.long).toEqual({ paragraphs: 0, sentences: 0, traps: 1 });
	expect(r.problems[0]).toContain('Traps bullet of 41 words');
});

test('a link counts by its text, not its target', () => {
	expect(blocksOf(`See [the ${w(3)}](/features/${w(1)}#a-very-long-anchor) now.`)[0].words).toBe(6);
});

test('a run of words shared by two pages is a copy, whatever the markup', () => {
	const run = distinct(COPIED_RUN, 'shared');
	const pages = new Map([
		['features/a.mdx', blocksOf(`Before it. **${run}** and after.`)],
		['features/b.mdx', blocksOf(`| cell | \`${run.toUpperCase()}\` |\n\n${distinct(30, 'own')}`)]
	]);
	const found = copies(pages);
	expect(found).toHaveLength(1);
	expect(found[0].pages).toEqual(['features/a.mdx', 'features/b.mdx']);
	expect(found[0].message).toContain(`share ${COPIED_RUN} words in a row`);
});

test('one word fewer is not a copy, and a link is one token however it is titled', () => {
	const run = distinct(COPIED_RUN - 1, 'shared');
	expect(copies(new Map([['a.mdx', blocksOf(`${run} one`)], ['b.mdx', blocksOf(`${run} other`)]]))).toEqual([]);
	const linked = distinct(COPIED_RUN - 1, 'shared');
	expect(copies(new Map([['a.mdx', blocksOf(`${linked} [Recipes and search](/features/recipes)`)], ['b.mdx', blocksOf(`${linked} [Recipes](/features/recipes#slugs)`)]]))).toHaveLength(1);
});

test('a Traps bullet may repeat its own page, not another page and not another paragraph twice', () => {
	const run = distinct(COPIED_RUN + 3, 'shared');
	const page = ['<Callout type="warn" title="Traps">', `- ${run}`, '</Callout>', '', `${run} with the detail.`].join('\n');
	expect(copies(new Map([['features/a.mdx', blocksOf(page)]]))).toEqual([]);
	expect(copies(new Map([['features/a.mdx', blocksOf(page)], ['features/b.mdx', blocksOf(`Elsewhere ${run}.`)]]))).toHaveLength(2);
	expect(copies(new Map([['features/a.mdx', blocksOf(`${run} once.\n\n${run} twice.`)]]))).toHaveLength(1);
});
