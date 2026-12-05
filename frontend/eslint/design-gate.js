// Local ESLint rules that hold the mechanical part of the design language.
// They read literal `class` attributes and component props only; a class
// string built in <script> escapes them. See docs/memory conventions/testing.mdx.
const attrs = (node) => node.startTag?.attributes ?? [];
const attr = (node, name) =>
	attrs(node).find((a) => a.type === 'SvelteAttribute' && a.key.name === name);
const tag = (node) => node.name?.name ?? '';
const classText = (node, sc) => {
	const a = attr(node, 'class');
	return a ? sc.getText(a) : '';
};
// A class token, not a substring of a longer one: `inset-shadow-x` is no `shadow-x`.
const tok = (re) => new RegExp(`(?<![\\w-])${re}(?![\\w-])`);

const BANNED = [
	[
		tok('(?:[a-z-]+:)*hover:brightness-[\\w.[\\]]+'),
		'hover:brightness-* (hover is a tint, not a filter)'
	],
	[tok('(?:[a-z-]+:)*shadow-inner'), 'shadow-inner'],
	[
		tok('(?:[a-z-]+:)*shadow-(?:2xs|xs|sm|md|lg|xl|2xl)'),
		"Tailwind's default shadows (use a shadow-* token)"
	],
	[
		/(?<![\w-])(?:[a-z-]+:)*(?:bg|text|border|ring|fill|stroke|outline|from|via|to)-\[(?:#|(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\()/,
		'an arbitrary color'
	]
];
const rule = (fn) => ({
	meta: { type: 'problem', schema: [], messages: { m: '{{ msg }}' } },
	create(context) {
		const sc = context.sourceCode;
		const report = (node, msg) => context.report({ node, messageId: 'm', data: { msg } });
		return fn({ sc, report, context });
	}
});

export default {
	rules: {
		'banned-utilities': rule(({ sc, report, context }) => ({
			SvelteAttribute(node) {
				if (node.key.name !== 'class') return;
				const text = sc.getText(node);
				for (const [re, what] of BANNED)
					if (re.test(text)) report(node, `Banned in a class: ${what}.`);
			},
			'Program:exit'() {
				const text = sc.text;
				// A hex literal is no `&#128512;` entity; #abc through #aabbccdd.
				const re =
					/(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/g;
				for (let m; (m = re.exec(text));)
					context.report({
						loc: {
							start: sc.getLocFromIndex(m.index),
							end: sc.getLocFromIndex(m.index + m[0].length)
						},
						messageId: 'm',
						data: { msg: `Raw color ${m[0]}: use a token from app.css.` }
					});
			}
		})),
		'button-geometry': rule(({ sc, report }) => ({
			SvelteElement(node) {
				if (tag(node) !== 'Button' && tag(node) !== 'SaveButton') return;
				// The text variant carries no size of its own, so its caller sizes it.
				const variant = attr(node, 'variant')?.value;
				if (variant?.length === 1 && variant[0].value === 'text') return;
				const c = classText(node, sc);
				if (
					/(?<![\w:-])(?:max-md:h|h|px)-[^\s"'`!{}]+(?=[\s"'`}]|$)/.test(c.replace(/^class=/, ''))
				)
					report(
						node,
						`<${tag(node)}> takes its geometry from variant and size: an unprefixed h-* or px-* (or max-md:h-*) in class loses to it; use size, or an important h-12!.`
					);
			}
		})),
		'dialog-root': rule(({ sc, report }) => ({
			SvelteElement(node) {
				const n = sc.getText(node.name);
				if (n === 'Dialog.Root' || n === 'AlertDialog.Root')
					report(
						node,
						`${n} outside ui/ skips closeOnBack, the open count and preventScroll; use BaseDialog, ResponsiveDialog or ConfirmDialog.`
					);
			}
		})),
		'outline-trap': rule(({ report }) => ({
			SvelteAttribute(node) {
				if (node.key.name !== 'class') return;
				const t = node.value.map((v) => (v.type === 'SvelteLiteral' ? v.value : '')).join(' ');
				if (
					/(?<![\w-])outline-(?:none|hidden)/.test(t) &&
					/focus-visible:outline-(?!none|hidden|solid|offset|dashed|dotted|double)/.test(t) &&
					!/focus-visible:outline-solid/.test(t)
				)
					report(
						node,
						'outline-none or outline-hidden removes the focus-visible outline too; add focus-visible:outline-solid.'
					);
			}
		})),
		'no-media-query': rule(({ report }) => ({
			'CallExpression[callee.name="matchMedia"], CallExpression[callee.property.name="matchMedia"], NewExpression[callee.name="MediaQuery"]'(
				node
			) {
				const a = node.arguments[0];
				if (a?.type === 'Literal' && String(a.value).includes('prefers-reduced-motion'))
					report(
						node,
						'Ask prefersReducedMotion.current from svelte/motion, never a MediaQuery or matchMedia of your own.'
					);
			}
		})),
		'native-field-limits': rule(({ report }) => ({
			SvelteElement(node) {
				if (tag(node) !== 'Input' && tag(node) !== 'Textarea') return;
				for (const a of attrs(node))
					if (
						(a.type === 'SvelteAttribute' && a.key.name === 'maxlength') ||
						(a.type === 'SvelteShorthandAttribute' && a.key.name === 'maxlength')
					)
						report(
							a,
							`Native maxlength on ${tag(node)} cuts pasted text silently: pass maxLength with a rules.* limit.`
						);
			}
		})),
		'raw-button-look': rule(({ sc, report }) => ({
			SvelteElement(node) {
				const t = tag(node);
				if (t !== 'button' && t !== 'a') return;
				const c = classText(node, sc);
				const fill =
					/(?<![\w-:])(?:[a-z-]+:)*bg-(?:primary|accent|surface|background|destructive|text\/|inverse)/.test(
						c
					);
				if (/rounded-pill/.test(c) && fill)
					report(
						node,
						`A hand-made pill <${t}>: use <Button> (or IconButton), or say why not with eslint-disable-next-line.`
					);
				else if (
					/(?<![\w:-])text-primary(?![\w-])/.test(c) &&
					/(?<![\w:-])font-semibold/.test(c) &&
					!/(?<![\w-])bg-/.test(c)
				)
					report(
						node,
						`A hand-made text action <${t}>: use <Button variant="text">, or say why not with eslint-disable-next-line.`
					);
			}
		}))
	}
};
