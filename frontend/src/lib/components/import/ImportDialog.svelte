<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { session } from '#lib/auth.svelte.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import { importDialog } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { isAdminRole } from '#lib/roles.js';
	import { focusField } from './PasteForm.svelte';

	const admin = $derived(isAdminRole(session.user?.role));

	// The form is a chunk of its own: the dialog sits in the root layout, so
	// whatever it imports statically every page pays for. It loads once the
	// browser is idle after the start, or at once when the dialog is asked
	// for sooner; the dialog opens only with it, so the sheet never opens
	// empty and the field is there to take the focus. A failed load says so,
	// and the next opening tries again.
	let Form = $state<typeof import('./ImportForm.svelte').default | null>(null);
	let loading = false;
	function load() {
		if (Form || loading) return;
		loading = true;
		import('./ImportForm.svelte').then(
			(loaded) => (Form = loaded.default),
			() => {
				loading = false;
				if (importDialog.open) toast.error(m.import_error());
				importDialog.open = false;
			}
		);
	}
	onMount(() => {
		// Safari has no `requestIdleCallback`.
		if ('requestIdleCallback' in window) requestIdleCallback(load);
		else setTimeout(load, 1000);
	});
	$effect(() => {
		if (importDialog.open) untrack(load);
	});
</script>

<ResponsiveDialog
	bind:open={() => importDialog.open && !!Form, (next) => (importDialog.open = next)}
	wide={importDialog.layout === 'scanning' ? 'stage' : importDialog.layout === 'collecting'}
	fill={importDialog.layout === 'scanning'}
	onOpenAutoFocus={importDialog.side === 'text' ? focusField('import-field') : undefined}
>
	{#if Form}<Form ondone={() => (importDialog.open = false)} {admin} />{/if}
</ResponsiveDialog>
