<script lang="ts">
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { servingsValid, type RecipeForm } from '#lib/recipe/form.js';
	import TagInput from './TagInput.svelte';
	import TagSuggestions from './TagSuggestions.svelte';

	let {
		form = $bindable(),
		problem,
		changed = () => false,
		suggestedTags = $bindable([])
	}: {
		form: RecipeForm;
		/** What the form shows on a field now, by its key (`FormValidation.problem`). */
		problem: (key: string) => Problem | null;
		/** Whether a field differs from the saved recipe, by its key (`changedFields`). */
		changed?: (key: string) => boolean;
		/** An import's keywords that would be new tags; empty otherwise. */
		suggestedTags?: string[];
	} = $props();

	const descriptionCopy = $derived({
		tooLong: m.editor_description_how({
			max: (rules.recipe.description.maxLength ?? 0).toLocaleString(getLocale())
		})
	});

	// The number row draws its bubbles itself (see the row below). `order`
	// lays fields and bubbles out per width: on two columns a bubble of the
	// first line comes before the cook time's line.
	const numbers = $derived([
		{
			key: 'servings',
			label: m.recipe_servings(),
			order: 'order-1',
			bubble: 'order-3 @min-[23rem]:order-4'
		},
		{
			key: 'prepMinutes',
			label: m.recipe_prep_time(),
			order: 'order-2',
			bubble: 'order-4 @min-[23rem]:order-5'
		},
		{
			key: 'cookMinutes',
			label: m.recipe_cook_time(),
			order: 'order-5 @min-[23rem]:order-3',
			bubble: 'order-6'
		}
	]);
	// The first tag the form has a problem with, named in its bubble.
	const tagProblem = $derived.by(() => {
		const list = problem('tags');
		if (list) return { problem: list, name: undefined };
		for (const [i, tag] of form.tags.entries()) {
			const p = problem(`tag:${i}`);
			if (p) return { problem: p, name: tag };
		}
		return null;
	});
</script>

<div class="space-y-3.5">
	<Input
		id="editor-title"
		label={m.editor_field_title()}
		bind:value={form.title}
		problem={problem('title')}
		changed={changed('title')}
		rule={rules.recipe.title}
		required
		data-error-key="title"
		enterkeyhint="next"
	/>

	<Textarea
		id="editor-description"
		label={m.editor_field_description()}
		bind:value={form.description}
		problem={problem('description')}
		changed={changed('description')}
		copy={descriptionCopy}
		rule={rules.recipe.description}
		data-error-key="description"
		rows={3}
		placeholder={m.editor_description_placeholder()}
	/>

	<!--
		The source gets its own full-width line, under the description and
		above the numbers. A URL is the longest value this form takes, and as
		one of four columns it had about a quarter of the card to show it in -
		too little to tell two recipes from the same site apart. Length is what
		decides the line here, not the field's kind: the three numbers are two
		digits each and share a row happily.
	-->
	<!-- The name reads as the end of the credit line the recipe page prints,
	     so the field starts that sentence for the author: whoever sees
	     "Adapted from" in front of the cursor writes "Grandma's cookbook",
	     not "From Grandma's cookbook". -->
	<Input
		id="editor-sourceName"
		label={m.recipe_source()}
		bind:value={form.sourceName}
		problem={problem('sourceName')}
		changed={changed('sourceName')}
		prefix={m.recipe_source_prefix()}
		placeholder={m.editor_source_name_placeholder()}
		hint={m.editor_source_name_hint()}
		rule={rules.recipe.sourceName}
		autocomplete="off"
		data-error-key="sourceName"
		enterkeyhint="next"
	/>

	<Input
		id="editor-sourceUrl"
		label={m.editor_source_link()}
		bind:value={form.sourceUrl}
		problem={problem('sourceUrl')}
		changed={changed('sourceUrl')}
		rule={rules.recipe.sourceUrl}
		data-error-key="sourceUrl"
		enterkeyhint="next"
		type="url"
		inputmode="url"
		placeholder={m.editor_source_placeholder()}
	/>

	<!-- A container query, not a viewport one: the card's width decides.
	     Three columns once each minutes field shows five digits whole beside
	     its "Min" (23rem a row), otherwise servings and prep share a line and
	     cook time takes its own. Each bubble spans the row under its
	     field's line, at every width the same: it names the field, the row
	     being one of several, and its arrow points at the field's column
	     (`--number-arrow`, below). A bubble in one cell was a column of
	     short lines. -->
	<div class="numbers @container">
		<div class="grid grid-cols-2 gap-3 @min-[23rem]:grid-cols-3">
			<!-- Deliberately `type="text"`: `bind:value` on a number input hands
			     back a number (or null), and every form field here is a string the
			     validation parses itself. `validate` enforces the 1-99 range. -->
			<div class={numbers[0].order}>
				<Input
					id="editor-servings"
					label={m.recipe_servings()}
					bind:value={form.servings}
					problem={problem('servings')}
					changed={changed('servings')}
					bubble={false}
					required
					satisfied={servingsValid(form.servings)}
					data-error-key="servings"
					type="text"
					inputmode="numeric"
				/>
			</div>
			<div class={numbers[1].order}>
				<Input
					id="editor-prepMinutes"
					label={m.recipe_prep_time()}
					bind:value={form.prepMinutes}
					problem={problem('prepMinutes')}
					changed={changed('prepMinutes')}
					bubble={false}
					data-error-key="prepMinutes"
					suffix={m.editor_minutes_suffix()}
					type="text"
					inputmode="numeric"
				/>
			</div>
			<div class={numbers[2].order}>
				<Input
					id="editor-cookMinutes"
					label={m.recipe_cook_time()}
					bind:value={form.cookMinutes}
					problem={problem('cookMinutes')}
					changed={changed('cookMinutes')}
					bubble={false}
					data-error-key="cookMinutes"
					suffix={m.editor_minutes_suffix()}
					type="text"
					inputmode="numeric"
				/>
			</div>
			{#each numbers as field, i (field.key)}
				{@const shown = problem(field.key)}
				{#if shown}
					<div data-number={i} class="col-span-full {field.bubble}">
						<FieldBubble
							id="editor-{field.key}-error"
							problem={shown}
							name={field.label}
							arrow="var(--number-arrow)"
						/>
					</div>
				{/if}
			{/each}
		</div>
	</div>

	<div>
		<TagInput
			bind:tags={form.tags}
			problem={tagProblem?.problem ?? null}
			problemName={tagProblem?.name}
			changed={changed('tags')}
		/>
		<TagSuggestions bind:tags={form.tags} bind:suggestions={suggestedTags} />
	</div>
</div>

<style>
	/* Where a number's bubble points: the start of its field's column in
	   the container's width (gap 0.75rem), plus the usual 22px. */
	.numbers [data-number] {
		--number-arrow: 22px;
	}

	.numbers [data-number='1'] {
		--number-arrow: calc((100cqw - 0.75rem) / 2 + 0.75rem + 22px);
	}

	@container (width >= 23rem) {
		.numbers [data-number='1'] {
			--number-arrow: calc((100cqw - 1.5rem) / 3 + 0.75rem + 22px);
		}

		.numbers [data-number='2'] {
			--number-arrow: calc((100cqw - 1.5rem) / 3 * 2 + 1.5rem + 22px);
		}
	}
</style>
