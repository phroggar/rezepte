import { untrack } from 'svelte';
import { invalidateAll } from '$app/navigation';
import { listPlans } from '#lib/api/mealplan.js';
import { listShoppingLists } from '#lib/api/shopping.js';
import { m } from '#lib/paraglide/messages.js';

/** "1 invitation", "3 invitations": the screen-reader text of a dot. */
export const invitationsLabel = (count: number) =>
	count === 1 ? m.nav_lists_invitations_one() : m.nav_lists_invitations({ count });

/**
 * How many invitations wait for an answer, to lists and to plans: the place's
 * dot counts both, the Lists and Plans segments each their own.
 */
export const invitations = $state({
	lists: 0,
	plans: 0,
	get count() {
		return invitations.lists + invitations.plans;
	},
	/** A failed half leaves its count as it was. */
	async refresh() {
		const [lists, plans] = await Promise.allSettled([listShoppingLists(), listPlans()]);
		if (lists.status === 'fulfilled') invitations.lists = lists.value.invitations.length;
		if (plans.status === 'fulfilled') invitations.plans = plans.value.invitations.length;
	},
	get label() {
		return invitationsLabel(invitations.count);
	}
});

/**
 * An overview's invitation cards, for a component's script: the last read's
 * ones minus those answered here since. Answered ones go at once, before the
 * next read; each read starts afresh, since the server knows the answers
 * then and a new invitation to the same list or plan counts again. The
 * shell's count follows the cards, and when it moves on its own (the tab
 * came back) the page reads again. A read that failed or signed out counts
 * nothing either way.
 */
export function trackInvitations<T>(
	read: () => { invitations: T[]; failed?: boolean; signedOut?: boolean },
	kind: 'lists' | 'plans',
	idOf: (invitation: T) => string
) {
	let answered = $derived.by(() => {
		void read();
		return [] as string[];
	});
	const invited = $derived(read().invitations.filter((i) => !answered.includes(idOf(i))));
	const usable = () => !read().failed && !read().signedOut;
	$effect(() => {
		if (usable()) invitations[kind] = invited.length;
	});
	$effect(() => {
		if (usable() && invitations[kind] !== untrack(() => invited.length)) void invalidateAll();
	});
	return {
		get invited() {
			return invited;
		},
		answer(id: string) {
			answered = [...answered, id];
		}
	};
}
