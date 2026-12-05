<script lang="ts">
	import Globe from '@lucide/svelte/icons/globe';
	import Button from '#lib/components/ui/Button.svelte';
	import Lock from '@lucide/svelte/icons/lock';
	import type { Person, Recipe } from '#lib/api/recipes.js';
	import type { PublicShare } from '#lib/api/shares.js';
	import { session } from '#lib/auth.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { lockNotice } from '#lib/recipe/access.js';
	import { hasBeenEdited } from '#lib/recipe/authorship.js';
	import { formatDate } from '#lib/recipe/format.js';
	import PersonCard from '#lib/components/ui/PersonCard.svelte';
	import PersonPeek from '#lib/components/ui/PersonPeek.svelte';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';

	let {
		recipe,
		share = null,
		onmanageshare
	}: {
		recipe: Pick<Recipe, 'createdBy' | 'createdAt' | 'updatedBy' | 'updatedAt' | 'locked'>;
		/** The viewer's own public link to this recipe, if any: its line says
		 * how long it runs, or why it does not, and opens the pass-on sheet. */
		share?: PublicShare | null;
		onmanageshare?: () => void;
	} = $props();

	const edited = $derived(hasBeenEdited(recipe));

	// The sentence is translated whole, then split where the person and the
	// date go, so each language keeps its own order (as ProfileHead does).
	const WHO = '\u0000';
	const WHEN = '\u0001';
	const split = (text: string) =>
		text
			.split(WHO)
			.flatMap((chunk, i) => [
				...(i > 0 ? [WHO] : []),
				...chunk.split(WHEN).flatMap((part, j) => (j > 0 ? [WHEN, part] : [part]))
			])
			.filter(Boolean);
	const lines = $derived([
		{
			key: 'created',
			person: recipe.createdBy,
			date: formatDate(recipe.createdAt),
			parts: split(m.detail_created_by({ user: WHO, date: WHEN }))
		},
		...(edited
			? [
					{
						key: 'updated',
						person: recipe.updatedBy,
						date: formatDate(recipe.updatedAt),
						parts: split(m.detail_updated_by({ user: WHO, date: WHEN }))
					}
				]
			: [])
	]);

	// Which line's person card is open (PersonPeek).
	let open = $state<string | null>(null);
	// The line is caption text, 20px tall: an `::after` grows the target to
	// 44px around it without moving a pixel of the sentence.
	const triggerClass =
		'relative rounded-sm after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2 font-medium whitespace-nowrap text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
	const notice = $derived(lockNotice(recipe, session.user?.id));
	const shareLine = $derived.by(() => {
		if (!share) return '';
		if (share.status === 'paused') return m.detail_public_share_paused();
		if (share.status === 'limited') return m.detail_public_share_limited();
		return share.expiresAt
			? m.detail_public_share_until({ date: formatDate(share.expiresAt) })
			: m.detail_public_share_permanent();
	});
</script>

<!--
	Each person is one control: their mark and their name, which opens their
	card. The mark is decoration - the name is the control's name.
-->
{#snippet face(person: Person)}
	<span class="-my-1 mr-1.5 inline-block align-[-4.5px]"><PersonMark {person} size="xs" /></span
	><span
		class="underline decoration-border decoration-1 underline-offset-4 group-hover:decoration-current"
		>{person.displayName}</span
	>
{/snippet}

{#snippet who(key: string, person: Person)}
	<!-- One person: the card is their own place, in their color. -->
	<PersonPeek
		bind:open={() => open === key, (value) => (open = value ? key : null)}
		class="group {triggerClass}"
		lifted
		panelClass="w-80 max-w-[calc(100vw-24px)] text-caption"
	>
		{#snippet trigger()}{@render face(person)}{/snippet}
		{#snippet card(sheet)}
			<PersonCard
				{person}
				asTitle={sheet}
				compact={!sheet}
				colored
				onnavigate={() => (open = null)}
			/>
		{/snippet}
	</PersonPeek>
{/snippet}

<footer class="mt-10 border-t border-border pt-6 text-caption text-text-muted">
	{#each lines as line, i (line.key)}
		<p class={i > 0 ? 'mt-2' : ''}>
			{#each line.parts as part, j (j)}
				{#if part === WHO}
					{@render who(line.key, line.person)}
				{:else if part === WHEN}
					<!-- A date never breaks inside: "4. November 2026" moves as one. -->
					<span class="whitespace-nowrap">{line.date}</span>
				{:else}
					{part}
				{/if}
			{/each}
		</p>
	{/each}
	{#if notice}
		<p class="mt-2 flex items-center gap-1.5">
			<Lock class="size-3.5 shrink-0" aria-hidden="true" />
			{notice}
		</p>
	{/if}
	{#if shareLine}
		<p class="mt-2 flex flex-wrap items-center gap-x-1.5">
			<Globe class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
			<span class="font-semibold text-text">{shareLine}</span>
			{#if onmanageshare}
				<span aria-hidden="true">·</span>
				<Button variant="text" size="sm" onclick={onmanageshare}>
					{m.detail_public_share_manage()}
				</Button>
			{/if}
		</p>
	{/if}
</footer>
