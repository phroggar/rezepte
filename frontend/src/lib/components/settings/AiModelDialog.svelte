<script lang="ts">
	import { untrack } from 'svelte';
	import Copy from '@lucide/svelte/icons/copy';
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import { saveAiModel, type AiKind, type AiModel, type AiModelInput } from '#lib/api/ai.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SaveButton from '#lib/components/ui/SaveButton.svelte';
	import { Save } from '#lib/ui/save.svelte.js';
	import Input from '#lib/components/ui/Input.svelte';
	import SegmentedControl from '#lib/components/ui/SegmentedControl.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { focusNext } from '#lib/validation/focus-next.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { hasCode, serverProblems } from '#lib/validation/server-errors.js';
	import AiTestRow, { type AiTestOutcome } from './AiTestRow.svelte';

	let {
		open = $bindable(false),
		kind,
		title,
		current,
		other,
		onsaved
	}: {
		open?: boolean;
		kind: AiKind;
		title: string;
		current: AiModel;
		/** The other kind's model, whose connection this one can take over. */
		other: AiModel;
		onsaved: () => void;
	} = $props();

	const uid = $props.id();
	const otherKind = $derived<AiKind>(kind === 'text' ? 'image' : 'text');

	let name = $state('');
	let baseUrl = $state('');
	let model = $state('');
	let key = $state('');
	let removeKey = $state(false);
	// 0 follows the address until the owner picks a number.
	let scans = $state(0);
	// Set by taking over the other model: an empty key field then means its key.
	let keyFrom = $state<AiKind | null>(null);
	let result = $state<AiTestOutcome | null>(null);
	const saving = new Save();

	// Refilled from what is stored every time the dialog opens, so a canceled
	// edit never lingers into the next one.
	$effect(() => {
		if (!open) return;
		// Only the opening refills: the stored model read anew behind the
		// open dialog must not take the owner's typing away.
		untrack(() => {
			name = current.name;
			baseUrl = current.baseUrl;
			model = current.model;
			key = '';
			removeKey = false;
			scans = current.scans;
			keyFrom = null;
			v.reset();
			result = null;
			saving.reset();
		});
	});

	// The other model's key comes along only while the address is still the
	// one taken over: typed away from it, the key field means this model's
	// own again. Whether a kept key fits a new address is the service's
	// call (its 422 at `key`).
	const taking = $derived(!!keyFrom && baseUrl.trim() === other.baseUrl);

	/**
	 * Takes over the other model's connection, address and key, the key
	 * following on save; the text model exists to be another model on the
	 * same service. An image model with no model ID yet takes the other's
	 * too, since a text model may read images; the test tells.
	 */
	function takeOver() {
		baseUrl = other.baseUrl;
		if (kind === 'image' && !model.trim()) {
			model = other.model;
			name = other.name;
		}
		key = '';
		removeKey = false;
		scans = other.scans;
		keyFrom = otherKind;
		for (const field of ['baseUrl', 'model', 'name'] as const) v.input(field);
		// The offer goes away under the focus: on to the first required field
		// left empty, else to the key it brought.
		document.getElementById(model.trim() ? ids.key : ids.model)?.focus();
	}

	// Gone once the address is the other's.
	const offer = $derived(!!other.baseUrl && baseUrl.trim() !== other.baseUrl);

	// In the order the form shows them: the jump to the next problem follows it.
	const v = new FormValidation({
		model: () => check(model.trim(), rules.ai.model),
		name: () => check(name.trim(), rules.ai.name),
		baseUrl: () => check(baseUrl.trim(), rules.ai.baseUrl),
		// Only ever set from a save: a test may try a new address without a key.
		key: () => null
	});
	const ids = $derived({
		model: `ai-${kind}-model`,
		name: `ai-${kind}-name`,
		baseUrl: `ai-${kind}-base-url`,
		key: `ai-${kind}-key`
	});
	const keyElsewhere: Problem = {
		kind: 'app',
		severity: 'error',
		why: m.settings_ai_field_key_other_address()
	};
	const urlInvalid: Problem = {
		kind: 'app',
		severity: 'error',
		why: m.settings_ai_field_base_url_invalid()
	};

	/** The fields a test needs: address and model. */
	function fieldsOk(): boolean {
		const open = v.submit();
		return !open.includes('baseUrl') && !open.includes('model');
	}

	function keyPart(): { key?: string; keyFrom?: AiKind } {
		if (!key && taking) return { keyFrom: otherKind };
		// Untouched means "keep": the field is never filled with the stored key.
		return key || removeKey || !current.keySet ? { key } : {};
	}

	function input(): AiModelInput {
		return { name: name.trim(), baseUrl: baseUrl.trim(), model: model.trim(), scans, ...keyPart() };
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!saving.idle || v.submit().length > 0) return;
		try {
			await saving.run(() => saveAiModel(kind, input()));
			onsaved();
			open = false;
		} catch (error) {
			if (isSignedOut(error)) return;
			const refused =
				error instanceof ApiError && error.status === 422
					? serverProblems(
							error.errors,
							(path) =>
								path === 'baseUrl' || path === 'model' || path === 'key' || path === 'name'
									? path
									: null,
							rules.ai,
							{ baseUrl: baseUrl.trim(), model: model.trim(), name: name.trim() }
						)
					: {};
			// A stored key goes only to its own address: the service says so.
			if (hasCode(refused.key, 'required')) refused.key = keyElsewhere;
			if (hasCode(refused.baseUrl, 'not_url')) refused.baseUrl = urlInvalid;
			if (Object.keys(refused).length > 0) v.server(refused);
			else toast.error(m.settings_ai_save_error());
		}
	}
</script>

{#snippet keyState()}
	{#if removeKey}
		{m.settings_ai_field_key_removed()} ·
		<button
			type="button"
			class="relative text-primary underline after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2"
			onclick={() => (removeKey = false)}>{m.settings_ai_field_key_keep()}</button
		>
	{:else}
		{m.settings_ai_field_key_set()} ·
		<button
			type="button"
			class="relative text-primary underline after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2"
			onclick={() => ((removeKey = true), (key = ''), v.input('key'))}
			>{m.settings_ai_field_key_remove()}</button
		>
	{/if}
{/snippet}

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">{title}</Dialog.Title>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.settings_ai_dialog_hint()}
	</Dialog.Description>
	<div class="mt-5 space-y-6">
		<!-- What, then how: the model and the name members see, then the
		     connection it is reached by. Headed like the settings groups. -->
		<div role="group" aria-labelledby="{uid}-model" class="space-y-4">
			<h3
				id="{uid}-model"
				class="flex flex-1 items-center gap-3 text-caption font-semibold text-text-muted"
			>
				{m.settings_ai_line_model()}
				<span aria-hidden="true" class="h-px flex-1 bg-border"></span>
			</h3>
			<!-- Side by side from md, the model ID first: the name defaults to it. -->
			<div class="grid gap-4 md:grid-cols-2">
				<Input
					id="ai-{kind}-model"
					label={m.settings_ai_field_model()}
					autocomplete="off"
					required
					hint={kind === 'text'
						? m.settings_ai_field_model_hint_text()
						: m.settings_ai_field_model_hint_image()}
					rule={rules.ai.model}
					problem={v.problem('model')}
					oninput={() => v.input('model')}
					onblur={() => v.blur('model')}
					bind:value={model}
				/>
				<Input
					id="ai-{kind}-name"
					label="{m.settings_ai_field_name()} · {m.users_field_optional()}"
					autocomplete="off"
					rule={rules.ai.name}
					problem={v.problem('name')}
					oninput={() => v.input('name')}
					onblur={() => v.blur('name')}
					placeholder={model.trim() || undefined}
					hint={m.settings_ai_field_name_hint()}
					bind:value={name}
				/>
			</div>
		</div>
		<div role="group" aria-labelledby="{uid}-connection" class="space-y-4">
			<!-- The offer fills this group, so it heads it: at the end of the
			     line on a computer, as wide as the dialog under it on a phone. -->
			<div class="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
				<h3
					id="{uid}-connection"
					class="flex flex-1 items-center gap-3 text-caption font-semibold text-text-muted"
				>
					{m.settings_ai_group_connection()}
					<span aria-hidden="true" class="h-px flex-1 bg-border"></span>
				</h3>
				{#if offer}
					<Button variant="quiet" size="sm" class="max-md:w-full" onclick={takeOver}>
						<Copy aria-hidden="true" class="size-4" />
						{kind === 'image' ? m.settings_ai_copy_from_text() : m.settings_ai_copy_from_image()}
					</Button>
				{/if}
			</div>
			<!-- Side by side from md, as the model's pair: the dialog is `wide` so its
			     Save stays on a computer's screen without scrolling. -->
			<div class="grid gap-4 md:grid-cols-2">
				<Input
					id="ai-{kind}-base-url"
					inputmode="url"
					label={m.settings_ai_field_base_url()}
					autocomplete="off"
					required
					hint={m.settings_ai_field_base_url_hint()}
					rule={rules.ai.baseUrl}
					problem={v.problem('baseUrl')}
					oninput={() => (v.input('baseUrl'), v.input('key'))}
					onblur={() => v.blur('baseUrl')}
					bind:value={baseUrl}
				/>
				<Input
					id="ai-{kind}-key"
					type="password"
					label="{m.settings_ai_field_key()} · {m.users_field_optional()}"
					autocomplete="new-password"
					aside={current.keySet && !taking ? keyState : undefined}
					hint={taking && other.keySet
						? keyFrom === 'text'
							? m.settings_ai_field_key_hint_from_text()
							: m.settings_ai_field_key_hint_from_image()
						: current.keySet
							? m.settings_ai_field_key_hint()
							: m.settings_ai_field_key_hint_none()}
					problem={v.problem('key')}
					rule={rules.ai.key}
					oninput={() => (v.input('key'), (removeKey = false))}
					bind:value={key}
				/>
			</div>
			<!-- Auto (0) or one up to the schema's most; Auto leaves the number
			     to the service, which picks it by the address. -->
			<div class="space-y-1.5">
				<p class="text-caption font-semibold">{m.settings_ai_field_scans()}</p>
				<SegmentedControl
					label={m.settings_ai_field_scans()}
					fill
					value={String(scans)}
					options={[
						{ value: '0', label: m.settings_ai_scans_auto() },
						...Array.from({ length: rules.ai.scans.maximum ?? 0 }, (_, n) => ({
							value: String(n + 1),
							label: String(n + 1)
						}))
					]}
					onchange={(n) => (scans = Number(n))}
				/>
				<p class="text-caption text-pretty text-text-muted">{m.settings_ai_field_scans_hint()}</p>
			</div>
		</div>
		<!-- Unsaved, the name is the form's own: the model ID stands in, as
		     the name field's placeholder shows. -->
		<div>
			<AiTestRow
				{kind}
				{open}
				config={() =>
					fieldsOk() ? { baseUrl: baseUrl.trim(), model: model.trim(), ...keyPart() } : null}
				name={() => name.trim() || model.trim()}
				bind:result
			/>
		</div>
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="cancel" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<SaveButton type="submit" status={saving.status} />
{/snippet}

<ResponsiveDialog
	bind:open
	onsubmit={save}
	wide
	actions="mt-4 border-t border-border pt-4"
	problems={{ count: v.submitted ? v.open : 0, onnext: () => focusNext(v, ids) }}
	{body}
	{footer}
/>
