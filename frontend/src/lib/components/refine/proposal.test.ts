import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { m } from '#lib/paraglide/messages.js';
import type { Proposal } from '#lib/refine/bulk.js';
import BulkRow from './BulkRow.svelte';
import IngredientLine from './IngredientLine.svelte';
import ProposalEdit, { differs, keyAction } from './ProposalEdit.svelte';
import ProposalPair, { tone } from './ProposalPair.svelte';
import ReviewFooter from './ReviewFooter.svelte';
import { noticeCard } from './RefineInput.svelte';

const noop = () => {};
const p = (id: string, kind: Proposal['kind'], pick: Proposal['pick']): Proposal => ({
	id,
	kind,
	pick,
	touched: false
});
const ingredient = { name: 'Mustard', quantity: '2', unit: 'tbsp', note: '' };

// Clicks and keys need a DOM, which the unit project lacks: the rules behind
// them are module functions, and the review's flows cover the clicks.
describe('ProposalPair', () => {
	const pair = {
		label: 'Change: Mustard',
		before: '4 tsp',
		after: '2 tbsp',
		kind: 'change' as const
	};

	it('pair preselect has no accent class, a click sets touched and the accent', () => {
		const pre = render(ProposalPair, { props: { ...pair, pick: 'old', touched: false } });
		expect(pre.body).not.toContain('bg-accent');
		expect(tone('old', 'old', false)).toBe('neutral');

		// The tile's change handler marks the pair touched; touched, the
		// chosen tile wears the accent.
		const hand = render(ProposalPair, { props: { ...pair, pick: 'old', touched: true } });
		expect(hand.body).toContain('bg-accent');
		expect(tone('old', 'old', true)).toBe('accent');
		expect(tone('new', 'new', false)).toBe('accent');
		expect(tone('remove', 'remove', true)).toBe('destructive');
		expect(tone('new', 'old', true)).toBe('off');
	});

	it('names a deletion\'s tiles "Keep" and "Remove", the name struck on "Remove"', () => {
		const { body } = render(ProposalPair, {
			props: { ...pair, kind: 'delete', pick: 'keep', after: 'Carrot' }
		});
		expect(body).toContain(m.refine_review_keep());
		expect(body).toContain(m.refine_review_remove());
		expect(body).toContain('<del>Carrot</del>');
	});

	it('offers a change with its third value as three tiles in one radiogroup: Before, New and Both', () => {
		const { body } = render(ProposalPair, {
			props: { ...pair, pick: 'both', both: 'Mehl + Weizenmehl' }
		});
		for (const caption of [
			m.refine_review_before(),
			m.refine_review_after(),
			m.refine_review_both()
		])
			expect(body).toContain(caption);
		expect(body.match(/type="radio"/g)).toHaveLength(3);
		expect(body).toContain('sm:grid-cols-3');
		expect(tone('both', 'both', false)).toBe('accent');
	});
});

describe('ProposalEdit', () => {
	const edit = {
		fields: 'ingredient' as const,
		nameLabel: 'Ingredient',
		ondone: noop,
		oncancel: noop
	};

	it('Escape restores the original and calls oncancel, Enter calls ondone', () => {
		const field = { tagName: 'INPUT' } as unknown as EventTarget;
		const button = { tagName: 'BUTTON' } as unknown as EventTarget;
		expect(keyAction({ key: 'Escape', target: field })).toBe('cancel');
		expect(keyAction({ key: 'Enter', target: field })).toBe('done');
		// Enter on "Cancel" is that button's own click; a key the unit list
		// took (its pick, its Escape) is not the row's.
		expect(keyAction({ key: 'Enter', target: button })).toBeNull();
		expect(keyAction({ key: 'Enter', target: field, defaultPrevented: true })).toBeNull();
		expect(keyAction({ key: 'Escape', defaultPrevented: true })).toBeNull();
		// The fields hold a draft of `value`, which only "Done" writes back, so
		// canceling leaves it as it was.
		const { body } = render(ProposalEdit, {
			props: { ...edit, value: { ...ingredient, note: 'hot' }, original: ingredient }
		});
		expect(body).toContain('value="hot"');
	});

	it('compares the fields, whatever their order or extra keys', () => {
		const reordered = { note: '', unit: 'tbsp', quantity: '2', name: 'Mustard', id: 'x' };
		expect(differs(reordered, ingredient)).toBe(false);
		expect(differs({ ...ingredient, note: 'hot' }, ingredient)).toBe(true);
		expect(differs('4', '4')).toBe(false);
		expect(differs('4', ingredient)).toBe(true);
	});

	it('Zurücksetzen hidden until changed', () => {
		const same = render(ProposalEdit, {
			props: { ...edit, value: ingredient, original: ingredient }
		});
		expect(same.body).not.toContain(m.refine_edit_reset());
		const changed = render(ProposalEdit, {
			props: { ...edit, value: { ...ingredient, quantity: '3' }, original: ingredient }
		});
		expect(changed.body).toContain(m.refine_edit_reset());
		const single = render(ProposalEdit, {
			props: { ...edit, fields: 'single', nameLabel: 'Servings', value: '6', original: '4' }
		});
		expect(single.body).toContain(m.refine_edit_reset());
	});
});

describe('BulkRow', () => {
	it('keeps the count and the button under 3 proposals', () => {
		const { body } = render(BulkRow, {
			props: { proposals: [p('a', 'add', 'on'), p('c', 'change', 'old')] }
		});
		expect(body).toContain(m.refine_review_taken_of({ total: 2 }));
		expect(body).toContain(m.refine_review_take_all());
	});

	it('leaves the tally out while the proposals besides removals are of one kind', () => {
		const { body } = render(BulkRow, {
			props: {
				tally: true,
				proposals: [p('a', 'add', 'on'), p('b', 'add', 'on'), p('d', 'delete', 'keep')]
			}
		});
		expect(body).not.toContain(m.refine_review_sum_added({ count: 2 }));
	});

	it('keeps the tally when nothing is taken, so a tap never moves the review', () => {
		const { body } = render(BulkRow, {
			props: { tally: true, proposals: [p('a', 'add', 'off'), p('c', 'change', 'old')] }
		});
		expect(body).toContain(m.refine_review_sum_left_one());
	});

	it('shows the deletions hint from the start when a delete exists', () => {
		const { body } = render(BulkRow, {
			props: {
				tally: true,
				proposals: [p('a', 'add', 'on'), p('c', 'change', 'old'), p('d', 'delete', 'keep')]
			}
		});
		expect(body).toContain(m.refine_review_take_all());
		expect(body).toContain(m.refine_review_deletions_hint());
		// A kept removal counts under the wait's label.
		expect(body).toContain(m.refine_review_sum_removed({ count: 1 }));
	});

	it('tallies what gets in and what stays under the count, when it mixes kinds', () => {
		const { body } = render(BulkRow, {
			props: {
				tally: true,
				proposals: [
					p('a', 'add', 'on'),
					p('b', 'add', 'off'),
					p('c', 'change', 'old'),
					p('e', 'change', 'new')
				]
			}
		});
		expect(body).toContain(m.refine_review_taken_of({ total: 4 }));
		expect(body).toContain(m.refine_review_sum_added({ count: 1 }));
		expect(body).toContain(m.refine_review_sum_changed({ count: 1 }));
		expect(body).toContain(m.refine_review_sum_left_one());
		expect(body).toContain(m.refine_review_sum_unchosen_one());
	});

	it('offers "None" once every safe proposal is taken', () => {
		const { body } = render(BulkRow, {
			props: { proposals: [p('a', 'add', 'on'), p('c', 'change', 'new'), p('d', 'delete', 'keep')] }
		});
		expect(body).toContain(m.refine_review_take_none());
	});
});

describe('ReviewFooter', () => {
	const footer = {
		submitLabel: (n: number) => `Apply ${n}`,
		onsubmit: noop,
		ondiscard: noop
	};

	it('footer button disabled "Nichts gewählt" when nothing taken', () => {
		const { body } = render(ReviewFooter, {
			props: {
				...footer,
				proposals: [p('a', 'add', 'off'), p('b', 'add', 'off'), p('c', 'change', 'old')]
			}
		});
		expect(body.replace(/<!--[^>]*-->/g, '')).toMatch(
			new RegExp(`<button[^>]* disabled=""[^>]*>\\s*${m.refine_review_nothing()}\\s*<`)
		);
	});

	it('names the count on the primary beside "Discard"', () => {
		const { body } = render(ReviewFooter, {
			props: {
				...footer,
				proposals: [p('a', 'add', 'on'), p('b', 'add', 'off'), p('c', 'change', 'old')]
			}
		});
		expect(body).toContain('Apply 1');
		expect(body).toContain(m.refine_review_discard());
	});
});

describe('IngredientLine', () => {
	it('keeps amount and unit in one no-wrap span', () => {
		const { body } = render(IngredientLine, {
			props: {
				value: { name: 'Butterschmalz', quantity: 'etwa 100', unit: 'g', note: 'zum Anbraten' }
			}
		});
		expect(body).toContain('<span class="whitespace-nowrap">etwa 100 g</span>');
		expect(body).toContain('zum Anbraten');
	});
});

describe('noticeCard', () => {
	const on = { photo: false, local: true, canPhoto: true, pages: 0, title: 'Brot' };

	it('says one sentence and that the input is kept, never a retry the button already says', () => {
		const timeout = noticeCard('timeout', null, on)!;
		expect(timeout.title).toBe(m.ai_timeout());
		expect(timeout.text).toBe(`${m.refine_timeout_text()} ${m.refine_kept_note()}`);
		expect(noticeCard('unreachable', null, { ...on, photo: true, pages: 2 })!.text).toBe(
			`${m.refine_unreachable_local()} ${m.refine_kept_photos()}`
		);
	});

	it('names a single photo in the singular', () => {
		const one = { ...on, photo: true, pages: 1 };
		expect(noticeCard('timeout', null, one)!.text).toBe(
			`${m.refine_timeout_text()} ${m.refine_kept_photo()}`
		);
		expect(noticeCard('unread-pages', null, one)!.title).toBe(m.refine_unread_pages_title_one());
		expect(noticeCard('no-recipe-in-text', null, one)!.text).toContain(
			m.refine_no_recipe_photo_one()
		);
	});

	it('tells an answer with no recipe from one of unreadable lines', () => {
		// On the text side the recipe exists: the AI did not get the note.
		expect(noticeCard('no-recipe-in-text', null, on)!.title).toBe(m.refine_no_recipe_title_note());
		expect(noticeCard('no-recipe-in-text', null, { ...on, photo: true })!.title).toBe(
			m.refine_no_recipe_title()
		);
		expect(noticeCard('unreadable', null, on)!.title).toBe(m.refine_unreadable_title());
		expect(noticeCard('nothing', null, on)).toMatchObject({
			tone: 'info',
			title: m.refine_nothing_title()
		});
	});

	it('says a broken-off answer, a runaway one and its own error apart, keeping the note', () => {
		const kept = ` ${m.refine_kept_note()}`;
		// Broken off, never "no recipe".
		expect(noticeCard('cut', null, on)).toEqual({
			tone: 'alert',
			title: m.validation_ai_cut_why(),
			text: `${m.validation_ai_cut_how()}${kept}`
		});
		// A runaway answer asks for a shorter request, never "broke off".
		expect(noticeCard('too-long', null, on)).toEqual({
			tone: 'alert',
			title: m.refine_too_long_title(),
			text: `${m.refine_too_long_text()}${kept}`
		});
		// Rezepte's own error never blames the model.
		expect(noticeCard('internal', null, on)).toEqual({
			tone: 'alert',
			title: m.refine_internal_title(),
			text: `${m.refine_internal_text()}${kept}`
		});
	});

	it('asks for a sharper note after an empty answer', () => {
		expect(noticeCard('nothing', null, { ...on, photo: true, pages: 1 })!.text).toBe(
			`${m.refine_nothing_text()} ${m.refine_kept_photo()}`
		);
	});

	it('names the recipe when the photos seem to show another, with no kept sentence', () => {
		expect(noticeCard('other-recipe', null, { ...on, photo: true, pages: 1 })).toEqual({
			tone: 'info',
			title: m.refine_nothing_taken_title(),
			text: m.refine_other_recipe_text({ title: 'Brot' })
		});
	});

	it('says photos without a note held nothing the recipe lacks, in the number sent', () => {
		expect(noticeCard('empty-pages', null, { ...on, photo: true, pages: 1 })).toEqual({
			tone: 'info',
			title: m.refine_nothing_taken_title(),
			text: m.refine_empty_page_text()
		});
		expect(noticeCard('empty-pages', null, { ...on, photo: true, pages: 2 })!.text).toBe(
			m.refine_empty_pages_text()
		);
	});

	it('says pages too large only for a 413, a refused body keeps the generic start card', () => {
		const photo = { ...on, photo: true, pages: 2 };
		expect(noticeCard('too-large', null, photo)!.text).toContain(m.refine_start_too_large());
		// One page cannot be cut to fewer: only an area is offered.
		expect(noticeCard('too-large', null, { ...photo, pages: 1 })!.text).toContain(
			m.refine_start_too_large_one()
		);
		// A note sends no pages, so it is never told to send fewer.
		expect(noticeCard('too-large', null, on)!.text).toBe(
			`${m.refine_start_text()} ${m.refine_kept_note()}`
		);
		expect(noticeCard('bad-input', null, photo)!.text).toContain(m.refine_start_text());
	});

	it('offers "The photo" only when an image model is set up', () => {
		expect(noticeCard('unread-pages', null, on)!.text).toContain(m.refine_unread_pages());
		expect(noticeCard('unread-pages', null, { ...on, canPhoto: false })!.text).toContain(
			m.refine_unread_pages_text_only()
		);
	});

	it('a taken room shows the busy card over any notice, and nothing shows without either', () => {
		expect(noticeCard('nothing', 'scan', on)).toMatchObject({
			tone: 'busy',
			text: `${m.refine_busy_scan()} ${m.refine_kept_note()}`
		});
		expect(noticeCard(null, null, on)).toBeNull();
	});
});
