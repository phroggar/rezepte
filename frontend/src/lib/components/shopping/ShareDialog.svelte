<script lang="ts" generics="T">
	import X from '@lucide/svelte/icons/x';
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import type { ListPerson } from '#lib/api/shopping.js';
	import { listPeople, type PersonEntry } from '#lib/api/users.js';
	import { session } from '#lib/auth.svelte.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { slide } from 'svelte/transition';
	import CircleCheckIcon from '#lib/components/icons/CircleCheckIcon.svelte';
	import InvitePicker from '#lib/components/shopping/InvitePicker.svelte';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { narrow } from '#lib/ui/narrow.js';
	import { joinNames } from '#lib/user/holders.js';

	/**
	 * Sharing a list or a plan: pick people, invite them, see and remove who
	 * has access. The caller names the thing and its requests; each answers
	 * with the whole thing (`T`), which goes through the page's `apply`.
	 */
	let {
		open = $bindable(false),
		title,
		text,
		owner,
		members,
		pending,
		invite: inviteOne,
		remove: removeOne,
		apply,
		ongone
	}: {
		open?: boolean;
		title: string;
		/** Who may do what once they accept. */
		text: string;
		owner: ListPerson;
		members: ListPerson[];
		/** Invited, not answered yet. */
		pending: ListPerson[];
		invite: (userId: string) => Promise<T>;
		/** Removes a member, or withdraws an invitation. */
		remove: (userId: string) => Promise<T>;
		/** The page's guard for racing answers: takes the returned thing, false when the request failed. */
		apply: (request: Promise<T>, onfail?: (error: unknown) => void) => Promise<boolean>;
		/** The thing is gone (the server said 404): the page leaves it. */
		ongone: (error: unknown) => void;
	} = $props();

	let people = $state<PersonEntry[]>([]);
	let picked = $state<string[]>([]);
	let sending = $state(false);
	/** The line under the picker after a send: who was invited, or who was not. */
	let notice = $state<{ ok: boolean; text: string } | null>(null);
	/** Ids whose invitation failed; they stay picked. */
	let failed = $state(new Set<string>());
	/** Ids just invited: their rows under "Has access" light up for a moment. */
	let fresh = $state(new Set<string>());
	let freshTimer: ReturnType<typeof setTimeout> | undefined;
	/** Counts openings, so a send still running from an earlier one writes nothing back. */
	let run = 0;

	// Loaded each time the dialog opens, so accounts added meanwhile show up.
	// A pick left from the last time is dropped: closing never invites.
	$effect(() => {
		if (!open) return;
		const mine = ++run;
		sending = false;
		picked = [];
		notice = null;
		failed = new Set();
		fresh = new Set();
		listPeople().then(
			(all) => {
				if (mine === run && open) people = all;
			},
			(error) => {
				if (mine !== run || !open) return;
				if (!isSignedOut(error)) toast.error(m.users_load_error());
			}
		);
	});

	const candidates = $derived.by(() => {
		const taken = new Set(
			[owner, ...members, ...pending].map((p) => p.id).concat(session.user?.id ?? '')
		);
		return people.filter((p) => !taken.has(p.id));
	});
	// Only picks still to invite count: someone invited meanwhile (another
	// device, or an invite that timed out after the server sent it) drops out.
	const live = $derived(picked.filter((id) => candidates.some((c) => c.id === id)));

	const nameOf = (id: string) => people.find((p) => p.id === id)?.displayName.trim() ?? '';

	/**
	 * One request per person, one after the other: each answers with the
	 * whole thing, and the page keeps only the newest answer, so parallel ones
	 * could land out of order and drop an invitee until the next refetch.
	 */
	async function invite() {
		if (sending || live.length === 0) return;
		const opening = run;
		sending = true;
		notice = null;
		const ok: string[] = [];
		const bad: string[] = [];
		let gone = false;
		for (const id of live) {
			const sent = await apply(inviteOne(id), (error) => {
				// A 404 means the thing is gone: the page leaves it.
				if (error instanceof ApiError && error.status === 404) {
					gone = true;
					ongone(error);
				}
			});
			// Closed and opened again meanwhile: that opening owns the dialog now.
			if (opening !== run) return;
			(sent ? ok : bad).push(id);
			if (gone) break;
		}
		sending = false;
		if (gone) return;
		picked = bad;
		failed = new Set(bad);
		if (bad.length > 0) {
			notice = { ok: false, text: m.list_share_error({ names: joinNames(bad.map(nameOf)) }) };
		} else {
			const names = joinNames(ok.map(nameOf));
			notice = {
				ok: true,
				text: ok.length === 1 ? m.list_share_sent_one({ names }) : m.list_share_sent({ names })
			};
		}
		clearTimeout(freshTimer);
		fresh = new Set(ok);
		freshTimer = setTimeout(() => (fresh = new Set()), 2400);
	}

	const action = $derived(
		sending
			? m.list_share_inviting()
			: live.length === 0
				? m.list_share_done()
				: live.length === 1
					? m.list_share_invite_one()
					: m.list_share_invite({ count: live.length })
	);

	function primary() {
		if (live.length === 0) open = false;
		else void invite();
	}

	// Removing a member or withdrawing an invitation takes access away: it asks first.
	let removing = $state<{ person: ListPerson; pending: boolean } | null>(null);
	let confirmOpen = $state(false);
	function ask(person: ListPerson, pending: boolean) {
		removing = { person, pending };
		confirmOpen = true;
	}
	function remove() {
		if (removing) void apply(removeOne(removing.person.id));
	}

	const mine = $derived(session.user?.id);
	// A row that joins while the dialog is open (an invitation sent, an
	// answer arriving over the stream) opens into the list; the rows there
	// when the dialog opens do not, since Svelte's transitions are local.
	const rowMotion = $derived(prefersReducedMotion.current ? 0 : 200);
</script>

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium text-pretty">
		{title}
	</Dialog.Title>
	<Dialog.Description class="mt-2 text-caption text-text-muted">
		{text}
	</Dialog.Description>
	<p class="mt-5 mb-2 text-label font-bold tracking-wide text-text-muted uppercase">
		{m.list_share_pick()}
	</p>
	<InvitePicker people={candidates} bind:picked {failed} disabled={sending} />
	<!-- There from the start: a live region announces what comes into it.
		Keyed, so a second send drops in and draws its check again. -->
	<div role="status">
		{#key notice}
			{#if notice}
				<p
					class={[
						'mt-3 flex items-start gap-2 rounded-md px-3 py-2.5 text-body-sm motion-safe:animate-error-in',
						notice.ok
							? 'bg-success-soft text-success-foreground'
							: 'bg-destructive-soft text-destructive'
					]}
				>
					{#if notice.ok}<CircleCheckIcon class="mt-0.5 size-4 shrink-0" />{/if}
					<span>{notice.text}</span>
				</p>
			{/if}
		{/key}
	</div>
	<p class="mt-5 mb-2 text-label font-bold tracking-wide text-text-muted uppercase">
		{m.list_share_access()}
	</p>
	<ul class="overflow-hidden rounded-2xl border border-border bg-surface-elevated px-4">
		<li class="flex items-center gap-3 border-b border-dashed border-border py-2.5 last:border-b-0">
			<PersonMark person={owner} size="sm" />
			<div class="min-w-0 flex-1">
				<p class="text-body font-semibold wrap-break-word">
					{owner.displayName}
					{#if owner.id === mine}<span class="text-caption font-normal text-text-muted"
							>{m.list_share_you()}</span
						>{/if}
				</p>
				<p class="text-caption text-text-muted">{m.list_share_created()}</p>
			</div>
		</li>
		{#each members as person (person.id)}
			{@render row(person, false)}
		{/each}
		{#each pending as person (person.id)}
			{@render row(person, true)}
		{/each}
	</ul>
{/snippet}

{#snippet row(person: ListPerson, pending: boolean)}
	<li
		in:slide={{ duration: rowMotion }}
		class={[
			'flex items-center gap-3 border-b border-dashed border-border py-2.5 transition-colors duration-700 last:border-b-0',
			fresh.has(person.id) && '-mx-4 bg-background px-4'
		]}
	>
		<PersonMark {person} size="sm" />
		<div class="min-w-0 flex-1">
			<p class="text-body font-semibold wrap-break-word">{person.displayName}</p>
			<p class="text-caption text-text-muted">
				{#if pending}
					<span class="inline-block rounded-pill bg-accent px-2.5 py-0.5 text-accent-foreground"
						>{m.list_share_pending()}</span
					>
				{:else}
					{m.list_share_accepted()}
				{/if}
			</p>
		</div>
		<button
			type="button"
			aria-label={m.list_share_remove({ name: person.displayName })}
			onclick={() => ask(person, pending)}
			class="-mr-2 inline-flex size-10 shrink-0 items-center justify-center rounded-full hover-tint text-text-muted transition hover:text-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary max-md:size-11"
		>
			<X class="size-4" aria-hidden="true" />
		</button>
	</li>
{/snippet}

{#snippet footer()}
	<Button onclick={primary} busy={sending} class={narrow.current ? 'grow' : ''}>{action}</Button>
{/snippet}

<ResponsiveDialog bind:open footerClass="flex justify-end px-5 pt-3.5" {body} {footer} />

{#if removing}
	{@const name = removing.person.displayName}
	<ConfirmDialog
		bind:open={confirmOpen}
		title={removing.pending
			? m.list_share_withdraw_title({ name })
			: m.list_share_remove_title({ name })}
		text={removing.pending
			? m.list_share_withdraw_text({ name })
			: m.list_share_remove_text({ name })}
		confirmLabel={removing.pending
			? m.list_share_withdraw_confirm()
			: m.list_share_remove_confirm()}
		destructive
		onconfirm={remove}
	/>
{/if}
