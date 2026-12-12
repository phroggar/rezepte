import { describe, expect, it } from 'vitest';
import { wordDiff, type DiffPart } from './word-diff';

const changed = (parts: DiffPart[]) => parts.filter((p) => p.changed).map((p) => p.text);
const text = (parts: DiffPart[]) => parts.map((p) => p.text).join(' ');

describe('wordDiff', () => {
	it('marks inserted words', () => {
		const d = wordDiff('Zwiebeln anbraten.', 'Zwiebeln in Butterschmalz anbraten.');
		expect(changed(d.after)).toEqual(['in Butterschmalz']);
		expect(changed(d.before)).toEqual([]);
	});

	it('umlauts are word characters', () => {
		const d = wordDiff('Möhren schälen', 'Möhren gründlich schälen');
		expect(changed(d.after)).toEqual(['gründlich']);
		expect(d.after.map((p) => p.text)).toEqual(['Möhren', 'gründlich', 'schälen']);
	});

	it('punctuation sticks to its word', () => {
		const d = wordDiff('salzen und pfeffern.', 'salzen, pfeffern, fest binden.');
		// Each side keeps its own spelling of a word both share.
		expect(text(d.before)).toBe('salzen und pfeffern.');
		expect(text(d.after)).toBe('salzen, pfeffern, fest binden.');
		expect(changed(d.before)).toEqual(['und']);
		expect(changed(d.after)).toEqual(['fest binden.']);
	});

	it('no edge whitespace', () => {
		const d = wordDiff(
			'  Rouladen flach auslegen,  mit Senf bestreichen. ',
			'Rouladen flach auslegen, dünn mit Senf bestreichen und aufrollen.'
		);
		for (const part of [...d.before, ...d.after]) expect(part.text).toBe(part.text.trim());
	});

	it('merges short change runs', () => {
		const d = wordDiff(
			'Rouladen flach auslegen, mit Senf bestreichen, mit Speck, Zwiebel- und Gurkenstreifen belegen, salzen und pfeffern.',
			'Rouladen flach auslegen, dünn mit Senf bestreichen, mit Speck, Zwiebel- und Gurkenstreifen belegen, salzen, pfeffern, fest aufrollen und mit Küchengarn binden.'
		);
		expect(changed(d.after)).toEqual(['dünn', 'fest aufrollen und mit Küchengarn binden.']);
		expect(changed(d.before)).toEqual(['und']);
		// One short unchanged word between two changes joins them.
		const m = wordDiff('rot und grün', 'blau und gelb');
		expect(m.after).toEqual([{ text: 'blau und gelb', changed: true }]);
	});

	it('punctuation standing alone matches itself', () => {
		const d = wordDiff(
			'Im Ofen 10 – 15 Minuten backen.',
			'Im Ofen 10 – 15 Minuten goldbraun backen.'
		);
		expect(changed(d.before)).toEqual([]);
		expect(changed(d.after)).toEqual(['goldbraun']);
		expect(d.before).toEqual([{ text: 'Im Ofen 10 – 15 Minuten backen.', changed: false }]);
	});

	it('a capital is a change', () => {
		const d = wordDiff('Die zwiebeln schälen.', 'Die Zwiebeln schälen.');
		expect(changed(d.before)).toEqual(['zwiebeln']);
		expect(changed(d.after)).toEqual(['Zwiebeln']);
	});

	it('identical texts have no changed part', () => {
		const d = wordDiff('a b c', 'a b c');
		expect(d.before).toEqual([{ text: 'a b c', changed: false }]);
		expect(d.after).toEqual([{ text: 'a b c', changed: false }]);
	});
});
