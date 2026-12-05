<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import LinkIcon from '@lucide/svelte/icons/link';
	import { onMount } from 'svelte';
	import type { ClassValue } from 'svelte/elements';
	import { listUsers, type UserAccount } from '#lib/api/users.js';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import { m } from '#lib/paraglide/messages.js';

	// Who would get a second, empty account by signing in through the
	// provider before connecting their own: every account not connected at
	// the issuer in force. Loaded on mount, so it is the list as it is now.
	// The frame (border, radius, background, side padding) is the caller's:
	// inset in the dialog, on the letterhead's edges in the card.
	let { class: frame = '' }: { class?: ClassValue } = $props();

	let accounts = $state<UserAccount[] | null>(null);

	onMount(async () => {
		try {
			accounts = (await listUsers()).filter((user) => !user.hasIdentity);
		} catch {
			// The warning above says what is at stake; the list is extra.
		}
	});
</script>

{#if accounts}
	<div class={frame}>
		{#if accounts.length === 0}
			<p class="flex items-start gap-2 py-2.5 text-caption text-success-foreground">
				<Check class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
				{m.settings_sign_in_unconnected_none()}
			</p>
		{:else}
			<p class="flex items-start gap-2 pt-2.5 pb-1 text-caption">
				<LinkIcon class="mt-0.5 size-3.5 shrink-0 text-text-muted" aria-hidden="true" />
				<span>
					<span class="font-semibold"
						>{accounts.length === 1
							? m.settings_sign_in_unconnected_one()
							: m.settings_sign_in_unconnected({ count: accounts.length })}</span
					>
					<span class="text-text-muted">{m.settings_sign_in_unconnected_hint()}</span>
				</span>
			</p>
			<ul class="pb-1.5">
				{#each accounts as person (person.id)}
					<li class="flex items-center gap-3 py-1.5">
						<PersonMark {person} size="sm" />
						<span class="min-w-0 flex-1">
							<span class="block text-body-sm font-semibold wrap-anywhere"
								>{person.displayName}</span
							>
							<span class="block text-caption wrap-anywhere text-text-muted"
								>@{person.username}</span
							>
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
{/if}
