import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import type { Decoration } from '@tiptap/pm/view';
import { referenceExtension, stepExtensions, textToDoc } from '#lib/recipe/step-doc.js';
import { decorate, stepMarks, type Decorated } from './step-decorations';

const schema = getSchema(stepExtensions('', [referenceExtension(() => [])]));
const doc = (text: string) => schema.nodeFromJSON(textToDoc(text));

/** Each decoration as the text it covers and the attributes it draws. */
function drawn(text: string, input: Partial<Decorated>) {
	const node = doc(text);
	const set = decorate(node, { marks: [], photos: [], picking: null, active: null, ...input });
	return set.find().map((decoration: Decoration) => ({
		text: node.textBetween(decoration.from, decoration.to, '\n'),
		// Inline decorations keep their attributes on the type.
		attrs: (decoration as unknown as { type: { attrs: Record<string, string> } }).type.attrs
	}));
}

describe('stepMarks', () => {
	it('lets the first claim on a word win, links before proposals before times', () => {
		const flour = { word: 'Mehl', ingredientId: 'a', groupName: null, ingredientName: 'Mehl' };
		const gone = { word: 'Zucker', ingredientId: 'x', groupName: null, ingredientName: 'Zucker' };
		const entries = [{ ingredientId: 'a', group: null, name: 'Mehl', amount: '1' }];
		expect(
			stepMarks(
				[flour, gone],
				entries,
				['Mehl', 'Salz'],
				[{ phrase: '10 Minuten', seconds: 600 }],
				[{ phrase: 'Salz', seconds: 1 }]
			)
		).toEqual([
			{ word: 'Mehl', cls: 'ref-confirmed' },
			{ word: 'Zucker', cls: 'ref-broken' },
			{ word: 'Salz', cls: 'ref-suggestion' },
			{ word: '10 Minuten', cls: 'time-link' }
		]);
	});
});

describe('decorate', () => {
	it('marks the first occurrence and draws a link’s later ones faintly', () => {
		const marks = [
			{ word: 'Mehl', cls: 'ref-confirmed' },
			{ word: '5 Minuten', cls: 'time-link' }
		];
		expect(drawn('Mehl 5 Minuten, Mehl, 5 Minuten', { marks })).toEqual([
			{ text: 'Mehl', attrs: { class: 'ref-confirmed', 'data-ref-word': 'Mehl' } },
			{ text: '5 Minuten', attrs: { class: 'time-link', 'data-ref-word': '5 Minuten' } },
			{ text: 'Mehl', attrs: { class: 'ref-repeat', 'data-repeat-word': 'Mehl' } }
		]);
	});

	it('lights the occurrence a sheet is about, found by where it ends', () => {
		const marks = [{ word: 'Mehl', cls: 'ref-suggestion' }];
		// Position 1 opens the paragraph: "Mehl, Mehl" ends its second word at 11.
		expect(drawn('Mehl, Mehl', { marks, active: 11 }).map((d) => d.attrs.class)).toEqual([
			'ref-suggestion',
			'ref-repeat ref-active'
		]);
	});

	it('draws photo phrases and the phrase being picked for', () => {
		expect(drawn('Den Teig ausrollen.', { photos: ['Teig ausrollen'], picking: 'Den' })).toEqual([
			{ text: 'Den', attrs: { class: 'ref-active', 'data-photo-picking': '' } },
			{ text: 'Teig ausrollen', attrs: { class: 'photo-link' } }
		]);
	});

	it('marks the text past the step’s limit, across lines', () => {
		const first = 'a'.repeat(1990);
		const marked = drawn(`${first}\n${'b'.repeat(20)}`, {});
		// 2000 characters fit, the line break among them: the last eleven are over.
		expect(marked).toEqual([{ text: 'b'.repeat(11), attrs: { class: 'limit-excess' } }]);
	});
});
