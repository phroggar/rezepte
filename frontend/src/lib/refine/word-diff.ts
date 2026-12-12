/**
 * The word diff of a step proposal: what "New" inserts and what "Before"
 * would lose, word by word. Each side keeps its own text; the parts are
 * joined with single spaces to show it.
 */

export type DiffPart = { text: string; changed: boolean };

type Op = { kind: 'same'; before: string; after: string } | { kind: 'del' | 'ins'; word: string };

const words = (text: string) => text.split(/\s+/).filter(Boolean);
/**
 * What a word is matched by: the word without the punctuation around it, so
 * "salzen," still matches "salzen", but with its case, since in German a
 * capital changes the meaning. Punctuation standing alone ("–" in "10 – 15")
 * is matched as itself.
 */
const core = (word: string) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || word;
/** An unchanged word this short between two changes reads as part of them. */
const SHORT = 3;

export function wordDiff(before: string, after: string): { before: DiffPart[]; after: DiffPart[] } {
	const a = words(before);
	const b = words(after);
	const ca = a.map(core);
	const cb = b.map(core);
	// LCS weighted by the matched words' length, so a long unchanged run wins
	// over a scatter of short ones.
	const w = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			w[i][j] =
				ca[i] && ca[i] === cb[j]
					? w[i + 1][j + 1] + ca[i].length + 1
					: Math.max(w[i + 1][j], w[i][j + 1]);
		}
	}
	const ops: Op[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (
			i < a.length &&
			j < b.length &&
			ca[i] &&
			ca[i] === cb[j] &&
			w[i][j] === w[i + 1][j + 1] + ca[i].length + 1
		) {
			ops.push({ kind: 'same', before: a[i++], after: b[j++] });
		} else if (i < a.length && (j >= b.length || w[i + 1][j] >= w[i][j + 1])) {
			ops.push({ kind: 'del', word: a[i++] });
		} else {
			ops.push({ kind: 'ins', word: b[j++] });
		}
	}
	// Semantic cleanup: a short unchanged word squeezed between changes joins them.
	for (let k = 1; k < ops.length - 1; k++) {
		const op = ops[k];
		if (op.kind !== 'same' || core(op.after).length > SHORT) continue;
		if (ops[k - 1].kind === 'same' || ops[k + 1].kind === 'same') continue;
		ops.splice(k, 1, { kind: 'del', word: op.before }, { kind: 'ins', word: op.after });
	}
	return {
		before: parts(ops.flatMap((op) => side(op, 'del', 'before'))),
		after: parts(ops.flatMap((op) => side(op, 'ins', 'after')))
	};
}

function side(op: Op, kind: 'del' | 'ins', key: 'before' | 'after'): DiffPart[] {
	if (op.kind === 'same') return [{ text: op[key], changed: false }];
	return op.kind === kind ? [{ text: op.word, changed: true }] : [];
}

/** Joins neighboring words of the same kind into one part. */
function parts(list: DiffPart[]): DiffPart[] {
	const out: DiffPart[] = [];
	for (const part of list) {
		const last = out.at(-1);
		if (last && last.changed === part.changed) last.text += ` ${part.text}`;
		else out.push({ ...part });
	}
	return out;
}
