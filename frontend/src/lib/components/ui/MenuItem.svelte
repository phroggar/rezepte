<script lang="ts">
	import { DropdownMenu } from 'bits-ui';

	let {
		variant = 'default',
		class: className = 'h-10 gap-2',
		children,
		...rest
	}: Omit<DropdownMenu.ItemProps, 'class'> & {
		/** `destructive` for the one item that deletes or leaves, set apart below a separator. */
		variant?: 'default' | 'primary' | 'destructive';
		/** Height and gap: `h-10 gap-2` unless given, so a caller never fights them. */
		class?: string;
	} = $props();

	const tone = {
		default: 'text-text data-highlighted:bg-popover-highlight',
		primary: 'text-primary data-highlighted:bg-popover-highlight',
		destructive: 'text-destructive data-highlighted:bg-destructive-soft'
	};
</script>

<!-- A row of a ⋯ menu. The highlight follows the pointer and the arrow keys alike. -->
<DropdownMenu.Item
	{...rest}
	class="flex items-center rounded-sm px-3 text-body-sm transition outline-none {tone[
		variant
	]} {className}"
>
	{@render children?.()}
</DropdownMenu.Item>
