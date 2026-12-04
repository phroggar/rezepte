import { api } from './client';

/** What a token may do. Write always travels together with its read scope. */
export type TokenScope =
	| 'recipes:read'
	| 'recipes:write'
	| 'recipes:delete'
	| 'users:read'
	| 'users:write'
	| 'lists:read'
	| 'lists:write'
	| 'plan:read'
	| 'plan:write';

/** The lifetimes the create form offers; `null` means the token never expires. */
export type TokenExpiry = 30 | 90 | 365 | null;

export type ApiToken = {
	id: string;
	name: string;
	/** First characters of the raw token, for matching a row to a client config. */
	prefix: string;
	scopes: TokenScope[];
	ownerId: string;
	ownerUsername: string;
	/** How the UI names the issuer everywhere else: display name and palette color. */
	ownerDisplayName: string;
	ownerColor: string;
	createdAt: string;
	/** Absent when the token never expires. */
	expiresAt?: string;
	/** Accurate to the hour. Absent when the token was never used. */
	lastUsedAt?: string;
};

/** Only the create response carries the secret, and only once. */
export type CreatedApiToken = ApiToken & { token: string };

export async function listTokens(): Promise<ApiToken[]> {
	const list = await api<{ items: ApiToken[] }>('/tokens');
	return list.items;
}

export function createToken(input: {
	name: string;
	scopes: TokenScope[];
	expiresInDays: TokenExpiry;
}): Promise<CreatedApiToken> {
	// The key is omitted rather than sent as null: the server's field is an
	// optional integer with an enum, and an explicit null is not one of its
	// allowed values.
	const { expiresInDays, ...body } = input;
	const sent = expiresInDays === null ? body : { ...body, expiresInDays };
	return api<CreatedApiToken>('/tokens', { method: 'POST', body: JSON.stringify(sent) });
}

export function deleteToken(id: string): Promise<void> {
	return api<void>(`/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
