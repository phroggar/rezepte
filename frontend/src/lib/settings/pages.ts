import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right';
import Bell from '@lucide/svelte/icons/bell';
import Code from '@lucide/svelte/icons/code';
import Globe from '@lucide/svelte/icons/globe';
import KeyRound from '@lucide/svelte/icons/key-round';
import Mail from '@lucide/svelte/icons/mail';
import Sparkles from '@lucide/svelte/icons/sparkles';
import UserRound from '@lucide/svelte/icons/user-round';
import UsersRound from '@lucide/svelte/icons/users-round';
import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { ResolvedPathname } from '$app/types';
import type { IconComponent } from '#lib/components/nav/contents.js';
import type { UserRole } from '#lib/api/users.js';
import { m } from '#lib/paraglide/messages.js';
import { isAdminRole } from '#lib/roles.js';

export type SettingsPageId =
	'profile' | 'notifications' | 'shares' | 'api' | 'users' | 'mail' | 'sign-in' | 'ai' | 'transfer';

export type SettingsPage = {
	id: SettingsPageId;
	href: ResolvedPathname;
	label: string;
	icon: IconComponent;
	group: string;
};

/**
 * The pages of the settings area for a role, in the order and groups every
 * nav lists them: the settings sidebar, its contents sheet and the You sheet.
 * "For you" is the account's own, notifications right after the profile
 * that holds their address, with API last as the page a kitchen needs
 * least; "For everyone" is what concerns everyone on the instance: the people
 * list, a list to read for everyone and where admins manage accounts, then
 * email, sign-in and AI (the owner's alone) and import and export (admins).
 */
export function settingsPages(role: UserRole | undefined): SettingsPage[] {
	const personal = m.settings_group_personal();
	const everyone = m.settings_group_everyone();
	const pages: SettingsPage[] = [
		{
			id: 'profile',
			href: resolve('/settings'),
			label: m.settings_nav_profile(),
			icon: UserRound,
			group: personal
		},
		{
			id: 'notifications',
			href: resolve('/settings/notifications'),
			label: m.settings_nav_notifications(),
			icon: Bell,
			group: personal
		},
		{
			id: 'shares',
			href: resolve('/settings/shares'),
			label: m.settings_nav_shares(),
			icon: Globe,
			group: personal
		},
		{
			id: 'api',
			href: resolve('/settings/api'),
			label: m.settings_nav_api(),
			icon: Code,
			group: personal
		},
		{
			id: 'users',
			href: resolve('/settings/users'),
			label: m.settings_nav_users(),
			icon: UsersRound,
			group: everyone
		},
		{
			id: 'mail',
			href: resolve('/settings/mail'),
			label: m.settings_nav_mail(),
			icon: Mail,
			group: everyone
		},
		{
			id: 'sign-in',
			href: resolve('/settings/sign-in'),
			label: m.settings_nav_sign_in(),
			icon: KeyRound,
			group: everyone
		},
		{
			id: 'ai',
			href: resolve('/settings/ai'),
			label: m.settings_nav_ai(),
			icon: Sparkles,
			group: everyone
		},
		{
			id: 'transfer',
			href: resolve('/settings/transfer'),
			label: m.settings_nav_transfer(),
			icon: ArrowLeftRight,
			group: everyone
		}
	];
	return pages.filter(
		(page) =>
			(!['mail', 'sign-in', 'ai'].includes(page.id) || role === 'superadmin') &&
			(page.id !== 'transfer' || isAdminRole(role))
	);
}

/**
 * For a settings page's load: a viewer whose role the nav does not offer
 * the page to goes back to the profile. The API refuses them anyway.
 */
export async function requirePage(
	id: SettingsPageId,
	parent: () => Promise<{ user?: { role: UserRole } | null }>
): Promise<void> {
	const { user } = await parent();
	if (!settingsPages(user?.role).some((page) => page.id === id)) {
		redirect(307, resolve('/settings'));
	}
}
