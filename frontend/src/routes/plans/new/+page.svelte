<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { getLocalTimeZone, today as todayIn } from '@internationalized/date';
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { leaveOnClick, leaveTo } from '#lib/history.js';
	import { isSignedOut } from '#lib/api/client.js';
	import { createPlan, type MealPlan } from '#lib/api/mealplan.js';
	import WeekView from '#lib/components/mealplan/WeekView.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import LimitEdge from '#lib/components/ui/LimitEdge.svelte';
	import IconButton from '#lib/components/ui/IconButton.svelte';
	import { handKeyboardTo } from '#lib/keyboard.js';
	import { PlanState } from '#lib/mealplan/plan-state.svelte.js';
	import { mondayOf, weekDays } from '#lib/mealplan/week.js';
	import { m } from '#lib/paraglide/messages.js';
	import { refused, refuseOn } from '#lib/shopping/fail.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import { rememberPlan, shell } from '#lib/shell.svelte.js';
	import { planHref } from '#lib/mealplan/href.js';

	// A plan before it exists, as /lists/new is a list: the name as a field
	// at the top, the empty week it will be dimmed below. Only "Create" makes
	// the plan; leaving any other way leaves nothing behind.
	let name = $state('');
	let saving = $state(false);
	let field: HTMLInputElement | undefined = $state();
	const rule = rules.plan.name;
	const v = new FormValidation({ name: () => check(name, rule) });
	const problem = $derived(v.problem('name'));

	const today = todayIn(getLocalTimeZone()).toString();
	const days = weekDays(mondayOf(today));
	const range = { from: days[0], to: days[6] };
	// What the week will look like: nothing planned yet. Never sent anywhere.
	const preview = new PlanState(
		{
			id: '',
			name: null,
			personal: false,
			revision: 0,
			owner: { id: '', displayName: '', color: 'amber', avatarId: null },
			members: [],
			pending: [],
			...range,
			entries: [],
			hasEntries: false,
			unlisted: 0,
			lists: []
		} satisfies MealPlan,
		() => {}
	);

	onMount(() => field && handKeyboardTo(field));

	// The draft is the new plan: the bar offers nothing else to make.
	$effect(() => {
		shell.actions = noActions;
		return () => (shell.actions = undefined);
	});

	async function create(event: SubmitEvent) {
		event.preventDefault();
		// Over the limit Enter only points at the bubble.
		if (v.submit().length > 0 || saving) return;
		const trimmed = name.trim();
		saving = true;
		try {
			const plan = await createPlan(trimmed, range);
			rememberPlan(plan.id);
			// Back from the new plan goes where "New plan" was picked, not to the draft.
			await goto(planHref(plan.id), {
				replace: true,
				state: { created: true }
			});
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
			toast.error(m.plan_create_error());
		} finally {
			saving = false;
		}
	}

	function cancelOnEscape(event: KeyboardEvent) {
		if (event.key === 'Escape') void leaveTo(resolve('/plans'));
	}
</script>

{#snippet noActions()}{/snippet}

<svelte:head><title>{m.plan_new()} · {m.app_name()}</title></svelte:head>

<div class="pt-6 pb-8 md:pt-4">
	<h1 class="sr-only">{m.plan_new()}</h1>
	<!-- As the list draft: phone, close and "Create" above the name; desktop, both beside it. -->
	<form onsubmit={create} class="mb-6">
		<header class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4">
			<IconButton
				href={resolve('/plans')}
				onclick={leaveOnClick(resolve('/plans'))}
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
						id="plan-new-name"
						bind:this={field}
						bind:value={name}
						oninput={() => v.input('name')}
						aria-invalid={problem?.severity === 'error' ? 'true' : undefined}
						aria-describedby={problem ? 'plan-new-name-error' : undefined}
						onkeydown={cancelOnEscape}
						aria-label={m.plan_name_label()}
						placeholder={m.plan_new_name_placeholder()}
						autocomplete="off"
						enterkeyhint="done"
						class="block w-full min-w-0 border-b-2 {problem?.severity === 'error'
							? 'border-destructive'
							: 'border-border focus:border-primary'} bg-transparent pb-2.5 font-display text-display-md font-medium text-text transition-colors outline-none placeholder:text-text-muted md:text-display-lg"
					/>
					<LimitEdge value={name} {rule} id="plan-new-name" />
				</div>
				{#if problem}
					<div class="pt-2">
						<FieldBubble id="plan-new-name-error" {problem} />
					</div>
				{/if}
			</div>
			<div class="col-start-2 row-start-1 flex items-center gap-2 md:mb-1">
				<Button
					variant="secondary"
					href={resolve('/plans')}
					onclick={leaveOnClick(resolve('/plans'))}
					class="max-md:hidden"
				>
					<X class="size-4" aria-hidden="true" />
					{m.common_cancel()}
				</Button>
				<Button type="submit" busy={saving} disabled={!name.trim()} label={m.plan_new_create()}>
					<Check class="size-4" aria-hidden="true" />
					<span class="md:hidden">{m.plan_new_create_short()}</span>
					<span class="max-md:hidden">{m.plan_new_create()}</span>
				</Button>
			</div>
		</header>
	</form>

	<!-- What the plan will be, waiting until it exists. -->
	<div inert class="opacity-40">
		<WeekView week={preview} {today} monday={days[0]} start={days[0]} onadd={() => {}} />
	</div>
</div>
