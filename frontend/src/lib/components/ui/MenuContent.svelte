<script lang="ts">
	import { DropdownMenu } from 'bits-ui';

	let {
		class: className = '',
		children,
		...rest
	}: Omit<DropdownMenu.ContentProps, 'class'> & {
		/** Width and anything else the menu adds to the shared chrome. */
		class?: string;
	} = $props();
</script>

<!--
	Every ⋯ menu's card, portaled. `z-50`, the dialogs' and the lightbox's
	layer: Bits UI copies the content's computed z-index onto its floating
	wrapper, which is `auto` without one and loses to the sticky bar's `z-40`,
	whose backdrop blur then smears the menu's top edge. The page keeps
	scrolling under it.
-->
<DropdownMenu.Portal>
	<DropdownMenu.Content
		preventScroll={false}
		{...rest}
		class="z-50 rounded-2xl border border-popover-border bg-popover p-2 shadow-dialog {className}"
	>
		{@render children?.()}
	</DropdownMenu.Content>
</DropdownMenu.Portal>
