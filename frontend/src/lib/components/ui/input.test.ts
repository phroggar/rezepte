import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Input from './Input.svelte';
import Textarea from './Textarea.svelte';

describe('Input', () => {
	it('merges a caller-supplied class with the built-in classes', () => {
		const { body } = render(Input, {
			props: { id: 'title', label: 'Titel', class: 'my-custom-class' }
		});
		expect(body).toContain('h-11');
		expect(body).toContain('my-custom-class');
	});
});

describe('Input marked required', () => {
	const nope = { kind: 'app', severity: 'error', why: 'Nope', how: '' } as const;
	const required = (props: { value?: string; problem?: typeof nope }) =>
		render(Input, { props: { id: 'title', label: 'Titel', required: true, ...props } }).body;

	it('tells assistive tech without the browser taking over validation', () => {
		const body = required({});
		expect(body).toContain('aria-required="true"');
		expect(body).not.toMatch(/<input[^>]*\srequired[\s>=]/);
	});

	it('hides the star from assistive tech, which already hears aria-required', () => {
		expect(required({})).toMatch(
			/<span[^>]*aria-hidden="true"[^>]*data-required-mark[^>]*>(<!--[^>]*-->)*<span[^>]*>\*<\/span>/
		);
	});

	it('marks an empty field as still to do, star and margin stroke', () => {
		const body = required({ value: '' });
		expect(body).toMatch(/data-required-mark[^>]*data-state="empty"/);
		expect(body).toMatch(/data-required-stroke[^>]*data-state="empty"/);
	});

	it('treats whitespace as empty', () => {
		expect(required({ value: '   ' })).toMatch(/data-required-mark[^>]*data-state="empty"/);
	});

	it('turns the star into a check and drops the stroke once the field has content', () => {
		const body = required({ value: 'Kürbissuppe' });
		expect(body).toMatch(/data-required-mark[^>]*data-state="filled"/);
		expect(body).toMatch(
			/data-required-mark[^>]*>(<!--[^>]*-->)*<span[^>]*>(<!--[^>]*-->)*<svg[\s\S]*<span class="invisible">\*<\/span>/
		);
		expect(body).toMatch(/data-required-stroke[^>]*data-state="filled"/);
	});

	it('lets the form decide when a typed value is enough', () => {
		const { body } = render(Input, {
			props: { id: 's', label: 'Portionen', required: true, value: '0', satisfied: false }
		});
		expect(body).toMatch(/data-required-mark[^>]*data-state="empty"/);
		expect(body).not.toContain('<svg');
	});

	it('lets the error win over the empty state', () => {
		const body = required({ value: '', problem: nope });
		expect(body).toMatch(/data-required-mark[^>]*data-state="error"/);
		expect(body).toMatch(/data-required-stroke[^>]*data-state="error"/);
	});

	it('draws neither star nor stroke on an optional field', () => {
		const { body } = render(Input, { props: { id: 'note', label: 'Notiz' } });
		expect(body).not.toContain('data-required-mark');
		expect(body).not.toContain('data-required-stroke');
		expect(body).not.toContain('aria-required');
	});
});

describe('Input with a prefix', () => {
	it('draws the prefix inside the field and describes the field with it', () => {
		const { body } = render(Input, {
			props: { id: 'src', label: 'Source', prefix: 'Adapted from' }
		});
		expect(body).toMatch(/<span[^>]*id="src-prefix"[^>]*>Adapted from<\/span>/);
		expect(body).toMatch(/aria-describedby="[^"]*src-prefix/);
	});

	it('draws no prefix when none is given', () => {
		const { body } = render(Input, { props: { id: 'src', label: 'Source' } });
		expect(body).not.toContain('src-prefix');
	});
});

describe('Input with a rule', () => {
	const limited = (value: string, hint?: string) =>
		render(Input, { props: { id: 'n', label: 'Name', rule: { maxLength: 10 }, value, hint } }).body;

	it('draws the line and the count on the field, and no native maxlength', () => {
		const body = limited('abc');
		expect(body).toContain('data-limit-line');
		expect(body).toMatch(/data-limit-pill[^>]*data-state="idle"/);
		expect(body).not.toContain('maxlength');
	});

	// The count grows out of the line at two thirds and turns primary at 90%.
	it.each([
		[19, 'idle', '11'],
		[20, 'neutral', '10'],
		[26, 'neutral', '4'],
		[27, 'warn', '3'],
		[30, 'warn', '0']
	])('at %i of 30 the count is %s and reads %s', (n, state, left) => {
		const { body } = render(Input, {
			props: { id: 'n', label: 'Name', rule: { maxLength: 30 }, value: 'a'.repeat(n) }
		});
		expect(body).toMatch(
			new RegExp(`data-limit-pill[^>]*data-state="${state}"[^>]*>\\s*${left}\\s*<`)
		);
	});

	it('shows the bubble as soon as the value is over the limit', () => {
		const body = limited('a😀'.repeat(6), 'Hint');
		expect(body).toMatch(/data-limit-pill[^>]*data-state="over"/);
		expect(body).toContain('id="n-error"');
		expect(body).toContain('2\u00a0characters too long');
		expect(body).toMatch(/aria-describedby="n-error"/);
		expect(body).not.toContain('n-hint');
	});

	// The room comes from app.css, for every box holding a count, from the
	// first character on: the box draws its count even while it is idle.
	it('keeps the room its count hangs into, with or without a hint', () => {
		expect(limited('')).toMatch(/data-limit-pill[^>]*data-state="idle"/);
		expect(limited('abc', 'Hint')).toContain('data-limit-pill');
		const plain = render(Input, { props: { id: 'p', label: 'P' } }).body;
		expect(plain).not.toContain('data-limit-pill');
	});

	it('forwards the arrow, or leaves the bubble to the row', () => {
		const over = { id: 'n', label: 'Name', rule: { maxLength: 1 }, value: 'ab' };
		expect(render(Input, { props: { ...over, arrow: '120px' } }).body).toContain('--arrow: 120px');
		const row = render(Input, { props: { ...over, bubble: false } }).body;
		expect(row).not.toContain('data-field-bubble');
		expect(row).toMatch(/aria-describedby="n-error"/);
	});
});

describe('Input with a problem', () => {
	const nope = { kind: 'app', severity: 'error', why: 'Nope', how: '' } as const;

	it('stays red while focused', () => {
		const { body } = render(Input, { props: { id: 't', label: 'T', problem: nope } });
		expect(body).toContain('focus:border-destructive');
		expect(body).toContain('focus-visible:outline-destructive');
		expect(body).not.toContain('focus:border-primary');
	});

	it('shows a message without a how as the bubble’s first line alone', () => {
		const { body } = render(Input, { props: { id: 't', label: 'T', problem: nope } });
		expect(body).toMatch(/id="t-error"[^>]*data-field-bubble/);
		expect(body).toContain('Nope');
		expect(body).not.toContain('Check what you entered');
	});
});

describe('Textarea', () => {
	it('merges a caller-supplied class with the built-in classes', () => {
		const { body } = render(Textarea, {
			props: { id: 'description', label: 'Beschreibung', class: 'my-custom-class' }
		});
		expect(body).toContain('min-h-11');
		expect(body).toContain('my-custom-class');
	});
});

describe('Textarea with a rule', () => {
	const over = { id: 'd', label: 'Description', rule: { maxLength: 3 }, value: 'abcde' };

	it('keeps the room its count hangs into', () => {
		expect(render(Textarea, { props: { ...over, value: '' } }).body).toMatch(
			/data-limit-pill[^>]*data-state="idle"/
		);
		const plain = render(Textarea, { props: { id: 'p', label: 'P' } }).body;
		expect(plain).not.toContain('data-limit-pill');
	});

	it('marks the excess and says to shorten the marked part', () => {
		const body = render(Textarea, { props: over }).body;
		expect(body).toContain('<mark class="limit-excess">de</mark>');
		expect(body).toContain('Shorten the marked part.');
	});

	it('leaves the bubble to the caller when told to', () => {
		const body = render(Textarea, { props: { ...over, bubble: false } }).body;
		expect(body).not.toContain('data-field-bubble');
		expect(body).toMatch(/aria-describedby="d-error"/);
	});
});
