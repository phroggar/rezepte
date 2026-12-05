<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { leaveOnClick, leaveTo } from '#lib/history.js';
	import { isSignedOut } from '#lib/api/client.js';
	import { createShoppingList } from '#lib/api/shopping.js';
	import AddItemCard from '#lib/components/shopping/AddItemCard.svelte';
	import ListPanel from '#lib/components/shopping/ListPanel.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import LimitEdge from '#lib/components/ui/LimitEdge.svelte';
	import IconButton from '#lib/components/ui/IconButton.svelte';
	import { handKeyboardTo, holdKeyboard } from '#lib/keyboard.js';
	import { listHref } from '#lib/shopping/href.js';
	import { m } from '#lib/paraglide/messages.js';
	import { refused, refuseOn } from '#lib/shopping/fail.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import { shell } from '#lib/shell.svelte.js';

	// A list before it exists: its page with the name as a field at the top,
	// where no on-screen keyboard reaches. Only "Create" makes the list;
	// leaving any other way leaves nothing behind.
	let name = $state('');
	let saving = $state(false);
	let field: HTMLInputElement | undefined = $state();
	const rule = rules.shopping.listName;
	const v = new FormValidation({ name: () => check(name, rule) });
	const problem = $derived(v.problem('name'));

	onMount(() => field && handKeyboardTo(field));

	// The draft is the new list: the bar offers no other one.
	$effect(() => {
		shell.breadcrumb = m.list_breadcrumb({ lists: m.lists_title(), name: m.lists_new() });
		shell.actions = noActions;
		return () => {
			shell.breadcrumb = undefined;
			shell.actions = undefined;
		};
	});

	async function create(event: SubmitEvent) {
		event.preventDefault();
		// Over the limit Enter only points at the bubble.
		if (v.submit().length > 0 || saving) return;
		const trimmed = name.trim();
		// Inside the tap: the list's "What do you need?" takes the keyboard over.
		holdKeyboard();
		saving = true;
		try {
			const list = await createShoppingList(trimmed);
			await goto(listHref(list.id), { replace: true, state: { created: true } });
		} catch (error) {
			if (field) handKeyboardTo(field);
			if (
				isSignedOut(error) ||
				refused(
					error,
					refuseOn(v, 'name', 'name', rule, () => name)
				)
			)
				return;
			toast.error(m.lists_create_error());
		} finally {
			saving = false;
		}
	}

	function cancelOnEscape(event: KeyboardEvent) {
		if (event.key === 'Escape') void leaveTo(resolve('/lists'));
	}
</script>

{#snippet noActions()}{/snippet}

<svelte:head><title>{m.lists_new()} · {m.app_name()}</title></svelte:head>

<div class="pt-6 pb-8 md:pt-4">
	<h1 class="sr-only">{m.lists_new()}</h1>
	<!-- The list page's header: phone, close and "Create" above the name; desktop, both beside it. -->
	<form onsubmit={create} class="mb-4">
		<header class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4">
			<IconButton
				href={resolve('/lists')}
				onclick={leaveOnClick(resolve('/lists'))}
				label={m.common_cancel()}
				class="justify-self-start md:hidden"
			>
				<X class="size-5" aria-hidden="true" />
			</IconButton>
			<div class="col-span-2 row-start-2 mt-5 min-w-0 md:col-span-1 md:row-start-1 md:mt-0">
				<!-- The line runs on the underline; the count hangs below it. -->
				<div
					class="relative"
					data-limit-box
					style:--limit-radius="0px"
					style:--limit-ring="var(--color-background)"
				>
					<input
						id="list-new-name"
						bind:this={field}
						bind:value={name}
						oninput={() => v.input('name')}
						aria-invalid={problem?.severity === 'error' ? 'true' : undefined}
						aria-describedby={problem ? 'list-new-name-error' : undefined}
						onkeydown={cancelOnEscape}
						aria-label={m.lists_new_name_label()}
						placeholder={m.lists_new_name_placeholder()}
						autocomplete="off"
						enterkeyhint="done"
						class="block w-full min-w-0 border-b-2 {problem?.severity === 'error'
							? 'border-destructive'
							: 'border-border focus:border-primary'} bg-transparent pb-2.5 font-display text-display-md font-medium text-text transition-colors outline-none placeholder:text-text-muted md:text-display-lg"
					/>
					<LimitEdge value={name} {rule} id="list-new-name" />
				</div>
				{#if problem}
					<div class="pt-2">
						<FieldBubble id="list-new-name-error" {problem} />
					</div>
				{/if}
			</div>
			<div class="col-start-2 row-start-1 flex items-center gap-2 md:mb-1">
				<Button
					variant="cancel"
					href={resolve('/lists')}
					onclick={leaveOnClick(resolve('/lists'))}
					class="max-md:hidden"
				>
					<X class="size-4" aria-hidden="true" />
					{m.common_cancel()}
				</Button>
				<Button type="submit" busy={saving} disabled={!name.trim()} label={m.lists_new_create()}>
					<Check class="size-4" aria-hidden="true" />
					<span class="md:hidden">{m.lists_new_create_short()}</span>
					<span class="max-md:hidden">{m.lists_new_create()}</span>
				</Button>
			</div>
		</header>
	</form>

	<!-- What the list will be, waiting until it exists. -->
	<div inert class="opacity-40">
		<AddItemCard onadd={async () => false} />
		<ListPanel open={0} done={0} empty />
	</div>
</div>
