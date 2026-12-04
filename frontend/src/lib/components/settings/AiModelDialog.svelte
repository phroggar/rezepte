<script lang="ts">
	import DialogActions from '#lib/components/ui/DialogActions.svelte';
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import { saveAiModel, type AiKind, type AiModel, type AiModelInput } from '#lib/api/ai.js';
	import BaseDialog from '#lib/components/ui/BaseDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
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
		onsaved
	}: {
		open?: boolean;
		kind: AiKind;
		title: string;
		current: AiModel;
		onsaved: () => void;
	} = $props();

	let name = $state('');
	let baseUrl = $state('');
	let model = $state('');
	let key = $state('');
	let removeKey = $state(false);
	let result = $state<AiTestOutcome | null>(null);
	let saving = $state(false);

	// Refilled from what is stored every time the dialog opens, so a canceled
	// edit never lingers into the next one.
	$effect(() => {
		if (!open) return;
		name = current.name;
		baseUrl = current.baseUrl;
		model = current.model;
		key = '';
		removeKey = false;
		v.reset();
		result = null;
	});

	// The server's own normalization, so "…/v1/" is the stored "…/v1".
	const normalized = (url: string) =>
		url
			.trim()
			.replace(/\/+$/, '')
			.replace(/\/chat\/completions$/, '')
			.replace(/\/+$/, '');

	// The stored key belongs to the stored address: a new address needs its
	// own key, or none.
	const keyBelongsElsewhere = $derived(
		current.keySet && !key && !removeKey && normalized(baseUrl) !== current.baseUrl
	);

	const v = new FormValidation({
		baseUrl: () => check(baseUrl.trim(), rules.ai.baseUrl),
		model: () => check(model.trim(), rules.ai.model),
		// Only ever set from a save: a test may try a new address without a key.
		key: () => null,
		name: () => check(name.trim(), rules.ai.name)
	});
	const ids = $derived({
		baseUrl: `ai-${kind}-base-url`,
		model: `ai-${kind}-model`,
		key: `ai-${kind}-key`,
		name: `ai-${kind}-name`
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

	function keyPart(): { key?: string } {
		// Untouched means "keep": the field is never filled with the stored key.
		return key || removeKey || !current.keySet ? { key } : {};
	}

	function input(): AiModelInput {
		return { name: name.trim(), baseUrl: baseUrl.trim(), model: model.trim(), ...keyPart() };
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (saving || v.submit().length > 0) return;
		if (keyBelongsElsewhere) {
			v.server({ key: keyElsewhere });
			return;
		}
		saving = true;
		try {
			await saveAiModel(kind, input());
			onsaved();
			toast.success(m.settings_ai_saved({ model: title }));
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
			// The server's own key guard, should the dialog's check have missed a case.
			if (hasCode(refused.key, 'required')) refused.key = keyElsewhere;
			if (hasCode(refused.baseUrl, 'not_url')) refused.baseUrl = urlInvalid;
			if (Object.keys(refused).length > 0) v.server(refused);
			else toast.error(m.settings_ai_save_error());
		} finally {
			saving = false;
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

<BaseDialog bind:open>
	<Dialog.Title class="font-display text-heading font-medium">{title}</Dialog.Title>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.settings_ai_dialog_hint()}
	</Dialog.Description>
	<form onsubmit={save} class="mt-5 space-y-4">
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
			id="ai-{kind}-key"
			type="password"
			label={m.settings_ai_field_key()}
			autocomplete="new-password"
			aside={current.keySet ? keyState : undefined}
			hint={current.keySet ? m.settings_ai_field_key_hint() : m.settings_ai_field_key_hint_none()}
			rule={rules.ai.key}
			problem={v.problem('key')}
			oninput={() => (v.input('key'), (removeKey = false))}
			bind:value={key}
		/>
		<Input
			id="ai-{kind}-name"
			label={m.settings_ai_field_name()}
			autocomplete="off"
			rule={rules.ai.name}
			problem={v.problem('name')}
			oninput={() => v.input('name')}
			onblur={() => v.blur('name')}
			placeholder={model.trim() || undefined}
			hint={m.settings_ai_field_name_hint()}
			bind:value={name}
		/>
		<div class="pt-2">
			<AiTestRow
				{kind}
				{open}
				config={() =>
					fieldsOk() ? { baseUrl: baseUrl.trim(), model: model.trim(), ...keyPart() } : null}
				name={() => name}
				bind:result
			/>
		</div>
		<DialogActions
			class="border-t border-border pt-4"
			problems={{ count: v.submitted ? v.open : 0, onnext: () => focusNext(v, ids) }}
		>
			<Button variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
			<Button type="submit" busy={saving}>{m.common_save()}</Button>
		</DialogActions>
	</form>
</BaseDialog>
