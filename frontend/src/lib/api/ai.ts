import { api } from './client';

/** The two models the owner configures: one reads text, one reads photos. */
export type AiKind = 'text' | 'image';

/** A configured model as the owner sees it; the key itself never comes back. */
export type AiModel = {
	name: string;
	/** Empty when the model is not set up. */
	baseUrl: string;
	model: string;
	keySet: boolean;
	/** Whether the base URL is on the owner's own network, as members see it on the chip. */
	local: boolean;
};

export type AiSettings = Record<AiKind, AiModel>;

/** What the dialog saves; an omitted key keeps the stored one, an empty one removes it. */
export type AiModelInput = { name: string; baseUrl: string; model: string; key?: string };

/** A failed test is an answer too: `ok` false with the reason. */
export type AiTestResult = {
	ok: boolean;
	reply?: string;
	reason?: 'refused' | 'unreachable' | 'timeout' | 'no-image';
	status?: number;
	message?: string;
	/** Whether the tested address is on the owner's own network. */
	local: boolean;
};

export function getAiSettings(): Promise<AiSettings> {
	return api<AiSettings>('/settings/ai');
}

export function saveAiModel(kind: AiKind, input: AiModelInput): Promise<AiSettings> {
	return api<AiSettings>(`/settings/ai/${kind}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function clearAiModel(kind: AiKind): Promise<void> {
	return api<void>(`/settings/ai/${kind}`, { method: 'DELETE' });
}

/** Tests the values given; without a key the server uses the stored one, but only for the stored address. */
export function testAiModel(
	kind: AiKind,
	input: Omit<AiModelInput, 'name'>,
	signal?: AbortSignal
): Promise<AiTestResult> {
	return api<AiTestResult>(`/settings/ai/${kind}/test`, {
		method: 'POST',
		body: JSON.stringify(input),
		signal
	});
}

/** The instruction a member copies into an AI chat, in their language. */
export async function getAiInstruction(format: 'recipe' | 'list'): Promise<string> {
	return (await api<{ text: string }>(`/ai/instructions/${format}`)).text;
}
