import { api } from './client';
import type { ScanFailure } from './scan';

/** The two models the owner configures: one reads text, one reads photos. */
export type AiKind = 'text' | 'image';

/** A configured model as the owner sees it; the key itself never comes back. */
export type AiModel = {
	name: string;
	/** The name members see: `name`, else the model ID; empty while not set up. */
	displayName: string;
	/** Whether the model is set up: an address and a model ID. */
	set: boolean;
	/** Empty when the model is not set up. */
	baseUrl: string;
	model: string;
	keySet: boolean;
	/** Whether the base URL is on the owner's own network, as members see it on the chip. */
	local: boolean;
	/** Scans at once on this model across the instance, as set; 0 follows the address. */
	scans: number;
	/** The limit in effect; 0 while the model is not set up. */
	scansAtOnce: number;
	/** Optional request fields the provider refused since the service started. */
	refused: ('reasoning_effort' | 'temperature' | 'response_format' | 'max_tokens')[];
	/** The last scan, refine or list write that failed on it since the service started or a save. */
	lastFailure: {
		/** The reason the member saw. */
		reason: ScanFailure;
		/** The provider's HTTP status, absent when none answered with one. */
		status?: number;
		at: string;
	} | null;
};

export type AiSettings = Record<AiKind, AiModel> & {
	/** The model text mode goes to: its own, the image model while none is set, or none. */
	textFrom: AiKind | 'none';
};

/**
 * What the dialog saves; an omitted key keeps the stored one, an empty one
 * removes it. `keyFrom` takes the other model's stored key instead, in the
 * service: the browser never sees a key.
 */
export type AiModelInput = {
	name: string;
	baseUrl: string;
	model: string;
	key?: string;
	keyFrom?: AiKind;
	/** 0 follows the address: 1 on the owner's own network, 3 in the cloud. */
	scans?: number;
};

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

/** Whether both models are set up on one connection: the same address and model. */
export function sameConnection(a: AiModel, b: AiModel): boolean {
	return !!a.baseUrl && a.baseUrl === b.baseUrl && a.model === b.model;
}

export function clearAiModel(kind: AiKind): Promise<void> {
	return api<void>(`/settings/ai/${kind}`, { method: 'DELETE' });
}

/** Tests the values given; without a key the server uses the stored one, but only for the stored address. */
export function testAiModel(
	kind: AiKind,
	input: Omit<AiModelInput, 'name' | 'scans'>,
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
