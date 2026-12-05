// Fails the build when the agent memory claims something the repository does
// not support or breaks the form its writing rules set. It checks the claims
// that rot silently - a task, a path, a link or an anchor that was renamed,
// deleted or never committed - the phrasings that must never be written, the
// navigation every page has to appear in, the word budgets that keep a page
// greppable, and a run of words copied from one paragraph into another.
//
// It cannot tell whether a sentence is true, only whether the things it names
// still exist and whether the page keeps its form. It finds a copied fact, not
// a retold one. Prose drift is the writing rules' job
// (content/howtos/update-the-memory.mdx), not this script's.
//
//   bun scripts/memory-audit.ts                    the whole audit (mise run //docs/memory:check)
//   bun scripts/memory-audit.ts --budgets [page…]  budgets and copies only, per page in detail
//   bun scripts/memory-audit.ts --hook             one page, named by a Claude Code PostToolUse
//                                                  hook's JSON on stdin, when one is installed
//
// Ports are deliberately NOT checked. Every port in the memory is either a
// default named beside its variable or a `mise run ports` pointer, and a check
// would need more exemptions than it has findings.
//
// Everything specific to this repository is in the config block below; another
// project that copies the memory's rules copies this file and rewrites only
// that block.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

// Resolved from this file rather than the working directory, so the script
// behaves the same however it is invoked. `next build` type-checks it with the
// site's tsconfig, which has no Bun globals - hence fileURLToPath, not
// import.meta.dir.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// ---- config: the only part another project rewrites --------------------------

/** The Fumadocs content folder of the memory, relative to the repository root. */
const CONTENT = 'docs/memory/content';
/** Files whose claims are checked: the memory plus the agents' entry file. */
const SOURCES = [CONTENT, 'AGENTS.md'];
/** The writing rules quote what they forbid, so the phrasing checks skip them. */
const RULES_PAGE = `${CONTENT}/howtos/update-the-memory.mdx`;
/** The how-to index: one <Card> per how-to, carrying the page's description. */
const HOWTO_INDEX = `${CONTENT}/howtos/index.mdx`;
/** Pages under this folder carry FEATURE_SECTIONS in order. */
const FEATURE_DIR = `${CONTENT}/features/`;
/** The sections every feature page carries, in the order they must appear. */
const FEATURE_SECTIONS = ['## How it works', '## Why it is this way', '## Rejected', '## Limits'];
/**
 * Backticked repository paths that are checked against git: the package
 * directories, `mise/`, `assets/` and `.github/`, plus root files named by name.
 * `scripts/` stays although no such directory exists: a page that still points
 * at one has to fail rather than read as true.
 */
const REPO_PATH = /`((?:service|frontend|docs|scripts|mise|assets|\.github)\/[A-Za-z0-9_./*{}-]+|mise\.toml|CLAUDE\.md|AGENTS\.md)`/g;
/**
 * Gitignored artifacts named on purpose (local agent scratch space, static
 * exports, build output, data dirs); they are absent from a clean checkout.
 */
const IGNORED_PATHS =
	/^(docs\/superpowers|docs\/design_handoff_rezepte|docs\/memory\/out|docs\/user\/out|frontend\/test-results|service\/bin|data)(\/|$)/;
/**
 * Words of prose a page may hold, by the folder it sits in: paragraphs, list
 * items and table cells count; code, headings and frontmatter do not. A page
 * past its budget splits by thing into sibling pages; there is no list of
 * exceptions to add a page to.
 */
const PAGE_BUDGETS: [folder: string, words: number, kind: string][] = [
	['features/', 1500, 'feature page'],
	['conventions/', 1500, 'conventions page'],
	['architecture/', 2000, 'architecture page'],
	['howtos/', 1000, 'how-to']
];
/** Every `index.mdx` and every page outside those folders. */
const INDEX_BUDGET = 800;
/** Past this a paragraph or list item holds more than one idea. */
export const MAX_PARAGRAPH_WORDS = 120;
/** A bullet in the `Traps` Callout is one sentence that links down. */
export const MAX_TRAP_WORDS = 40;
/** Past this a sentence is a chain of clauses a grepping reader misattaches. */
export const MAX_SENTENCE_WORDS = 40;
/**
 * From this share of its budget on, the audit says the page is full: the
 * budget is a ceiling, and a page parked just under it has no room for the
 * next fact.
 */
const NEARLY_FULL = 0.9;
/** This many consecutive words shared by two paragraphs are a copy, never a coincidence. */
export const COPIED_RUN = 12;
/**
 * TEMPORARY: the design system is rewritten to the same budgets on its own
 * branch. Delete this entry when that branch lands; nothing else belongs here.
 */
const BUDGET_EXEMPT = new Set(['architecture/design-system.mdx']);
/**
 * While false the budgets and the copy check are reported, not failed: the
 * pages that predate them are being rewritten. The commit that brings the last
 * page within budget sets this to true and deletes the switch.
 */
const BUDGETS_ENFORCED = false;

// ---- end of config -------------------------------------------------------------

/** Phrasings that tie the memory to one person's machine rather than to the repository. */
const MACHINE_INTERNALS = [
	/\bdevelopment (machine|Mac|laptop)\b/i,
	/\bon (this|my) (machine|Mac|laptop)\b/i,
	/\/Users\/[a-z]/i,
	/\bDocker Desktop\b/,
	/\bscreen is locked\b|\blocked screen\b/i
];

/**
 * Phrasings that describe an event rather than a constraint. A sentence that
 * only makes sense to a reader who knows what the repository looked like
 * before has a shelf life, and git already records the change.
 *
 * "no longer" is deliberately absent - it reads as plain negation far more
 * often than as history ("a trimmed fraction no longer sorts the same"), and a
 * rule with more false positives than findings gets ignored.
 */
const EVENT_FRAMING = [
	/\boriginally\b/i,
	/\bused to\b/i,
	/\bat the time\b/i,
	/\buntil then\b/i,
	/\bfor now\b/i,
	/\bwas tried\b/i,
	/\bgrew up\b/i,
	/\bphase [0-9]/i,
	/\b20[0-9]{2}-[01][0-9]-[0-9]{2}\b/,
	/\b(since|until|as of) (early |mid-|late )?20[0-9]{2}\b/i,
	/\bnot (built|implemented|wired) yet\b/i
];

/** Paths that are not expected to resolve, and why. */
function pathIsExempt(p: string): boolean {
	if (p.includes('*')) return true; // a glob, not a file
	if (p.includes('NNNN')) return true; // a naming template
	if (/\/[a-z]+\.[A-Z]/.test(p)) return true; // a Go symbol such as demo.Seed
	return IGNORED_PATHS.test(p);
}

/** A placeholder standing in for a real name, not a claim that one exists. */
function isPlaceholder(s: string): boolean {
	return /[…<>]/.test(s) || s.includes('NNNN');
}

function walk(dir: string): string[] {
	return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.mdx')).map((f) => path.join(dir, f));
}

/** The anchor Fumadocs gives a heading: github-slugger's rules. */
function slug(heading: string): string {
	return heading
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.trim()
		.replace(/\s/g, '-');
}

/** Lines outside fenced code blocks and frontmatter, with their 0-based index. */
function proseLines(body: string): [string, number][] {
	const out: [string, number][] = [];
	let fenced = false;
	let front = body.startsWith('---\n');
	body.split('\n').forEach((line, i) => {
		if (front) {
			if (i > 0 && line === '---') front = false;
			return;
		}
		if (/^\s*```/.test(line)) {
			fenced = !fenced;
			return;
		}
		if (!fenced) out.push([line, i]);
	});
	return out;
}

/**
 * Every page in the memory, addressed the way a link addresses it
 * (content/features/recipes.mdx -> /features/recipes, content/index.mdx -> /,
 * content/howtos/index.mdx -> /howtos), with the anchors its headings get. A
 * link or anchor that resolves to nothing is a dead end for the agent that
 * follows it, and renaming a page or a heading is exactly when one appears.
 */
function memoryRoutes(): Map<string, Set<string>> {
	const base = path.join(ROOT, CONTENT);
	const routes = new Map<string, Set<string>>();
	for (const file of walk(base)) {
		const rel = path.relative(base, file).replace(/\.mdx$/, '');
		const route = rel === 'index' ? '/' : '/' + rel.replace(/\/index$/, '');
		const anchors = new Set<string>();
		const seen = new Map<string, number>();
		for (const [line] of proseLines(readFileSync(file, 'utf8'))) {
			const h = line.match(/^\s*#{1,6}\s+(.*?)\s*$/);
			if (!h) continue;
			const base = slug(h[1]);
			const n = seen.get(base) ?? 0;
			seen.set(base, n + 1);
			anchors.add(n === 0 ? base : `${base}-${n}`);
		}
		routes.set(route, anchors);
	}
	return routes;
}

/** The `description` in a page's frontmatter. */
function description(body: string): string | undefined {
	return body.match(/^---\n[\s\S]*?^description:\s*(.*?)\s*$/m)?.[1].replace(/^(["'])(.*)\1$/, '$2');
}

// ---- budgets and copies -------------------------------------------------------

/** One paragraph, list item or table row of a page. */
export type Block = { line: number; text: string; words: number; row: boolean; trap: boolean };
type PageReport = { words: number; max: number; long: { paragraphs: number; sentences: number; traps: number }; problems: string[] };
type Copy = { pages: [string, string]; message: string };

const fmt = (n: number) => n.toLocaleString('en-US');
const count = (s: string) => s.split(/\s+/).filter(Boolean).length;
/** Link targets and inline markup are not words a reader reads. */
const plain = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' ');

/**
 * The prose of a page as blocks: paragraphs, list items (text inside
 * `<Callout>` and `<Step>` included) and table rows. Code blocks, headings,
 * frontmatter and lines of tags only are not prose. The same reading as the
 * user docs' prose audit, kept as a copy so this script stays one file.
 */
export function blocksOf(src: string): Block[] {
	const out: Block[] = [];
	const lines = src.split('\n');
	let i = lines[0] === '---' ? lines.indexOf('---', 1) + 1 : 0;
	let fence = false;
	let trap = false;
	let block: { line: number; text: string } | undefined;
	const end = () => {
		if (block) out.push({ line: block.line, text: block.text.trim(), words: count(plain(block.text)), row: false, trap });
		block = undefined;
	};
	for (; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t.startsWith('```')) {
			end();
			fence = !fence;
			continue;
		}
		if (fence) continue;
		if (/^<Callout[^>]*title="Traps"/.test(t)) {
			end();
			trap = true;
		}
		if (t.startsWith('</Callout>')) {
			end();
			trap = false;
		}
		// A tag opened without any `>` on its line carries props, not prose,
		// until the line that closes it.
		if (/^<[A-Za-z]/.test(t) && !t.includes('>')) {
			end();
			while (i < lines.length && !/>$/.test(lines[i].trim())) i++;
			continue;
		}
		if (t.startsWith('|')) {
			end();
			const cells = t.replace(/\|/g, ' ');
			if (!/^[\s:-]*$/.test(cells)) out.push({ line: i + 1, text: cells.trim(), words: count(plain(cells)), row: true, trap });
			continue;
		}
		if (t === '' || /^(#|import\s|export\s)/.test(t)) {
			end();
			continue;
		}
		// A line of tags only ends a block; text beside its tags is prose.
		if (t.startsWith('<')) {
			end();
			if (plain(t).trim() === '') continue;
		}
		if (/^([-*]|\d+\.)\s/.test(t)) end();
		block ??= { line: i + 1, text: '' };
		block.text += ' ' + t.replace(/^([-*]|\d+\.)\s/, '');
	}
	end();
	return out;
}

/** The budget of a page named relative to the content folder. */
export function budgetOf(page: string): { max: number; kind: string } {
	if (!/(^|\/)index\.mdx$/.test(page)) {
		for (const [folder, max, kind] of PAGE_BUDGETS) if (page.startsWith(folder)) return { max, kind };
	}
	return { max: INDEX_BUDGET, kind: 'index page' };
}

/**
 * A page against its budgets. Every message says what to do, because the
 * reader is an agent that has just written the paragraph.
 */
export function budget(page: string, src: string): PageReport {
	const at = `${CONTENT}/${page}`;
	const { max, kind } = budgetOf(page);
	const report: PageReport = { words: 0, max, long: { paragraphs: 0, sentences: 0, traps: 0 }, problems: [] };
	for (const b of blocksOf(src)) {
		report.words += b.words;
		if (b.row) continue;
		if (b.trap && b.words > MAX_TRAP_WORDS) {
			report.long.traps++;
			report.problems.push(`${at}:${b.line}: Traps bullet of ${b.words} words (max ${MAX_TRAP_WORDS}) - make it one sentence that names the trap and links down to the paragraph that explains it`);
		} else if (b.words > MAX_PARAGRAPH_WORDS) {
			report.long.paragraphs++;
			report.problems.push(`${at}:${b.line}: paragraph of ${b.words} words (max ${MAX_PARAGRAPH_WORDS}) - keep the rule, its reason and the name an agent greps for; cut what the code shows and the story of how it was found`);
		}
		// Closing markup after the full stop (`rule.** Next`) still ends the sentence.
		for (const s of plain(b.text).split(/(?<=[.!?:][*_"”)]*)\s+(?=[A-Z"“(*`])/)) {
			if (count(s) <= MAX_SENTENCE_WORDS) continue;
			report.long.sentences++;
			report.problems.push(`${at}:${b.line}: sentence of ${count(s)} words (max ${MAX_SENTENCE_WORDS}): "${s.trim().slice(0, 60)}…" - split it where a semicolon or a parenthesis starts the next claim`);
		}
	}
	if (report.words > max) {
		report.problems.push(`${at}: ${fmt(report.words)} words (max ${fmt(max)} for a ${kind}) - cut what the code shows, then history, then what another page owns; if it still does not fit, move a part with its own name and contract to a sibling page`);
	}
	return report;
}

/** Words as the copy check compares them: lowercase, no markup, a link as one token. */
const normalized = (text: string) =>
	text
		.replace(/\[[^\]]*\]\([^)]*\)/g, ' lnk ')
		.replace(/<[^>]+>/g, ' ')
		.toLowerCase()
		.replace(/[`*_"“”'’()[\]{}]/g, '')
		.split(/[^\p{L}\p{N}/.:#-]+/u)
		.map((w) => w.replace(/^[.:,-]+|[.:,-]+$/g, ''))
		.filter(Boolean);

/**
 * Pairs of blocks that share COPIED_RUN consecutive words, on one page or two.
 * A `Traps` bullet and a paragraph of its own page are not a pair: the page
 * shape asks the bullet to name what the paragraph explains.
 */
export function copies(pages: Map<string, Block[]>): Copy[] {
	const all = [...pages].flatMap(([page, blocks]) => blocks.map((b) => ({ page, b, grams: [] as string[] })));
	const index = new Map<string, number[]>();
	all.forEach((e, id) => {
		const w = normalized(e.b.text);
		for (let i = 0; i + COPIED_RUN <= w.length; i++) e.grams.push(w.slice(i, i + COPIED_RUN).join(' '));
		for (const g of new Set(e.grams)) index.set(g, [...(index.get(g) ?? []), id]);
	});
	const pairs = new Set<string>();
	for (const ids of index.values()) for (const a of ids) for (const b of ids) if (a < b) pairs.add(`${a}:${b}`);
	const out: Copy[] = [];
	for (const pair of pairs) {
		const [x, y] = pair.split(':').map((n) => all[Number(n)]);
		if (x.page === y.page && x.b.trap !== y.b.trap) continue;
		const theirs = new Set(y.grams);
		let run = 0;
		let best = 0;
		let sample = '';
		for (const g of x.grams) {
			run = theirs.has(g) ? run + 1 : 0;
			if (run > best) best = run;
			if (run === 1 && !sample) sample = g;
		}
		out.push({
			pages: [x.page, y.page],
			message: `${CONTENT}/${x.page}:${x.b.line} and ${CONTENT}/${y.page}:${y.b.line} share ${best + COPIED_RUN - 1} words in a row ("${sample.split(' ').slice(0, 6).join(' ')} …") - keep the fact on the page that owns it; the other gets one sentence in its own words and a link`
		});
	}
	return out;
}

/** Budgets and copies of every page under a checkout's content folder. */
function report(root: string): { pages: Map<string, PageReport>; copies: Copy[]; total: number } {
	const base = path.join(root, CONTENT);
	const pages = new Map<string, PageReport>();
	const blocks = new Map<string, Block[]>();
	let total = 0;
	for (const file of walk(base)) {
		const page = path.relative(base, file);
		const src = readFileSync(file, 'utf8');
		const r = budget(page, src);
		total += r.words;
		if (BUDGET_EXEMPT.has(page)) continue;
		pages.set(page, r);
		blocks.set(page, blocksOf(src));
	}
	return { pages, copies: copies(blocks), total };
}

/** One line a writer can act on: where the page stands against each budget. */
function gauge(page: string, r: PageReport, copied: number): string {
	const parts = [`${fmt(r.words)}/${fmt(r.max)} words`];
	if (r.long.paragraphs) parts.push(`${r.long.paragraphs} paragraph(s) over ${MAX_PARAGRAPH_WORDS}`);
	if (r.long.sentences) parts.push(`${r.long.sentences} sentence(s) over ${MAX_SENTENCE_WORDS}`);
	if (r.long.traps) parts.push(`${r.long.traps} Traps bullet(s) over ${MAX_TRAP_WORDS}`);
	if (copied) parts.push(`${copied} copied run(s)`);
	return `${page}: ${parts.join(', ')}`;
}

/** What to do with a page that passes but has no room left. */
function ceiling(r: PageReport): string {
	if (r.words > r.max || r.words < r.max * NEARLY_FULL) return '';
	return ` - at ${Math.round((100 * r.words) / r.max)}% of its budget, which is a ceiling, not a target: before adding a fact, move a part with its own name and contract to a sibling page; never squeeze facts out to fit`;
}

/** `--budgets`: every page that fails, or the named pages line by line. Exits 1 on a finding. */
function budgetsOnly(named: string[]) {
	const { pages, copies, total } = report(ROOT);
	const only = named.map((n) => n.replace(new RegExp(`^.*${CONTENT}/`), ''));
	let failed = 0;
	for (const [page, r] of [...pages].sort((a, b) => b[1].words - b[1].max - (a[1].words - a[1].max))) {
		const copied = copies.filter((c) => c.pages.includes(page));
		if (only.length ? !only.includes(page) : r.problems.length + copied.length === 0) continue;
		if (r.problems.length + copied.length > 0) failed++;
		console.log(gauge(page, r, copied.length) + ceiling(r));
		if (only.length) for (const p of [...r.problems, ...copied.map((c) => c.message)]) console.log(`  ${p}`);
	}
	console.log(`\nmemory budget: ${fmt(total)} words in all, ${failed} page(s) to fix${only.length ? '' : ' (name a page for its lines)'}. The rules: ${RULES_PAGE}#budgets`);
	process.exit(failed ? 1 : 0);
}

/**
 * `--hook`: the page a Claude Code PostToolUse hook names on stdin, answered
 * as context for the agent that just edited it. The checkout is read off the
 * edited path, not off this file, so a session started in one worktree gauges
 * a page edited in another. Silent for every file outside the memory.
 */
function hook() {
	let file = '';
	try {
		file = JSON.parse(readFileSync(0, 'utf8')).tool_input?.file_path ?? '';
	} catch {
		return;
	}
	const at = file.indexOf(`/${CONTENT}/`);
	if (at === -1 || !file.endsWith('.mdx') || !existsSync(file)) return;
	const page = file.slice(at + CONTENT.length + 2);
	const { pages, copies } = report(file.slice(0, at));
	const r = pages.get(page);
	if (!r) return;
	const copied = copies.filter((c) => c.pages.includes(page));
	const ok = r.problems.length + copied.length === 0;
	const lines = [
		`memory budget - ${gauge(page, r, copied.length)}${ok ? ` - within budget${ceiling(r)}` : ` - to fix: replace or cut, never append; a page past its words splits by thing. Lines: mise run //docs/memory:budget ${page}`}`,
		...copied.slice(0, 3).map((c) => c.message)
	];
	console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: lines.join('\n') } }));
}

/** The whole audit: claims, form, navigation, budgets. */
function main() {
	const files = SOURCES.flatMap((s) => {
		const abs = path.join(ROOT, s);
		if (!existsSync(abs)) throw new Error(`memory-audit: ${s} is missing`);
		return s.endsWith('.md') ? [abs] : walk(abs);
	});

	// `mise tasks --all` is the only authority on what a task name means; a list
	// repeated here would be the second literal this whole convention exists to
	// prevent.
	const tasks = new Set(
		execSync('mise tasks --all', { cwd: ROOT, encoding: 'utf8' })
			.split('\n')
			.map((l) => l.trim().split(/\s+/)[0])
			.filter(Boolean)
			.map((t) => t.replace(/^\/\/:/, ''))
	);

	const routes = memoryRoutes();

	// A path the memory names has to reach the next checkout, not only this one:
	// a file that exists here but is gitignored or local-only would pass an
	// existsSync and still be a dead end for everyone else. Untracked files count,
	// so a page and the file it names can be written before the first `git add`.
	const inGit = new Set<string>();
	for (const f of execSync('git ls-files --cached --others --exclude-standard', { cwd: ROOT, encoding: 'utf8' }).split('\n')) {
		const parts = f.split('/');
		for (let i = 1; i <= parts.length; i++) inGit.add(parts.slice(0, i).join('/'));
	}
	const isInGit = (p: string) => p.includes('*') || p.includes('{') ? existsSync(path.join(ROOT, p)) : inGit.has(p.replace(/\/$/, ''));

	const problems: string[] = [];

	for (const file of files) {
		const rel = path.relative(ROOT, file);
		const body = readFileSync(file, 'utf8');
		const self = rel.startsWith(CONTENT)
			? '/' + path.relative(path.join(ROOT, CONTENT), file).replace(/\.mdx$/, '').replace(/(^|\/)index$/, '')
			: '';
		body
			.split('\n')
			.forEach((line, i) => {
				const at = `${rel}:${i + 1}`;

				// The writing rules state what they forbid by quoting it.
				const statesTheRule = rel === RULES_PAGE;

				for (const rx of MACHINE_INTERNALS) {
					if (rx.test(line) && !statesTheRule) {
						problems.push(`${at}: names one machine's setup - ${rx}`);
					}
				}

				if (!statesTheRule) {
					for (const rx of EVENT_FRAMING) {
						if (rx.test(line)) {
							problems.push(`${at}: describes an event, not a constraint - ${rx}`);
						}
					}
				}

				for (const m of line.matchAll(/`mise run ([^`]+)`/g)) {
					// `//:name` is the explicit spelling of a root task, listed as plain `name`.
					const task = m[1].split(/\s/)[0].replace(/^\/\/:/, '');
					if (isPlaceholder(task)) continue;
					if (!tasks.has(task) && !tasks.has(`//${task}`)) {
						problems.push(`${at}: no such mise task: ${task}`);
					}
				}

				for (const m of line.matchAll(REPO_PATH			)) {
					const p = m[1];
					if (!pathIsExempt(p) && !isInGit(p)) {
						problems.push(`${at}: path is not in git: ${p}`);
					}
				}

				// The memory's how-to index addresses pages with JSX (`<Card
				// href="...">`) rather than markdown links, so both forms are checked
				// against the same route set. A bare `#anchor` points into the page
				// itself.
				for (const m of line.matchAll(/\]\(([/#][A-Za-z0-9/._#?-]*)\)|href="([/#][A-Za-z0-9/._#?-]*)"/g)) {
					const href = (m[1] ?? m[2]).replace(/\?.*$/, '');
					const [page, anchor] = href.split('#');
					const target = (page || self).replace(/\/$/, '') || '/';
					const anchors = routes.get(target);
					if (!anchors) problems.push(`${at}: link goes nowhere: ${target}`);
					else if (anchor && !anchors.has(anchor)) problems.push(`${at}: no heading for #${anchor} on ${target}`);
				}
			});

		if (rel.startsWith(FEATURE_DIR) && !rel.endsWith('/index.mdx')) {
			let cursor = 0;
			for (const section of FEATURE_SECTIONS) {
				const at = body.indexOf(`\n${section}\n`, cursor);
				if (at === -1) {
					problems.push(`${rel}: feature page is missing or misorders ${section}`);
					break;
				}
				cursor = at;
			}
		}
	}

	// Navigation is built from each folder's meta.json, at every depth: a page it
	// omits is unreachable from the sidebar, and a name it lists without a file is
	// a dead entry.
	const content = path.join(ROOT, CONTENT);
	for (const dir of [content, ...readdirSync(content, { recursive: true, encoding: 'utf8' }).map((d) => path.join(content, d)).filter((d) => statSync(d).isDirectory())]) {
		const metaFile = path.join(dir, 'meta.json');
		const rel = path.relative(ROOT, metaFile);
		if (!existsSync(metaFile)) {
			problems.push(`${rel}: missing`);
			continue;
		}
		const listed = new Set<string>((JSON.parse(readFileSync(metaFile, 'utf8')).pages ?? []).filter((p: string) => !p.startsWith('---')));
		const present = readdirSync(dir, { withFileTypes: true })
			.filter((e) => e.isDirectory() || e.name.endsWith('.mdx'))
			.map((e) => e.name.replace(/\.mdx$/, ''));
		for (const name of present) if (!listed.has(name)) problems.push(`${rel}: does not list ${name}`);
		for (const name of listed) if (!present.includes(name)) problems.push(`${rel}: lists ${name}, which has no file`);
	}

	// The how-to index is the only list of how-tos an agent reads; a page missing
	// from it is a page nobody finds, and a card whose text has drifted from the
	// page's description is one fact written twice.
	const howtoIndex = readFileSync(path.join(ROOT, HOWTO_INDEX), 'utf8');
	for (const route of routes.keys()) {
		if (!route.startsWith('/howtos/')) continue;
		const card = howtoIndex.match(new RegExp(`<Card href="${route}"[^>]*description="([^"]*)"`));
		if (!card) {
			problems.push(`${HOWTO_INDEX}: no <Card> for ${route}`);
			continue;
		}
		const want = description(readFileSync(path.join(ROOT, CONTENT, `${route}.mdx`), 'utf8'));
		if (card[1] !== want) problems.push(`${HOWTO_INDEX}: card for ${route} says "${card[1]}", the page says "${want}"`);
	}

	// Budgets and copies. Until BUDGETS_ENFORCED they are counted and named in one
	// line, so the gate stays green while the pages are rewritten.
	const budgets = report(ROOT);
	const budgetProblems = [...budgets.pages.values()].flatMap((p) => p.problems).concat(budgets.copies.map((c) => c.message));
	if (BUDGETS_ENFORCED) problems.push(...budgetProblems);

	if (problems.length > 0) {
		console.error(`memory-audit: ${problems.length} problem(s)\n`);
		for (const p of problems) console.error(`  ${p}`);
		console.error(`\nSee ${RULES_PAGE} for how the memory is written.`);
		process.exit(1);
	}

	console.log(`memory-audit: ${files.length} files, ${fmt(budgets.total)} words, no stale tasks, paths or links, every page in navigation and in form`);
	if (budgetProblems.length > 0) {
		const over = [...budgets.pages.values()].filter((p) => p.problems.length > 0).length;
		console.log(`memory-audit: NOT ENFORCED YET - ${budgetProblems.length} budget or copy problem(s) on ${over} page(s); mise run //docs/memory:budget lists them`);
	}
}

if (import.meta.main) {
	const [mode, ...rest] = process.argv.slice(2);
	if (mode === '--hook') hook();
	else if (mode === '--budgets') budgetsOnly(rest);
	else main();
}
