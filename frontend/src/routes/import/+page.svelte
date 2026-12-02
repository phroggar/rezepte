<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { isSignedOut } from '#lib/api/client.js';
	import { listScans } from '#lib/api/scan.js';
	import { openImport, openScan } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { sharedInput } from '#lib/recipe/import-input.js';

	// The target of the manifest's share_target and the "Import" shortcut: the
	// overview takes this entry's place, so Back and a reload do not import
	// again, and the dialog opens over it only once that has settled, with the
	// shared link in its field.
	// `?scan=<id>`, a finished scan's push, opens the scan screen on that job,
	// as the capsule does.
	onMount(async () => {
		const scan = page.url.searchParams.get('scan');
		const shared = sharedInput(page.url.searchParams);
		const jobs = scan ? listScans().catch((error: unknown) => error) : undefined;
		await goto(resolve('/'), { replace: true });
		if (jobs === undefined) return openImport(shared);
		const list = await jobs;
		if (!Array.isArray(list)) {
			// 401 already redirects to the login page (see #lib/api/client).
			if (!isSignedOut(list)) toast.error(m.import_error());
			return;
		}
		const job = list.find((j) => j.id === scan);
		if (job) openScan(job);
		else toast(m.scan_capsule_gone());
	});
</script>
