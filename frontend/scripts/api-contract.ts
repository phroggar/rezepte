/**
 * Holds the hand-written API types in src/lib/api to docs/user/public/openapi.json.
 * Every `api(path, init)`, `send(path, method, body)`, `postForFile(path, body)`
 * and `uploadWithProgress<T>(path, body)` call is resolved with the TypeScript
 * checker: its path and method name an operation, and its response type and
 * JSON request body are compared with that operation's schemas field by field
 * (presence, optionality, nullability, type, enum). The query names it builds
 * must be the operation's query parameters, and the FormData fields it sends
 * the properties of its multipart body; where the document lists a path,
 * query or form value's enum, the type sent must be among it. PINNED holds the types read without
 * these helpers to their schemas the same way. Fails on every difference
 * ALLOWED does not name, and on an ALLOWED or PINNED entry that no longer
 * matches anything.
 */
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- an OpenAPI document, walked loosely
type Schema = any;

/**
 * Deliberate differences, matched against `<operationId or file> <where> <what>`.
 * Each says why it may differ; delete an entry when its reason is gone.
 */
const ALLOWED: { match: RegExp; why: string }[] = [
	{
		match: /\.items\[\]\.lingering\tEXTRA in ts/,
		why: 'client-only: the list page marks an item it keeps on screen a moment after it is ticked'
	},
	{
		match:
			/^(list-recipe-scans\tres\[\]|ScanState\ttype\.jobs\[\]|(get|update)-ai-settings\tres\.(text|image)\.lastFailure)\.reason\tENUM ts-only \{unknown,no-ai,bad-input,too-large,busy,connection-lost,gone\}/,
		why: "a job and a model's last failure carry only the server reasons; ScanFailure also names the ones the client reads into a job (watchScan, startFailure)"
	},
	{
		match: /\.steps\[\]\.(references|times|photos)\tspec (optional|nullable)/,
		why: 'recipe.Step is one schema for request and response: a save may leave them out or null, an answer always sends arrays'
	},
	{
		match: /\.sourceName\tspec optional, ts required/,
		why: 'recipe.Input is one schema for request and response: a save may leave it out, an answer always sends it (null when none)'
	},
	{
		match:
			/^list-people\tres\.items\[\]\.(recipeCount|listCount|planCount|latestRecipes)\tts optional/,
		why: "PersonEntry also stands for an admin's UserAccount row, which has no counts; the tile reads absent as none"
	},
	{
		match: /^src\/lib\/api\/spec\.ts\t-\tNO OPERATION for GET \/openapi\.json/,
		why: 'the document itself is served beside the operations, not as one'
	},
	{
		match: /^list-tags\tquery\.(ingredients|have|sort|page)\tNOT A QUERY PARAMETER/,
		why: 'listTags shares buildListQuery with the overview but passes no ingredients, the default sort and page 1, which it leaves out'
	},
	{
		match: /^ErrorDetail\ttype\.(message|value)\tmissing in ts/,
		why: 'the app picks its words by code: it never reads the server prose or echoes the refused value'
	},
	{
		match: /^ErrorDetail\ttype\.location\tspec optional, ts required/,
		why: 'ApiError reads an absent location as the empty string'
	},
	{
		match: /^ErrorDetail\ttype\.code\tspec enum \{/,
		why: 'a newer server may send a code this build does not know; hasCode and refusedWith take an ErrorCode'
	}
];

/**
 * Types the app reads without the helpers above (a raw `fetch`), each held to
 * the schema it stands for: an exported type of src/lib/api, and the
 * operation whose 2xx answer it is or the component schema it mirrors.
 */
const PINNED: { type: string; file: string; operation?: string; schema?: string }[] = [
	// getPublicRecipe fetches without api(): a stranger has no session to be redirected from.
	{ type: 'PublicRecipe', file: 'public.ts', operation: 'get-public-recipe' },
	// Every refusal the app reads, whichever operation answered with it.
	{ type: 'ErrorDetail', file: 'client.ts', schema: 'ErrorDetail' },
	// A refine's final event, read from the watch stream.
	{ type: 'RefineResult', file: 'refine.ts', schema: 'RefineResult' },
	{ type: 'RefinePreview', file: 'refine.ts', schema: 'RefinePreview' },
	// The member's room and jobs, read from the scans stream.
	{ type: 'ScanState', file: 'scan.ts', schema: 'ScanState' }
];

const root = join(import.meta.dirname, '..');
const doc: Schema = await Bun.file(join(root, '../docs/user/public/openapi.json')).json();
if (!existsSync(join(root, 'src/lib/paraglide/runtime.js'))) {
	console.error(
		'api-contract: src/lib/paraglide is missing; run vitest or vite once to generate it'
	);
	process.exit(1);
}

const cfg = ts.parseJsonConfigFileContent(
	ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile).config,
	ts.sys,
	root
);
const apiDir = join(root, 'src/lib/api');
const program = ts.createProgram(
	[...new Bun.Glob('*.ts').scanSync(apiDir)]
		.filter((f) => !f.includes('.test.') && !f.endsWith('.gen.ts'))
		.map((f) => join(apiDir, f)),
	{ ...cfg.options, noEmit: true }
);
const checker = program.getTypeChecker();
const F = ts.TypeFlags;

const found: { key: string; at: string }[] = [];

const deref = (s: Schema): Schema => {
	while (s?.$ref) s = doc.components.schemas[s.$ref.split('/').pop()];
	return s;
};

/** The schema without its null branch, and whether it had one. */
function unwrapNull(schema: Schema): { s: Schema; nullable: boolean } {
	const s = deref(schema);
	if (!s) return { s, nullable: false };
	for (const k of ['oneOf', 'anyOf']) {
		if (!s[k]) continue;
		const rest = s[k].filter((x: Schema) => deref(x).type !== 'null');
		if (rest.length === 1) {
			const r = unwrapNull(rest[0]);
			return { s: r.s, nullable: rest.length !== s[k].length || r.nullable };
		}
	}
	if (Array.isArray(s.type)) {
		const t = s.type.filter((x: string) => x !== 'null');
		return { s: { ...s, type: t.length === 1 ? t[0] : t }, nullable: t.length !== s.type.length };
	}
	return { s, nullable: false };
}

/** Compares type t with schema; `request` reads it as what the client sends. */
function compare(
	t: ts.Type,
	schema: Schema,
	where: string,
	say: (where: string, what: string) => void,
	request: boolean,
	depth = 0
): void {
	if (depth > 12) return;
	const { s, nullable } = unwrapNull(schema);
	if (!s) return say(where, 'no schema');
	let parts = t.isUnion() ? t.types : [t];
	const tsNull = parts.some((p) => p.flags & F.Null);
	parts = parts.filter((p) => !(p.flags & (F.Null | F.Undefined)));
	if (!nullable && tsNull)
		say(where, request ? 'ts may send null, spec refuses it' : 'ts allows null, spec non-null');
	if (!request && nullable && !tsNull) say(where, 'spec nullable, ts non-null');
	if (parts.length === 0) return;
	if (parts.some((p) => p.flags & (F.Any | F.Unknown))) return say(where, 'ts any/unknown');

	// A nullable enum lists null among its values; nullability is compared above.
	const specEnum: (string | number)[] | undefined = s.enum?.filter((v: unknown) => v !== null);
	const lits = parts
		.filter((p) => p.isStringLiteral() || p.isNumberLiteral())
		.map((p) => (p as ts.StringLiteralType | ts.NumberLiteralType).value);
	if (lits.length && lits.length === parts.length) {
		const kind = typeof lits[0] === 'string' ? 'string' : 'number';
		const specKind = s.type === 'integer' ? 'number' : s.type;
		if (specKind !== kind || lits.some((l) => typeof l !== kind))
			return say(where, `ts ${kind} literals, spec ${s.type}`);
		if (!specEnum) return say(where, `ts enum {${lits.join('|')}}, spec plain ${s.type}`);
		const tsOnly = lits.filter((l) => !specEnum.includes(l));
		const specOnly = specEnum.filter((l) => !lits.includes(l));
		// A request may send fewer values than the server accepts.
		if (tsOnly.length) say(where, `ENUM ts-only {${tsOnly}}`);
		if (!request && specOnly.length) say(where, `ENUM spec-only {${specOnly}}`);
		return;
	}
	if (parts.every((p) => p.flags & F.BooleanLike)) {
		if (s.type !== 'boolean') say(where, `ts boolean, spec ${s.type}`);
		return;
	}
	if (parts.length > 1) {
		for (const p of parts) compare(p, s, where, say, request, depth + 1);
		return;
	}
	const p = parts[0];
	if (p.flags & F.StringLike) {
		if (s.type !== 'string') say(where, `ts string, spec ${s.type}`);
		else if (specEnum && !request) say(where, `spec enum {${specEnum.join('|')}}, ts plain string`);
		return;
	}
	if (p.flags & F.NumberLike) {
		if (s.type !== 'integer' && s.type !== 'number') say(where, `ts number, spec ${s.type}`);
		else if (specEnum && !request) say(where, `spec enum {${specEnum.join('|')}}, ts plain number`);
		return;
	}
	if (checker.isArrayType(p) || checker.isTupleType(p)) {
		if (s.type !== 'array') return say(where, `ts array, spec ${s.type}`);
		const el = checker.getTypeArguments(p as ts.TypeReference)[0];
		if (el) compare(el, s.items, where + '[]', say, request, depth + 1);
		return;
	}
	if (!(p.flags & F.Object) && !p.isIntersection())
		return say(where, `unhandled ts type ${checker.typeToString(p)}`);
	if (s.type !== 'object') return say(where, `ts object, spec ${s.type}`);

	const specProps: Record<string, Schema> = s.properties ?? {};
	const required: string[] = s.required ?? [];
	const index = checker.getIndexInfosOfType(p)[0];
	if (index && typeof s.additionalProperties === 'object')
		compare(index.type, s.additionalProperties, where + '{}', say, request, depth + 1);
	const props = checker.getPropertiesOfType(p);
	const open =
		s.additionalProperties === true || (s.additionalProperties && !Object.keys(specProps).length);
	for (const prop of props) {
		const w = `${where}.${prop.name}`;
		const optional = !!(prop.flags & ts.SymbolFlags.Optional);
		if (!(prop.name in specProps)) {
			if (!open) say(w, `EXTRA in ts${optional ? ' (optional)' : ''}, not in spec`);
			continue;
		}
		const isRequired = required.includes(prop.name);
		if (request && isRequired && optional) say(w, 'ts may omit it, spec requires it');
		if (!request && isRequired && optional) say(w, 'ts optional, spec required');
		if (!request && !isRequired && !optional) say(w, 'spec optional, ts required');
		const decl = prop.valueDeclaration ?? prop.declarations?.[0];
		const pt = decl ? checker.getTypeOfSymbolAtLocation(prop, decl) : checker.getTypeOfSymbol(prop);
		compare(pt, specProps[prop.name], w, say, request, depth + 1);
	}
	const names = new Set(props.map((x) => x.name));
	for (const name of Object.keys(specProps)) {
		if (name === '$schema' || names.has(name)) continue;
		if (!request) say(`${where}.${name}`, 'missing in ts');
		else if (required.includes(name))
			say(`${where}.${name}`, 'spec requires it, ts never sends it');
	}
}

/**
 * The call's path as text: literal parts kept, an interpolated segment as P,
 * a conditional as «a¦b»; null when it cannot be read. Each P's expression
 * goes into `spans`, in order; a conditional's do not.
 */
function pathOf(e: ts.Expression, before: string, spans: ts.Expression[] = []): string | null {
	if (ts.isStringLiteralLike(e)) return e.text;
	if (ts.isParenthesizedExpression(e)) return pathOf(e.expression, before, spans);
	if (ts.isTemplateExpression(e)) {
		let acc = e.head.text;
		for (const span of e.templateSpans) {
			const v = pathOf(span.expression, before + acc, spans);
			const p = v === null && (before + acc).endsWith('/');
			if (p) spans.push(span.expression);
			acc += (v ?? (p ? 'P' : '')) + span.literal.text;
		}
		return acc;
	}
	if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		const l = pathOf(e.left, before, spans);
		return l === null ? null : l + (pathOf(e.right, before + l, spans) ?? '');
	}
	if (ts.isConditionalExpression(e)) {
		const a = pathOf(e.whenTrue, before);
		const b = pathOf(e.whenFalse, before);
		return a !== null && b !== null ? `«${a}¦${b}»` : null;
	}
	// A helper like `base(id)` that is an arrow function returning a template.
	if (ts.isCallExpression(e) && ts.isIdentifier(e.expression)) {
		const d = checker.getSymbolAtLocation(e.expression)?.valueDeclaration;
		if (
			d &&
			ts.isVariableDeclaration(d) &&
			d.initializer &&
			ts.isArrowFunction(d.initializer) &&
			!ts.isBlock(d.initializer.body)
		)
			return pathOf(d.initializer.body, before, spans);
	}
	return null;
}

const collectsOf = (t: ts.Type) => {
	const name = t.getSymbol()?.name;
	return name === 'URLSearchParams' ? 'query' : name === 'FormData' ? 'form' : null;
};

/** What x names, through an import and a shorthand `{ body }`. */
function symbolOf(x: ts.Node): ts.Symbol | undefined {
	const sym =
		ts.isShorthandPropertyAssignment(x.parent) && x.parent.name === x
			? checker.getShorthandAssignmentValueSymbol(x.parent)
			: checker.getSymbolAtLocation(x);
	return sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
}

/** Where x is declared, when that is in the app and not in a library. */
function ownDecl(x: ts.Node): ts.Declaration | undefined {
	const d = symbolOf(x)?.valueDeclaration;
	return d && !d.getSourceFile().isDeclarationFile ? d : undefined;
}

/** Query or form names, each with the types of the values sent under it. */
type Sent = { query: Map<string, ts.Type[]>; form: Map<string, ts.Type[]> };
const add = (m: Map<string, ts.Type[]>, name: string, value?: ts.Type) => {
	const vs = m.get(name) ?? [];
	if (value) vs.push(value);
	m.set(name, vs);
};

/**
 * The query names (a `?name=` in the text, the keys of a URLSearchParams)
 * and the FormData field names an expression sends, with the types of their
 * values where the call names them, followed through the variables and the
 * app's own helpers it is built from. A name set from a variable cannot be
 * read and is not collected; neither is the value of a `?name=` in the text.
 */
function namesOf(e: ts.Node, out: Sent, seen = new Set<ts.Node>()): void {
	if (seen.has(e)) return;
	seen.add(e);
	if (ts.isStringLiteralLike(e) || ts.isTemplateLiteralToken(e))
		for (const [, name] of e.text.matchAll(/[?&]([\w.-]+)=/g)) add(out.query, name);
	if (
		ts.isNewExpression(e) &&
		e.arguments?.[0] &&
		collectsOf(checker.getTypeAtLocation(e)) === 'query'
	) {
		const init = checker.getTypeAtLocation(e.arguments[0]);
		if (!(init.flags & F.StringLike))
			for (const p of checker.getPropertiesOfType(init))
				add(out.query, p.name, checker.getTypeOfSymbolAtLocation(p, e.arguments[0]));
	}
	if (ts.isIdentifier(e)) {
		const sym = symbolOf(e);
		const d = ownDecl(e);
		const kind = collectsOf(checker.getTypeAtLocation(e));
		if (sym && d && kind) {
			// Every `.set('name', …)` and `.append('name', …)` on this very variable.
			const find = (n: ts.Node): void => {
				if (
					ts.isCallExpression(n) &&
					ts.isPropertyAccessExpression(n.expression) &&
					['set', 'append'].includes(n.expression.name.text) &&
					symbolOf(n.expression.expression) === sym &&
					n.arguments[0] &&
					ts.isStringLiteralLike(n.arguments[0])
				)
					add(
						out[kind],
						n.arguments[0].text,
						n.arguments[1] && checker.getTypeAtLocation(n.arguments[1])
					);
				ts.forEachChild(n, find);
			};
			find(d.getSourceFile());
		}
		if (d && ts.isVariableDeclaration(d) && d.initializer) namesOf(d.initializer, out, seen);
	}
	// A helper of the app's own: what it builds is in its body.
	if (ts.isCallExpression(e)) {
		const d = ownDecl(e.expression);
		const fn = d && ts.isVariableDeclaration(d) ? d.initializer : d;
		if (fn && (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn)) && fn.body)
			namesOf(fn.body, out, seen);
	}
	ts.forEachChild(e, (c) => namesOf(c, out, seen));
}

/**
 * A value on the wire is a string, so only its enum can break: where the
 * schema lists values, the type sent must be literals among them. A repeated
 * name (an array) is compared with its items.
 */
function compareValue(
	t: ts.Type,
	schema: Schema,
	where: string,
	say: (where: string, what: string) => void
): void {
	let s = unwrapNull(schema).s;
	if (s?.type === 'array') s = unwrapNull(s.items).s;
	if (s?.enum) compare(t, s, where, say, true);
}

const operations = Object.entries<Schema>(doc.paths).map(([path, item]) => ({
	path: path.replace(/\{[^}]+\}/g, 'P'),
	params: [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]),
	item
}));
const methodsOf = (e: ts.Expression) =>
	(ts.isConditionalExpression(e) ? [e.whenTrue, e.whenFalse] : [e]).map((x) =>
		x.getText().replace(/['"]/g, '').toLowerCase()
	);
const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let calls = 0;
for (const sf of program.getSourceFiles()) {
	if (!sf.fileName.startsWith(apiDir + '/')) continue;
	const file = relative(root, sf.fileName);
	const visit = (n: ts.Node) => {
		ts.forEachChild(n, visit);
		if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return;
		const helper = n.expression.text;
		if (!['api', 'send', 'postForFile', 'uploadWithProgress'].includes(helper)) return;
		// The definitions of api and send pass their own `path` on.
		if (n.arguments[0]?.getText() === 'path') return;
		calls++;
		const at = `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
		const spans: ts.Expression[] = [];
		const raw = pathOf(n.arguments[0], '', spans);
		if (raw === null)
			return found.push({ key: `${file}\t-\tUNRESOLVED path ${n.arguments[0].getText()}`, at });
		let cut = raw.split('?')[0];
		// A conditional that opened the query string: keep what came before it.
		if ((cut.match(/«/g)?.length ?? 0) > (cut.match(/»/g)?.length ?? 0))
			cut = cut.slice(0, cut.lastIndexOf('«'));
		const pathRe = new RegExp(
			'^/api/v1' +
				cut
					.split(/([«¦»])/)
					.map((x) => ({ '«': '(', '¦': '|', '»': ')' })[x] ?? escape(x))
					.join('') +
				'$'
		);

		const names: Sent = { query: new Map(), form: new Map() };
		namesOf(n.arguments[0], names);
		let methods = ['get'];
		let body: ts.Expression | undefined;
		// postForFile answers with a file, which no type describes.
		let answer: ts.Type | null = checker.getAwaitedType(checker.getTypeAtLocation(n)) ?? null;
		const init = n.arguments[1];
		if (helper === 'send') {
			methods = methodsOf(init);
			body = n.arguments[2];
		} else if (helper === 'postForFile') {
			methods = ['post'];
			body = init;
			answer = null;
		} else if (helper === 'uploadWithProgress') {
			methods = ['post'];
			namesOf(init, names);
		} else if (init && ts.isObjectLiteralExpression(init)) {
			for (const pr of init.properties) {
				if (ts.isShorthandPropertyAssignment(pr) && pr.name.text === 'body')
					namesOf(pr.name, names);
				if (!ts.isPropertyAssignment(pr)) continue;
				if (pr.name.getText() === 'method') methods = methodsOf(pr.initializer);
				if (pr.name.getText() === 'body') {
					const b = pr.initializer;
					// A JSON body is compared by type, a FormData by its field names.
					if (ts.isCallExpression(b) && b.expression.getText() === 'JSON.stringify')
						body = b.arguments[0];
					else namesOf(b, names);
				}
			}
		} else if (init && !ts.isIdentifier(init)) {
			// An identifier is a caller's `init`, which only carries a signal.
			return found.push({
				key: `${file}\t-\tinit not readable: ${init.getText().slice(0, 40)}`,
				at
			});
		}

		for (const method of methods) {
			const candidates = operations.filter((o) => pathRe.test(o.path) && o.item[method]);
			// /things/P and /things/mine both match a literal `mine`: the literal wins.
			const hit = candidates.find((c) => !c.path.endsWith('P')) ?? candidates[0];
			if (!hit) {
				found.push({ key: `${file}\t-\tNO OPERATION for ${method.toUpperCase()} ${cut}`, at });
				continue;
			}
			const op = hit.item[method];
			const say = (where: string, what: string) =>
				found.push({ key: `${op.operationId}\t${where}\t${what}`, at });
			const ok = Object.entries<Schema>(op.responses).find(([code]) => code.startsWith('2'));
			const resSchema = ok?.[1]?.content?.['application/json']?.schema;
			// unknown: an untyped `await api(…)` that reads no answer.
			if (!answer || answer.flags & F.Unknown) {
				// nothing claimed
			} else if (answer.flags & (F.Void | F.Undefined)) {
				if (resSchema) say('res', 'ts void, spec returns a body');
			} else if (!resSchema) say('res', `ts expects a body, spec has none (${ok?.[0]})`);
			else compare(answer, resSchema, 'res', say, false);
			const reqSchema = op.requestBody?.content?.['application/json']?.schema;
			if (body) {
				if (!reqSchema) say('req', 'ts sends JSON, spec takes none');
				else compare(checker.getTypeAtLocation(body), reqSchema, 'req', say, true);
			} else if (reqSchema && op.requestBody.required)
				say('req', 'spec requires a body, ts sends none');
			// The client may leave a parameter or a field out; it may not invent one.
			const param = (where: string, name: string) =>
				op.parameters?.find((p: Schema) => p.in === where && p.name === name)?.schema;
			for (const [name, values] of names.query) {
				const schema = param('query', name);
				if (!schema) say(`query.${name}`, 'NOT A QUERY PARAMETER of the spec');
				else for (const v of values) compareValue(v, schema, `query.${name}`, say);
			}
			const form = deref(op.requestBody?.content?.['multipart/form-data']?.schema);
			for (const [name, values] of names.form) {
				const schema = form?.properties?.[name];
				if (!schema) say(`form.${name}`, 'NOT A FIELD of the multipart body');
				else for (const v of values) compareValue(v, schema, `form.${name}`, say);
			}
			if (spans.length !== hit.params.length)
				say('path', `${spans.length} values for ${hit.params.length} path parameters`);
			else
				hit.params.forEach((name, i) =>
					compareValue(
						checker.getTypeAtLocation(spans[i]),
						param('path', name),
						`path.${name}`,
						say
					)
				);
		}
	};
	visit(sf);
}

for (const pin of PINNED) {
	const at = `src/lib/api/${pin.file}`;
	const sf = program.getSourceFile(join(apiDir, pin.file));
	const mod = sf && checker.getSymbolAtLocation(sf);
	const sym = mod && checker.getExportsOfModule(mod).find((x) => x.name === pin.type);
	const op = Object.values<Schema>(doc.paths)
		.flatMap((item) => Object.values<Schema>(item))
		.find((o) => o?.operationId === pin.operation);
	const ok = op && Object.entries<Schema>(op.responses).find(([code]) => code.startsWith('2'));
	const schema = pin.operation
		? ok?.[1]?.content?.['application/json']?.schema
		: doc.components.schemas[pin.schema ?? ''] && { $ref: `#/components/schemas/${pin.schema}` };
	if (!sym || !schema) {
		found.push({ key: `PINNED ${pin.type}\t-\tresolves nothing`, at });
		continue;
	}
	compare(
		checker.getDeclaredTypeOfSymbol(sym),
		schema,
		'type',
		(where, what) => found.push({ key: `${pin.type}\t${where}\t${what}`, at }),
		false
	);
}

const unique = [...new Map(found.map((f) => [f.key + '\t' + f.at, f])).values()];
const failures = unique.filter((f) => !ALLOWED.some((a) => a.match.test(f.key)));
const stale = ALLOWED.filter((a) => !unique.some((f) => a.match.test(f.key)));
for (const f of failures.sort((a, b) => a.key.localeCompare(b.key)))
	console.error(`${f.at}\t${f.key}`);
for (const a of stale)
	console.error(`api-contract: ALLOWED entry matches nothing, remove it: ${a.match}`);
if (calls < 100) {
	console.error(`api-contract: only ${calls} calls found; the scan no longer sees src/lib/api`);
	process.exit(1);
}
if (failures.length || stale.length) {
	console.error(
		`api-contract: ${failures.length} difference(s) between src/lib/api and openapi.json`
	);
	process.exit(1);
}
console.log(`api-contract: ${calls} calls match openapi.json`);
