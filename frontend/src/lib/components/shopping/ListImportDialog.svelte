<script lang="ts">
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { slide } from 'svelte/transition';
	import { ApiError } from '#lib/api/client.js';
	import {
		checkListText,
		importIntoShoppingList,
		importShoppingList,
		pastedLine,
		type ShoppingList
	} from '#lib/api/shopping.js';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Clock from '@lucide/svelte/icons/clock';
	import { tick, untrack } from 'svelte';
	import { TOGGLE } from '#lib/components/editor/link-list.js';
	import { AiText } from '#lib/components/import/ai-text.svelte.js';
	import PasteForm, { focusField } from '#lib/components/import/PasteForm.svelte';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { session } from '#lib/auth.svelte.js';
	import { AiModels } from '#lib/scan/models.svelte.js';
	import { modelFor } from '#lib/scan/pages.svelte.js';
	import { addedIds } from '#lib/shopping/added.js';
	import { failList, refusalAt } from '#lib/shopping/fail.js';
	import {
		aiReadings,
		hasCode,
		parseServerError,
		refusedWith
	} from '#lib/validation/server-errors.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';

	// One dialog for both ways text reaches a list: a new list from the
	// overview, or more items for the open list from its menu.
	let {
		open = $bindable(false),
		mode,
		ondone
	}: {
		open?: boolean;
		mode: { kind: 'new' } | { kind: 'add'; list: ShoppingList };
		/** The list as the server answered, and the ids of the items this paste added. */
		ondone: (list: ShoppingList, addedIds: string[]) => void;
	} = $props();

	const DURATION = $derived(prefersReducedMotion.current ? 0 : 180);

	let text = $state('');
	let name = $state('');
	// The name is an override: the paste's "List:" line or the default name
	// fits most lists, so its field waits behind a toggle, and a name left in
	// it after closing the toggle again does not count.
	let naming = $state(false);
	async function openNaming() {
		naming = !naming;
		if (!naming) return;
		await tick();
		document.getElementById('list-import-name')?.focus();
	}
	let sending = $state(false);
	/** The model is writing as much as it can at once (`rate_limited`): calm, the text stays. */
	let full = $state(false);

	// The owner's models, read once the dialog first opens: with one, the
	// switch offers the AI, as on the recipe import's text side. A failed
	// read leaves the import as it was, and the next opening reads again.
	const models = new AiModels();
	$effect(() => {
		if (open) untrack(() => models.want(true));
	});
	const ai = new AiText({
		model: () => (models.ai ? modelFor(models.ai, 'text') : null),
		text: () => text,
		judge: () => !check(text, pasteRule),
		check: checkListText
	});
	// The text's rule is the endpoint's it goes to: the paste's, or the AI's.
	const pasteRule = $derived(mode.kind === 'add' ? rules.shopping.pasteInto : rules.shopping.paste);
	const textRule = $derived(
		ai.on ? (mode.kind === 'add' ? rules.shopping.writeInto : rules.shopping.write) : pasteRule
	);
	/** The service's refusal of a paste or a name, with the value it refused: a change clears it. */
	let refusal = $state<{
		text: string;
		name: string;
		on: 'text' | 'name';
		problem: Problem;
	} | null>(null);
	const textProblem = $derived(
		refusal?.on === 'text' && refusal.text === text ? refusal.problem : null
	);
	const nameProblem = $derived(
		refusal?.on === 'name' && refusal.name === name ? refusal.problem : null
	);

	// Closed, it forgets the paste, as the recipe import does: the new-list
	// one lives in the layout for the whole visit. An answer still on its
	// way (a model writes for a while) then belongs to no opening: it must
	// neither open a list unasked nor show its error in the next one. The
	// request is aborted too, so the service writes and creates nothing.
	let sent = 0;
	let request: AbortController | undefined;
	$effect(() => {
		if (open) return;
		sent++;
		request?.abort();
		sending = false;
		text = '';
		name = '';
		naming = false;
		refusal = null;
		full = false;
	});

	const app = (why: string, how: string): Problem => ({ kind: 'app', severity: 'error', why, how });

	/** The service refuses a paste with a code at `body.text`; the catalog words it. */
	function refused(
		err: unknown,
		written: boolean
	): Pick<NonNullable<typeof refusal>, 'on' | 'problem'> | null {
		if (!(err instanceof ApiError)) return null;
		// The model did not answer, by the service's code; a proxy that gave
		// up on a slow model answers 504 with none.
		if (written && (refusedWith(err, 'unreachable') || err.status === 504))
			return {
				on: 'text',
				problem: app(m.list_import_ai_failed_why(), m.list_import_ai_failed_how())
			};
		// The model's own failure (refused, timed out, cut off), in its words.
		const model = written && err.errors.find((e) => Object.hasOwn(aiReadings, e.code));
		const said = model ? parseServerError(model).problem : null;
		if (said) return { on: 'text', problem: said };
		if (err.status !== 422) return null;
		const first = err.errors[0];
		if (hasCode(first, 'too_many'))
			return {
				on: 'text',
				problem: app(m.list_import_too_many_why(), m.list_import_too_many_how())
			};
		if (hasCode(first, 'no_items'))
			return {
				on: 'text',
				problem: app(
					m.list_import_no_items_why(),
					written ? m.list_import_ai_no_items_how() : m.list_import_no_items_how()
				)
			};
		if (hasCode(first, 'line_too_long'))
			return {
				on: 'text',
				problem: app(
					m.list_import_line_too_long_why({ line: pastedLine(first.line ?? 1, text) }),
					m.list_import_line_too_long_how()
				)
			};
		// The schema's own limits, as every field shows them.
		const long = refusalAt(err, 'text', textRule, text);
		if (long) return { on: 'text', problem: { ...long, how: m.list_import_too_long_how() } };
		const named = refusalAt(err, 'name', rules.shopping.pasteName, name);
		return named && { on: 'name', problem: named };
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		// Over a limit the field says so already; nothing is sent.
		const over = check(text, textRule) || (naming && check(name, rules.shopping.pasteName));
		if (!text.trim() || sending || over) return;
		sending = true;
		refusal = null;
		full = false;
		// Before the await: a live refetch must not hide what the import added.
		const before = mode.kind === 'add' ? { ...mode.list, items: [...mode.list.items] } : null;
		// With the switch on the owner's model writes the text as a list
		// first; the service reads its answer as it reads a paste.
		const written = ai.on;
		const mine = ++sent;
		request = new AbortController();
		try {
			const list =
				mode.kind === 'add'
					? await importIntoShoppingList(mode.list.id, text, written, request.signal)
					: await importShoppingList(
							text,
							(naming && name.trim()) || undefined,
							m.list_import_default_name(),
							written,
							request.signal
						);
			if (mine !== sent) return;
			open = false;
			ondone(list, before ? addedIds(before, list, session.user?.id) : []);
		} catch (err) {
			if (mine !== sent) return;
			if (written && refusedWith(err, 'rate_limited')) {
				full = true;
				return;
			}
			const found = refused(err, written);
			if (found) {
				refusal = { ...found, text, name };
				// In the phone's sheet a long paste pushes the bubble out of sight.
				await tick();
				document
					.getElementById(
						found.on === 'text' ? 'list-import-field-error' : 'list-import-name-error'
					)
					?.scrollIntoView({ block: 'nearest' });
			} else failList(err, mode.kind === 'add' ? m.list_action_error() : m.lists_create_error());
		} finally {
			if (mine === sent) sending = false;
		}
	}
</script>

<ResponsiveDialog bind:open onOpenAutoFocus={focusField('list-import-field')}>
	<PasteForm
		bind:value={text}
		onsubmit={submit}
		title={mode.kind === 'add'
			? m.list_add_text_title({ name: mode.list.name })
			: m.list_import_title()}
		lead={mode.kind === 'add' ? m.list_add_text_lead() : m.list_import_lead()}
		error={null}
		rule={textRule}
		problem={textProblem}
		copy={{ tooLong: m.list_import_too_long_how() }}
		fieldId="list-import-field"
		fieldLabel={m.list_import_field_label()}
		placeholder={mode.kind === 'add' ? m.list_add_text_example() : m.list_import_example()}
		rows={5}
		disabled={sending}
		cancelLabel={m.common_cancel()}
		oncancel={() => (open = false)}
		submitLabel={mode.kind === 'add' ? m.list_add_text_submit() : m.import_submit()}
		canSubmit={!!text.trim() && !sending}
		busy={sending}
		kind="list"
		{ai}
	>
		{#snippet children(field, row, help)}
			{@render field()}
			{#if full}
				<!-- Calm, not an error, as the scan's full model: nothing failed. -->
				<div
					role="status"
					data-list-busy
					class="mt-3 flex items-center gap-3 rounded-md bg-accent px-3 py-2.5 text-body-sm text-accent-foreground"
				>
					<Clock class="size-4 shrink-0" aria-hidden="true" />
					<p class="min-w-0 flex-1">{m.list_import_ai_busy()}</p>
				</div>
			{/if}
			{#if mode.kind === 'new'}
				<div class="mt-2 flex justify-end">
					<button
						type="button"
						aria-expanded={naming}
						aria-controls="list-import-naming"
						onclick={openNaming}
						class={TOGGLE}
					>
						{m.list_import_name_toggle()}
						<ChevronDown
							class="size-3.5 transition-transform motion-reduce:transition-none {naming
								? 'rotate-180'
								: ''}"
							aria-hidden="true"
						/>
					</button>
				</div>
				{#if naming}
					<div
						id="list-import-naming"
						transition:slide={{ duration: DURATION, easing: cubicOut }}
						class="pt-1"
					>
						<Input
							id="list-import-name"
							label={m.list_import_name_label()}
							autocomplete="off"
							rule={rules.shopping.pasteName}
							problem={nameProblem}
							bind:value={name}
						/>
					</div>
				{/if}
			{/if}
			<div class="mt-4">{@render help()}</div>
			{@render row()}
		{/snippet}
	</PasteForm>
</ResponsiveDialog>
