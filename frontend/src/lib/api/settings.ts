import type { ShareLifetime } from './shares';
import { api } from './client';

/** How many minutes a link preview lasts: 15 minutes, an hour or a day. */
export type PreviewLifetime = 15 | 60 | 1440;

/** The instance-wide settings the instance owner controls. */
export type Settings = {
	recipesLockedByDefault: boolean;
	/** Whether a recipe link shared from the app shows the recipe in chat previews. */
	linkPreviews: boolean;
	/** How long such a link shows the recipe. */
	linkPreviewMinutes: PreviewLifetime;
	/** Whether members may open public, no-login links to recipes at all. */
	publicShares: boolean;
	/** The lifetime preselected when a member creates a public link. */
	publicShareDefaultDays: ShareLifetime;
	/** The longest lifetime a public link may have; null allows permanent links. */
	publicShareMaxDays: ShareLifetime;
	/** Whether a public share page and a shared recipe card name Rezepte, with a link to the project, at their foot. */
	publicShareAttribution: boolean;
	/** Whether a public share page names the member who shared it: display name and an initial on their color. */
	publicShareSharer: boolean;
	/** Whether Rezepte can send mail; switches the Add account dialog. */
	mailEnabled: boolean;
	/** The hour, 0 to 23 in the server's time zone, of the daily new recipes mail. */
	recipeDigestHour: number;
	/** Whether the service can render PDFs. */
	pdf: { available: boolean };
	/** The models behind the AI import; null when none is set up. Text falls back to the image model in the service. */
	ai: { text: AiModelName | null; image: AiModelName | null };
};

/** A model as members see it: its name (else its ID) and whether it runs on the owner's network. */
export type AiModelName = { name: string; local: boolean };

export function getSettings(): Promise<Settings> {
	return api<Settings>('/settings');
}

/** Owner only; everybody else gets a 403. Changes only the fields named. */
export function updateSettings(
	patch: Partial<Omit<Settings, 'mailEnabled' | 'pdf' | 'ai'>>
): Promise<Settings> {
	return api<Settings>('/settings', {
		method: 'PATCH',
		body: JSON.stringify(patch)
	});
}

/** Owner only; everybody else gets a 403. */
export function setRecipesLockedByDefault(on: boolean): Promise<Settings> {
	return updateSettings({ recipesLockedByDefault: on });
}

export type UpdateState = 'current' | 'available' | 'unknown' | 'off';

/** Owner only: the running version against the latest stable release. */
export type UpdateStatus = {
	current: string;
	state: UpdateState;
	/** Only when `state` is `available`; the link comes from the server. */
	latest?: { version: string; publishedAt?: string; changelogUrl: string };
};

export function getUpdateStatus(): Promise<UpdateStatus> {
	return api<UpdateStatus>('/settings/update');
}
