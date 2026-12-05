<script lang="ts">
	import Download from '@lucide/svelte/icons/download';
	import LogOut from '@lucide/svelte/icons/log-out';
	import Settings from '@lucide/svelte/icons/settings';
	import SunMoon from '@lucide/svelte/icons/sun-moon';
	import { afterNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { DropdownMenu } from 'bits-ui';
	import { session } from '#lib/auth.svelte.js';
	import { themeOptions } from '#lib/components/settings/ThemeControl.svelte';
	import { offer, startInstall } from '#lib/install.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { roleLabel } from '#lib/roles.js';
	import { signOut } from '#lib/sign-out.js';
	import { isTheme } from '#lib/theme.js';
	import { setTheme, theme } from '#lib/theme.svelte.js';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import SwitchEntry from './SwitchEntry.svelte';
	import VersionBand from './VersionBand.svelte';

	/** The desktop top bar's avatar menu; a phone reaches the same through the bottom nav's "You". */
	let { open = $bindable(false) }: { open?: boolean } = $props();

	// Back and forward navigate without a tap in the menu; it closes with
	// them, as the You sheet does.
	afterNavigate(({ from, to, type }) => {
		// A page rewriting its own query (the overview's filters, once its
		// list arrives) has not been left; anything else closes it.
		if (type === 'goto' && from?.url.pathname === to?.url.pathname) return;
		open = false;
	});

	const user = $derived(session.user);

	const row =
		'flex h-10 items-center gap-2.5 rounded-sm px-3 text-body-sm transition hover:bg-background';
</script>

<DropdownMenu.Root bind:open>
	<!-- The focus outline clears the avatar's own ring (2px gap, 1.5px line)
	     and the halo that says it opens a menu. -->
	<!-- `data-arrival-target`: where a switch's arrival closes (#lib/arrival.ts). -->
	<DropdownMenu.Trigger
		data-arrival-target
		aria-label={m.nav_user_menu()}
		class="rounded-full transition-[box-shadow,scale] duration-200 ease-glide hover:shadow-halo focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-primary active:scale-[.96] data-[state=open]:shadow-halo motion-reduce:transition-none motion-reduce:active:scale-100"
	>
		{#if user}<PersonMark person={user} size="lg" ringed />{/if}
	</DropdownMenu.Trigger>
	<DropdownMenu.Portal>
		<DropdownMenu.Content
			preventScroll={false}
			sideOffset={8}
			align="end"
			class="w-61 overflow-hidden rounded-2xl border border-popover-border bg-popover p-2 shadow-dialog"
		>
			<!-- Headed by the person, as the You sheet is, so desktop and phone
			     read the same: who is signed in, then the rows with their icons. -->
			{#if user}
				<div class="flex items-center gap-2.5 px-3 pt-2 pb-2.5">
					<PersonMark person={user} size="md" />
					<div class="min-w-0">
						<p class="truncate font-display text-body font-medium">{user.displayName}</p>
						<p class="truncate text-caption text-text-muted">
							<!-- The sheet's "Owner, signed in as mia" did not fit the menu's width. -->
							{m.nav_user_menu_signed_in({ role: roleLabel(user.role), username: user.username })}
						</p>
					</div>
				</div>
				<DropdownMenu.Separator class="mx-3 mb-1.5 h-px bg-popover-border" />
			{/if}
			<DropdownMenu.Item onSelect={() => void goto(resolve('/switch'))} class="{row} text-text">
				<SwitchEntry {open} markSize="xs" />
			</DropdownMenu.Item>
			<!-- Only while this browser can install; it leaves with the install. -->
			{#if offer()}
				<DropdownMenu.Item onSelect={() => void startInstall()} class="{row} text-primary">
					<Download class="size-4 shrink-0" aria-hidden="true" />
					{m.install_menu_row()}
				</DropdownMenu.Item>
			{/if}
			<DropdownMenu.Item onSelect={() => void goto(resolve('/settings'))} class="{row} text-text">
				<Settings class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
				{m.nav_settings()}
			</DropdownMenu.Item>
			<!-- The theme as one row like the others: the word on the left, three
			     small icon segments on the right. Radio items rather than a
			     SegmentedControl, so the menu's own arrow keys reach them; they keep
			     the menu open, and the page behind it recolors while it does. The
			     row's own icon is the neutral sun-moon: the current scheme already
			     shows in the checked segment beside it. -->
			<DropdownMenu.RadioGroup
				value={theme.value}
				onValueChange={(next) => {
					if (isTheme(next)) {
						setTheme(next);
					}
				}}
				class="flex h-10 items-center gap-2.5 px-3"
			>
				<SunMoon class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
				<DropdownMenu.GroupHeading class="text-body-sm text-text">
					{m.settings_theme_title()}
				</DropdownMenu.GroupHeading>
				<!-- The checked look is one pill under the icons, as in
				     SegmentedControl; the segments are equal, so it moves by
				     its own width like the bottom nav's. -->
				<div class="relative ml-auto flex rounded-pill bg-background p-0.5">
					<span
						aria-hidden="true"
						class="absolute top-0.5 left-0.5 h-6 w-6.5 rounded-pill bg-surface shadow-card transition-transform duration-300 ease-glide motion-reduce:transition-none"
						style:transform="translateX({themeOptions().findIndex((o) => o.value === theme.value) *
							100}%)"
					></span>
					{#each themeOptions() as option (option.value)}
						{@const Icon = option.icon}
						<DropdownMenu.RadioItem
							value={option.value}
							closeOnSelect={false}
							aria-label={option.label}
							title={option.label}
							class="relative flex h-6 w-6.5 items-center justify-center rounded-pill text-text-muted transition outline-none hover:text-text focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-solid data-highlighted:text-text data-[state=checked]:text-text"
						>
							<Icon class="size-3.5" aria-hidden="true" />
						</DropdownMenu.RadioItem>
					{/each}
				</div>
			</DropdownMenu.RadioGroup>
			<DropdownMenu.Separator class="mx-3 my-1.5 h-px bg-popover-border" />
			<DropdownMenu.Item
				onSelect={() => {
					open = false;
					void signOut();
				}}
				class="{row} text-destructive"
			>
				<LogOut class="size-4 shrink-0" aria-hidden="true" />
				{m.logout()}
			</DropdownMenu.Item>
			<VersionBand place="menu" />
		</DropdownMenu.Content>
	</DropdownMenu.Portal>
</DropdownMenu.Root>
