<script lang="ts">
	import Merge from '@lucide/svelte/icons/merge';
	import { untrack } from 'svelte';
	import {
		previewShoppingItems,
		type PreviewItem,
		type ShoppingItem,
		type ShoppingList
	} from '#lib/api/shopping.js';
	import type { AiModelName } from '#lib/api/settings.js';
	import AiClock from '#lib/components/scan/AiClock.svelte';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import BulkRow from '#lib/components/refine/BulkRow.svelte';
	import ProposalAdd from '#lib/components/refine/ProposalAdd.svelte';
	import ProposalEdit, { differs } from '#lib/components/refine/ProposalEdit.svelte';
	import ReviewFooter from '#lib/components/refine/ReviewFooter.svelte';
	import ReviewFrame from '#lib/components/refine/ReviewFrame.svelte';
	import CheckMark from '#lib/components/ui/CheckMark.svelte';
	import ReviewNotice from '#lib/components/refine/ReviewNotice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { app, blankToNull, rowFields, type RowFields } from '#lib/recipe/form.js';
	import { cut, MARK } from '#lib/i18n/mark.js';
	import { departmentLabel } from '#lib/shopping/departments.js';
	import { mergeCaption, type PreviewRow } from '#lib/shopping/preview.js';
	import { itemLine } from '#lib/shopping/rows.js';
	import { firstWord } from '#lib/user/holders.js';

	// The list preview's step inside `ListImportDialog`: every item the text
	// would add as an add row, ticked, with what it does to the list by the
	// list's own rules, editable in place; the footer adds the ticked ones,
	// or creates a new list of them.
	let {
		list,
		rows = $bindable(),
		ai,
		took = null,
		model = null,
		text,
		busy,
		onback,
		oncancel,
		onadd
	}: {
		/** The list as it is now: the captions follow its live changes. Null for a new list. */
		list: ShoppingList | null;
		/** The preview's rows, part of the caller's `$state`. */
		rows: PreviewRow[];
		/** The AI read the text: no row has a source line. */
		ai: boolean;
		/** What the AI took to read the text, frozen beside its model over the rows. */
		took?: number | null;
		model?: AiModelName | null;
		/** The text as it was read, for a plain paste's source lines. */
		text: string;
		/** The add is on its way. */
		busy: boolean;
		/** Back to the text, which stays as it was. */
		onback: () => void;
		/** "Discard": asks first, as every other way of closing does. */
		oncancel: () => void;
		onadd: () => void;
	} = $props();

	const lines = $derived(text.split('\n'));

	/** A row taken onto a row already there counts as added up, not new. */
	const merges = (row: PreviewRow) => {
		const kind = mergeCaption(list, row, rows).kind;
		return kind !== 'new' && kind !== 'own-line';
	};
	/** The footer counts from copies: what merges follows the list, not the rows' state. */
	const counted = $derived(rows.map((row) => ({ ...row, merges: merges(row) })));

	let editing = $state<string | null>(null);
	let draft = $state<RowFields>({ name: '', quantity: '', unit: '', note: '' });

	/** The line the add will read for typed fields, as the import's text holds it; '' without a name. */
	function draftLine(value: RowFields) {
		const name = value.name.trim();
		if (!name) return '';
		const amount = [value.quantity.trim(), value.unit.trim()].filter(Boolean).join(' ');
		return itemLine({ quantity: null, unit: amount || null, name, note: blankToNull(value.note) });
	}

	// The open edit's line as typed, and the service's reading of a line
	// (`item` null: it could not be read). The hint under the fields and
	// "Done" both show only a reading of the line as it is now.
	let live = $state('');
	let reading = $state<{ line: string; item: PreviewItem | null } | null>(null);
	let readTimer: ReturnType<typeof setTimeout> | undefined;

	async function read(line: string): Promise<PreviewItem | null> {
		let item: PreviewItem | null = null;
		try {
			[item = null] = await previewShoppingItems(list?.id ?? null, line, false);
		} catch {
			// Unread: the hint says so, and "Done" keeps the row open.
		}
		if (live === line) reading = { line, item };
		return item;
	}

	function ondraft(value: RowFields) {
		live = draftLine(value);
		clearTimeout(readTimer);
		if (!live || reading?.line === live) return;
		const line = live;
		readTimer = setTimeout(() => read(line), 250);
	}

	async function openEdit(row: PreviewRow) {
		if (!(await commitEdit())) return;
		draft = rowFields(row);
		// The row is the service's reading of its own line already.
		reading = { line: draftLine(draft), item: row };
		editing = row.id;
	}

	/**
	 * "Done": the row takes the service's reading of the fields' line, as the
	 * add will read it, and is ticked. Without a name it stays open with its
	 * bubble and out of the count; a line that could not be read keeps it
	 * open too, and an answer for fields typed on since is dropped.
	 */
	async function done(row: PreviewRow) {
		const value = draft;
		const line = draftLine(value);
		const edited = differs(value, rowFields(row.original));
		if (!line) {
			Object.assign(row, { name: '', edited, valid: false, pick: 'on' });
			return;
		}
		clearTimeout(readTimer);
		const item = reading?.line === line && reading.item ? reading.item : await read(line);
		if (!item || editing !== row.id || live !== line) return;
		// The row keeps the line of the text it came from.
		Object.assign(row, { ...item, line: row.line, edited, valid: true, pick: 'on' });
		editing = null;
	}

	/**
	 * The open edit's "Done", before anything that would drop its draft: the
	 * add, another pencil, Back. An untouched draft just closes. False when
	 * "Done" kept the row open (no name, a line it could not read).
	 */
	async function commitEdit(): Promise<boolean> {
		const row = rows.find((r) => r.id === editing);
		if (!row) return true;
		if (!differs(draft, rowFields(row))) {
			editing = null;
			return true;
		}
		await done(row);
		return editing === null;
	}

	// The list changes under the preview (a member adds or ticks): the
	// captions follow by themselves, a quiet line says why, and the rows it
	// touched light up once.
	let notice = $state<string | null>(null);
	let flashing = $state<string[]>([]);
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	let seen: ShoppingItem[] = untrack(() => list?.items ?? []);
	$effect(() => {
		const items = list?.items ?? [];
		untrack(() => {
			const before = new Map(seen.map((i) => [i.id, i]));
			const now = new Set(items.map((i) => i.id));
			const touched: string[] = [];
			let added: ShoppingItem | undefined;
			for (const it of items) {
				const was = before.get(it.id);
				if (!was) {
					touched.push(it.nameKey);
					added ??= it;
				} else if (
					was.checked !== it.checked ||
					was.quantity !== it.quantity ||
					was.unit !== it.unit
				)
					touched.push(it.nameKey);
			}
			for (const was of seen) if (!now.has(was.id)) touched.push(was.nameKey);
			seen = items;
			const hit = rows.filter((r) => touched.includes(r.nameKey));
			if (hit.length === 0) return;
			const by = added?.addedBy;
			notice =
				by && added && hit.some((r) => r.nameKey === added.nameKey)
					? m.list_preview_live_added({ name: firstWord(by.displayName), item: itemLine(added) })
					: m.list_preview_live_changed();
			clearTimeout(flashTimer);
			flashing = hit.map((r) => r.id);
			flashTimer = setTimeout(() => (flashing = []), 1800);
		});
	});

	/** The caption's separator, its spaces kept where markup meets text. */
	const SEP = ' · ';
</script>

<!-- The amounts stand out while the row is ticked, as on the list. -->
{#snippet strong(text: string, on: boolean)}<b
		class="whitespace-nowrap {on ? 'font-semibold text-primary' : 'font-normal'}">{text}</b
	>{/snippet}

<!-- What adding `row` does to the list, `all` the preview's rows with it;
     `short` for the row's caption, which keeps a sum to one line. -->
{#snippet outcome(row: PreviewRow, all: PreviewRow[], short = false)}
	{@const c = mergeCaption(list, row, all)}
	{#if c.kind === 'new' || c.kind === 'own-line'}
		{#if c.add}{@render strong(c.add, row.pick === 'on')}{SEP}{/if}{departmentLabel(
			c.department ?? row.department
		)}
		{#if c.kind === 'own-line'}{SEP}{m.list_preview_own_line({ name: c.other ?? '' })}{/if}
	{:else}
		<Merge class="mb-0.5 inline size-3.5" aria-hidden="true" />
		{#if c.add}
			{@render strong(m.list_preview_plus({ amount: c.add }), row.pick === 'on')}
		{:else}
			{m.list_preview_no_amount()}
		{/if}{SEP}{#if c.kind === 'sum'}
			{@const [head, tail] = cut(
				short
					? m.list_preview_sum_short({ total: MARK })
					: m.list_preview_sum({ have: c.have ?? '', total: MARK })
			)}
			{head}{@render strong(c.total ?? '', row.pick === 'on')}{tail}
		{:else if c.kind === 'reopen'}
			{c.have ? m.list_preview_reopen({ have: c.have }) : m.list_preview_reopen_bare()}
		{:else if c.have}
			{m.list_preview_mixed({ have: c.have })}
		{:else}
			{m.list_preview_on_already()}
		{/if}
	{/if}
{/snippet}

{#snippet captionLine(row: PreviewRow)}
	<span
		data-caption
		class="-mx-1 rounded-word px-1 {flashing.includes(row.id) ? 'motion-safe:animate-flash' : ''}"
	>
		{#if !row.name.trim()}
			<span class="text-destructive">{m.list_preview_nameless_line()}</span>
		{:else}
			{@render outcome(row, rows, true)}
		{/if}
	</span>
	{#if row.note}<span class="block italic">{row.note}</span>{/if}
	<!-- A number the member never wrote, in the editor's warning look, until
	     the member adjusts the row. -->
	{#if row.check && !row.edited}
		<CheckMark center data-check />
	{/if}
{/snippet}

<!-- Under the open edit: what adding the fields as typed does. -->
{#snippet editHint(row: PreviewRow)}
	{@const now = reading?.line === live ? reading : null}
	<p class="min-h-lh text-caption leading-normal text-pretty text-text-muted">
		{#if !live}
			{m.list_preview_edit_nameless()}
		{:else if now?.item}
			{@const typed = { ...row, ...now.item, line: row.line, pick: 'on' as const, valid: true }}
			{@render outcome(
				typed,
				rows.map((r) => (r.id === row.id ? typed : r))
			)}
		{:else if now}
			<span class="text-destructive">{m.list_preview_edit_unread()}</span>
		{/if}
	</p>
{/snippet}

<ReviewFrame backId="list-preview-back" onback={async () => (await commitEdit()) && onback()}>
	<!-- Without the number: the count row says it. -->
	{#snippet lead()}{m.list_preview_hint()}{/snippet}
	{#if notice}<ReviewNotice class="mt-3">{notice}</ReviewNotice>{/if}
	{#if took !== null}
		<div class="mt-3 flex min-w-0 items-center gap-1.5">
			{#if model}<AiModelChip name={model.name} local={model.local} />{/if}
			<AiClock seconds={took} done />
		</div>
	{/if}
	<BulkRow proposals={rows} {counted} />
	<div class="mt-1">
		{#each rows as row (row.id)}
			<ProposalAdd
				bind:pick={row.pick}
				name={row.name || m.list_preview_nameless()}
				edited={row.edited}
				editing={editing === row.id}
				onedit={() => openEdit(row)}
			>
				{#if row.name}<span class={row.pick === 'on' ? 'font-semibold' : ''}>{row.name}</span
					>{:else}<i>{m.list_preview_nameless()}</i>{/if}
				{#snippet caption()}{@render captionLine(row)}{/snippet}
				{#snippet edit(box)}
					{#if !ai && row.line}
						<p class="mb-2.5 pl-6.5 text-caption text-text-muted">
							{m.list_preview_source({ line: lines[row.line - 1]?.trim() ?? '' })}
						</p>
					{/if}
					<ProposalEdit
						fields="ingredient"
						nameLabel={m.refine_edit_item()}
						bind:value={draft}
						original={rowFields(row.original)}
						lead={box}
						nameProblem={row.valid === false && !live
							? app(m.validation_required_why(), m.list_preview_nameless_how())
							: null}
						{ondraft}
						ondone={() => done(row)}
						oncancel={() => (editing = null)}
					>
						{#snippet hint()}{@render editHint(row)}{/snippet}
					</ProposalEdit>
				{/snippet}
			</ProposalAdd>
		{/each}
	</div>
	{#snippet footer()}
		<ReviewFooter
			proposals={counted}
			submitLabel={(n) =>
				list
					? n === 1
						? m.list_preview_add_one()
						: m.list_preview_add({ count: n })
					: n === 1
						? m.list_preview_create_one()
						: m.list_preview_create({ count: n })}
			{busy}
			onsubmit={async () => (await commitEdit()) && onadd()}
			ondiscard={oncancel}
		/>
	{/snippet}
</ReviewFrame>
