<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { beforeNavigate, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { resolvePath } from '#lib/paths.js';
	import type { Path, ResolvedPathname } from '$app/types';
	import Focus from '@lucide/svelte/icons/focus';
	import ListPlus from '@lucide/svelte/icons/list-plus';
	import AiHints from '#lib/components/scan/AiHints.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import ProblemBar from '#lib/components/ui/ProblemBar.svelte';
	import SectionCard from '#lib/components/ui/SectionCard.svelte';
	import ErrorDot from '#lib/components/ui/ErrorDot.svelte';
	import { toast } from 'svelte-sonner';
	import { ApiError } from '#lib/api/client.js';
	import { MAX_IMAGES, type EditPolicy, type Recipe, type RecipeInput } from '#lib/api/recipes.js';
	import { session } from '#lib/auth.svelte.js';
	import ContentsSheet from '#lib/components/nav/ContentsSheet.svelte';
	import type { ContentsEntry } from '#lib/components/nav/contents.js';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import RequiredMark from '#lib/components/ui/RequiredMark.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		anchorId,
		applyReview,
		applyServerErrors,
		errorAnchors,
		fieldsOf,
		fromRecipe,
		isBlank,
		isDirty,
		minutesOrNull,
		newId,
		photoErrors,
		sectionsWithErrors,
		toInput,
		validate
	} from '#lib/recipe/form.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { reveal } from '#lib/validation/reveal.js';
	import { refusalOr } from '#lib/recipe/access.js';
	import { photoIds, type PhotoTile, type QueuedPhoto } from '#lib/recipe/step-photos.js';
	import { applyDndAriaStrings } from '#lib/recipe/dnd.js';
	import { takeDraft, type ImportedDraft } from '#lib/recipe/draft.js';
	import { currentSection, isAtBottom, nextBand, stillPinned } from '#lib/recipe/section-spy.js';
	import { shell } from '#lib/shell.svelte.js';
	import { Save } from '#lib/ui/save.svelte.js';
	import { leaveTo } from '#lib/history.js';
	import { back } from '#lib/page-transition.js';
	import BasicsSection from './BasicsSection.svelte';
	import EditorBar from './EditorBar.svelte';
	import EditingSection from './EditingSection.svelte';
	import ImagesSection from './ImagesSection.svelte';
	import type { CardDraft } from './ImageFocusDialog.svelte';
	import IngredientGroupEditor from './IngredientGroupEditor.svelte';
	import SaveBar from './SaveBar.svelte';
	import { appliedCount, appliedCounts } from '#lib/refine/applied.js';
	import { changedFields } from '#lib/recipe/changed.js';
	import AppliedChanges from './AppliedChanges.svelte';
	import type { Applied } from '#lib/recipe/refine-apply.js';
	import StepEditor from './StepEditor.svelte';
	import type { ScanJob } from '#lib/api/scan.js';
	import type { RefineResult } from '#lib/api/refine.js';
	import { sameInput } from '#lib/recipe/refine-review.js';
	import { narrow } from '#lib/ui/narrow.js';
	import PendingMark from '#lib/components/refine/PendingMark.svelte';
	import RefineDialog from '#lib/components/refine/RefineDialog.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import { REFINE_TOAST, refineDialog } from '#lib/recipe/refine-dialog.svelte.js';
	import { RefineRun } from '#lib/recipe/refine.svelte.js';
	import { scanJobs } from '#lib/scan/jobs.svelte.js';
	import { SvelteSet } from 'svelte/reactivity';

	let {
		initial,
		heading,
		cancelHref,
		existing,
		access,
		save,
		savedHref = (recipe) => resolve('/recipes/[slug]', { slug: recipe.slug }),
		imported,
		refine = null
	}: {
		/** Starting values - `emptyInput()` for a new recipe, the loaded recipe for an edit. */
		initial: RecipeInput;
		heading: string;
		/** Where "Abbrechen" goes. */
		cancelHref: ResolvedPathname;
		/** Set when editing: lets the images section talk to the API for this recipe. */
		existing?: Pick<
			Recipe,
			'id' | 'slug' | 'images' | 'createdBy' | 'updatedBy' | 'favorite' | 'tasty' | 'tastyCount'
		>;
		/** Set when editing an existing recipe; absent means the caller is creating it and is its author. */
		access?: { canChangePolicy: boolean; isAuthor: boolean; authorName: string };
		/**
		 * Performs the create or update call; `pendingFiles` is non-empty only
		 * for a new recipe with queued images. A step's photo link to a queued
		 * one carries that photo's `key` as its `imageId` until it is uploaded.
		 */
		save: (input: RecipeInput, pendingFiles: QueuedPhoto[]) => Promise<Recipe>;
		/** Where a successful save goes; the recipe's page unless the caller says otherwise. */
		savedHref?: (recipe: Recipe) => ResolvedPathname;
		/** Set when the recipe comes from an import: hints, tag suggestions and the queued photo. */
		imported?: ImportedDraft;
		/**
		 * A refine job to open, read from the page's `?refine` after each
		 * navigation (the capsule, the push, a draft saved before refining).
		 */
		refine?: { id: string } | null;
	} = $props();

	// `fromRecipe` mints fresh ids, so it runs exactly once: `pristine` is the
	// snapshot the dirty check diffs against, `form` the copy being edited.
	// Seeding the editor from a later `initial` would throw away what the user
	// has typed, so that one-time read is marked with `untrack`.
	// A new recipe's editor may seed `form` from a refine's sent recipe (`seedFrom`).
	const pristine = untrack(() => applyReview(fromRecipe(initial), imported?.draft.review ?? []));
	let form = $state(structuredClone(untrack(() => pristine)));
	// Every field's problem, checked against the form as it is now; when one
	// shows is `v`'s business (see `FormValidation`).
	const problems = $derived(validate(form));
	const keys = $derived(fieldsOf(form).map((field) => field.key));
	// `FormValidation` takes one check per field, and the editor's fields come
	// and go with its tags, groups, rows and steps: the record it gets is a
	// live view over the fields there are now.
	const v = new FormValidation<string>(
		new Proxy({} as Record<string, () => Problem | null>, {
			ownKeys: () => keys,
			getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
			get: (_, key) => () => problems[String(key)] ?? null
		})
	);
	const problem = (key: string) => v.problem(key);
	const ingredientsProblem = $derived(v.problem('ingredientGroups'));
	const stepsProblem = $derived(v.problem('steps'));
	// The fields showing an error, top to bottom.
	const failing = $derived(keys.filter((key) => v.problem(key)?.severity === 'error'));
	// The save button's state; `saved` once the save went through, for the pause.
	const saving = new Save();
	const saved = $derived(saving.status === 'saved');
	// Cancel waits for the photos still going up or out, with the buttons busy.
	let flushing = $state(false);
	let discardOpen = $state(false);
	// The navigation held back is a Share → Rezepte, so the question names it.
	let discardForShare = $state(false);
	// Files the images section has queued for a not-yet-created recipe; the
	// `save` callback uploads them once the recipe exists.
	let pendingFiles = $state<QueuedPhoto[]>(
		untrack(() => (imported?.photos ?? []).map((file) => ({ key: newId(), file })))
	);
	// An import's keywords that would be new tags; not part of
	// `form`, since only the accepted ones are saved.
	let suggestedTags = $state<string[]>(untrack(() => imported?.draft.suggestedTags ?? []));
	// What the AI noticed about an import's answer, until "Looks right".
	let hints = $state(untrack(() => imported?.draft.hints ?? []));

	// Not `$state`: they steer a navigation that is already under way, and
	// nothing renders from them.
	let bypassGuard = false;
	let pendingUrl: URL | null = null;
	// How far a Back the guard held back went (negative), so "Discard" takes
	// the same steps instead of pushing its target; null for anything else.
	let pendingDelta: number | null = null;

	// svelte-dnd-action announces drags to screen readers in English unless it
	// is handed other strings; this is the only screen that drags anything.
	applyDndAriaStrings();

	// Every field that differs from the saved recipe marks itself, whoever
	// changed it; a new recipe has nothing saved to differ from.
	const changed = $derived(existing && !saved ? changedFields(form, pristine) : new Set<string>());
	const isChanged = (key: string) => changed.has(key);

	/**
	 * The photos applies added (tile keys), uploaded at once like any photo
	 * but kept only by a save: Undo and leaving without a save take them out.
	 * ponytail: a tab closed mid-edit (`willUnload`) keeps them, as any photo
	 * added then abandoned; drop them in the unload flush if that matters.
	 */
	let refinedPhotos = $state<string[]>([]);

	// An unsaved photo or import is worth guarding before any edit.
	const dirty = $derived(
		isDirty(form, pristine) ||
			pendingFiles.length > 0 ||
			refinedPhotos.length > 0 ||
			imported !== undefined
	);

	/** Nothing typed yet: the phone offers the AI at the top of the form. */
	const empty = $derived(
		isBlank(form.title) &&
			isBlank(form.description) &&
			form.ingredientGroups.every((group) => group.ingredients.every((row) => isBlank(row.name))) &&
			form.steps.every((step) => isBlank(step.text))
	);

	const sections = [
		{ id: 'editor-section-basics', label: m.editor_section_basics() },
		{ id: 'editor-section-images', label: m.editor_section_images() },
		{ id: 'editor-section-ingredients', label: m.recipe_ingredients() },
		{ id: 'editor-section-steps', label: m.editor_section_steps() },
		{ id: 'editor-section-editing', label: m.editor_section_editing() }
	];
	let activeSection = $state(sections[0].id);

	// The phone's navigation: `EditorBar` naming `activeSection`, and the
	// contents sheet it opens. The sheet's summaries read the live form, so
	// it says what the recipe holds right now, not what it held on load.
	let contentsOpen = $state(false);
	// How far the reader is through `activeSection`, 0 to 1 - the segments
	// under the name in `EditorBar`. See `measureProgress`.
	let sectionProgress = $state(0);
	// Out of the images section, which owns the photos of a stored recipe.
	let photoCount = $state(0);
	// Its pending deletes are sent before leaving, or the next page still shows them.
	let images = $state<ImagesSection>();
	// The overview's card for the recipe as the form stands, which the photo
	// dialog shows with the photo it sets; a new recipe is the viewer's own.
	const card = $derived.by((): CardDraft => {
		const prep = minutesOrNull(form.prepMinutes);
		const cook = minutesOrNull(form.cookMinutes);
		const me = session.user!;
		const author = existing?.createdBy ?? {
			id: me.id,
			username: me.username,
			displayName: me.displayName,
			color: me.color,
			avatarId: me.avatarId
		};
		return {
			id: existing?.id ?? '',
			// The preview is inert, but its link still needs a slug to resolve.
			slug: existing?.slug ?? 'new',
			title: form.title.trim(),
			summary: '',
			tags: form.tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0),
			totalMinutes: prep === null && cook === null ? null : (prep ?? 0) + (cook ?? 0),
			updatedAt: '',
			favorite: existing?.favorite ?? false,
			tastyCount: existing?.tastyCount ?? 0,
			tasty: existing?.tasty ?? false,
			imageCount: 0,
			imageBytes: 0,
			createdBy: author,
			updatedBy: existing?.updatedBy ?? author,
			newComments: false
		};
	});
	// The photos a step may link to, as the images section shows them.
	let photoTiles = $state<PhotoTile[]>([]);
	// The counter's words around the count, which is set in bold.
	const photoCounter = m.images_counter({ count: '\u0000', max: MAX_IMAGES }).split('\u0000');

	const policyLabels: Record<EditPolicy, string> = {
		default: m.editor_policy_default(),
		open: m.editor_policy_open(),
		locked: m.editor_policy_locked()
	};

	// Sections holding an error on show, by element id: their segment in
	// `EditorBar`, their entry in the contents sheet and their rail button
	// carry a destructive mark until the errors are fixed.
	const errorIds = $derived(
		new Set([...sectionsWithErrors(failing)].map((section) => `editor-section-${section}`))
	);

	const contents = $derived.by((): ContentsEntry[] => {
		const title = form.title.trim();
		const ingredients = form.ingredientGroups.reduce(
			(n, group) => n + group.ingredients.filter((row) => row.name.trim() !== '').length,
			0
		);
		const steps = form.steps.filter((step) => step.text.trim() !== '').length;
		const summaries = [
			title || m.editor_contents_untitled(),
			String(photoCount),
			String(ingredients),
			String(steps),
			policyLabels[form.editPolicy]
		];
		return sections.map((section, i) => ({
			...section,
			summary: summaries[i],
			placeholder: i === 0 && title === '',
			error: errorIds.has(section.id)
		}));
	});

	// Room for what is pinned over a section once it has been jumped to: on a
	// phone the 60px `EditorBar` (its `scroll-padding-top` on the page) plus
	// this breath, `PINNED` together. Tighter cards on a phone, where every
	// pixel of width is a pixel of field.
	const sectionCard = 'scroll-mt-4 md:scroll-mt-24';
	// The bar's 60px and `scroll-mt-4`: where a section counts as read past on a phone.
	const PINNED = 76;

	// True while a smooth scroll started by a nav click is running. The
	// sections it passes on the way would otherwise take the highlight away
	// from the one that was clicked. Not `$state`: nothing renders from it.
	let steering = false;
	let steeringTimer: ReturnType<typeof setTimeout> | undefined;
	// Where the window came to rest after that scroll: the clicked section
	// keeps the highlight until the reader scrolls away from here (see
	// `stillPinned`). Not `$state` either.
	let pinnedAt: number | null = null;

	/**
	 * Hands the nav back to the scroll position once the page has been quiet
	 * for `ms`. `scrollend` normally does that first; this covers a click on
	 * the section already in place (no scroll, so no `scrollend`) and
	 * browsers without the event.
	 */
	function releaseSteeringAfter(ms: number) {
		clearTimeout(steeringTimer);
		steeringTimer = setTimeout(endSteering, ms);
	}

	function endSteering() {
		clearTimeout(steeringTimer);
		if (steering) {
			steering = false;
			pinnedAt = window.scrollY;
		}
	}

	/**
	 * Names section `id` in the nav now and holds it there while a scroll
	 * started by the app carries the page to it, so the sections passed on
	 * the way - or one that only ends up in the spy band - do not take over.
	 */
	function steer(id: string) {
		activeSection = id;
		steering = true;
		pinnedAt = null;
		releaseSteeringAfter(300);
	}

	function scrollToSection(id: string) {
		steer(id);
		document.getElementById(id)?.scrollIntoView({
			behavior: prefersReducedMotion.current ? 'auto' : 'smooth',
			block: 'start'
		});
		// Also for a pick with nothing to scroll, which fires no scroll events.
		measureProgress();
	}

	/**
	 * Sets `sectionProgress`: how much of the current section has passed
	 * under `EditorBar`'s bottom edge (`PINNED`, see `sectionCard`).
	 * At the foot of the page every section is as read as it will get.
	 */
	function measureProgress() {
		const section = document.getElementById(activeSection);
		if (!section) {
			return;
		}
		const atBottom = isAtBottom({
			innerHeight: window.innerHeight,
			scrollY: window.scrollY,
			scrollHeight: document.documentElement.scrollHeight
		});
		const passed = PINNED - section.getBoundingClientRect().top;
		sectionProgress = atBottom ? 1 : Math.min(1, Math.max(0, passed / section.offsetHeight));
	}

	/** Keeps the section nav in step with what the user has scrolled to. */
	function trackSections(node: HTMLElement) {
		const order = sections.map((section) => section.id);
		// Every section inside the band right now, carried across callbacks
		// (see `nextBand`).
		let inBand: ReadonlySet<string> = new Set();
		// Read once: crossing the breakpoint mid-edit is rare enough not to
		// rebuild the observer for.
		const phone = !window.matchMedia('(min-width: 768px)').matches;

		const update = () => {
			if (steering) {
				return;
			}
			if (stillPinned(pinnedAt, window.scrollY)) {
				return;
			}
			pinnedAt = null;
			activeSection = currentSection(
				order,
				inBand,
				isAtBottom({
					innerHeight: window.innerHeight,
					scrollY: window.scrollY,
					scrollHeight: document.documentElement.scrollHeight
				}),
				activeSection
			);
		};

		const observer = new IntersectionObserver(
			(entries) => {
				inBand = nextBand(
					inBand,
					entries.map((entry) => ({ id: entry.target.id, isIntersecting: entry.isIntersecting }))
				);
				update();
			},
			// Only the band just under the top bar counts as "current", so the
			// section the user is reading wins over the ones below it. On a
			// phone that band starts under `EditorBar`, or the last strip of a
			// card hidden behind it would still name the bar.
			{ rootMargin: `-${phone ? PINNED : 80}px 0px -60% 0px` }
		);
		for (const section of node.querySelectorAll('section[id]')) {
			observer.observe(section);
		}

		let frame = 0;
		// The observer alone never sees the page reach its end, which is the
		// only way the short last section can become current.
		const onScroll = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(measureProgress);
			if (steering) {
				releaseSteeringAfter(150);
				return;
			}
			update();
		};
		const onScrollEnd = () => endSteering();
		window.addEventListener('scroll', onScroll, { passive: true });
		window.addEventListener('scrollend', onScrollEnd);

		return () => {
			observer.disconnect();
			window.removeEventListener('scroll', onScroll);
			window.removeEventListener('scrollend', onScrollEnd);
			clearTimeout(steeringTimer);
			cancelAnimationFrame(frame);
		};
	}

	// The anchor the last reveal went to, so "Next" in the problem bar goes
	// on from there. Not `$state`: nothing renders from it.
	let revealed: string | undefined;

	/**
	 * Scrolls the field with error anchor `id` into view with its bubble and
	 * focuses it (`reveal`). The nav is steered to the section holding it: a
	 * centered field can leave another section in the spy band, and the bar
	 * would name that one while the red segment is this one's. A
	 * section-level error's anchor is the section itself, which goes to the
	 * top like a jump from the nav, and its first field (`data-section-focus`, else the first input) takes the focus.
	 */
	async function revealAnchor(id: string) {
		revealed = id;
		await tick();
		const target = document.getElementById(id);
		if (!target) {
			return;
		}
		const section = target.closest<HTMLElement>('section[id]');
		if (section) {
			steer(section.id);
		}
		if (target !== section) {
			reveal(target, () => section && steer(section.id));
			return;
		}
		section.scrollIntoView({
			behavior: prefersReducedMotion.current ? 'auto' : 'smooth',
			block: 'start'
		});
		// A step is a ProseMirror surface rather than a textarea, so the test
		// asks what the element can do, not which class it is.
		// A section can name its own first field (`data-section-focus`): the
		// ingredients' is the first row's amount, not the optional group name.
		const field =
			section.querySelector<HTMLElement>('[data-section-focus]') ??
			section.querySelector<HTMLElement>('input, textarea, [contenteditable="true"]');
		if (
			field instanceof HTMLInputElement ||
			field instanceof HTMLTextAreaElement ||
			field?.isContentEditable
		) {
			// Quiet: a field with suggestions keeps them shut (`UnitInput`).
			field.dataset.quiet = '';
			field.focus({ preventScroll: true });
			delete field.dataset.quiet;
		}
	}

	// A link such as `/recipes/x/edit#editor-section-steps` opens the editor
	// at that section with its first field focused.
	onMount(() => {
		const id = location.hash.slice(1);
		if (id !== sections[0].id && sections.some((section) => section.id === id)) {
			void revealAnchor(id);
		}
	});

	/**
	 * The error after the one revealed last, cycling; the first when that
	 * one has been edited away.
	 */
	function revealNextError() {
		const anchors = errorAnchors(failing);
		if (anchors.length === 0) {
			return;
		}
		const at = revealed === undefined ? -1 : anchors.indexOf(revealed);
		void revealAnchor(anchors[(at + 1) % anchors.length]);
	}

	/**
	 * Fields name the keys they own with `data-error-key` (space-separated -
	 * an ingredient's name also answers the section's limits), which
	 * lets one listener on the form serve every field without each section
	 * wiring its own: an edit drops a server refusal on the field, leaving
	 * it lets a format or range problem show.
	 */
	function keysOf(event: Event): string[] {
		const owned =
			event.target instanceof HTMLElement
				? event.target.closest<HTMLElement>('[data-error-key]')?.dataset.errorKey
				: undefined;
		return owned ? owned.split(' ') : [];
	}

	async function handleSave() {
		// A Back during the saved pause leaves on its own; the save then stays put.
		const here = page.url.pathname;
		const recipe = await persist();
		if (recipe && page.url.pathname === here) await leaveTo(savedHref(recipe));
	}

	/**
	 * Save's checks and request, staying on the page: the saved recipe, or
	 * null when a check or the service refused it (its errors then show).
	 * The button stays green once it went through, and the page turns inert
	 * with it, so nothing is typed or pressed into a recipe already saved.
	 * A refine of a draft with queued photos saves this way first.
	 */
	async function persist(): Promise<Recipe | null> {
		if (!saving.idle || flushing) {
			return null;
		}
		// A refusal of the last save is checked again by this one.
		v.server({});
		const open = v.submit();
		if (open.length > 0) {
			await revealAnchor(anchorId(open[0]));
			return null;
		}

		// Open proposals are not taken: only what the author accepted is
		// linked, so nothing unreviewed reaches a cook. They come back as
		// proposals the next time the recipe is edited.
		const answer: { recipe?: Recipe } = {};
		try {
			const done = await saving.run(async () => {
				// Uploads still going up first, so every link names a photo the
				// server holds. A removal waiting for its undo toast stays undoable
				// until the save went through: its link is not sent anyway. A
				// queued photo of a new recipe is named by its key, which `save`
				// resolves once it is uploaded.
				await images?.settle();
				await tick();
				const ids = photoIds(photoTiles, existing === undefined);
				// A linked photo whose upload failed, or one a retry started after
				// the wait, stops the save under its step, so the author can retry
				// or remove it instead of losing the link unseen.
				const unsent = new Set([
					...(images?.failedKeys() ?? []),
					...photoTiles.filter((tile) => !ids.has(tile.key)).map((tile) => tile.key)
				]);
				v.server(photoErrors(form, ids, unsent));
				if (failing.length > 0) {
					await revealAnchor(anchorId(failing[0]));
					return false;
				}
				answer.recipe = await save(toInput(form, ids), pendingFiles);
				bypassGuard = true;
				dropUndo();
				refinedPhotos = [];
				// A removed photo's link was left out of the save; a delete that
				// then fails keeps the photo, and the author learns the link went.
				const kept = (await images?.flush()) ?? [];
				if (form.steps.some((step) => step.photos.some((photo) => kept.includes(photo.imageKey)))) {
					toast.error(m.editor_photo_link_dropped());
				}
			});
			return done ? (answer.recipe ?? null) : null;
		} catch (error) {
			if (error instanceof ApiError && error.status === 422) {
				v.server(applyServerErrors(error.errors, form));
				if (failing.length > 0) {
					await revealAnchor(anchorId(failing[0]));
				} else {
					toast.error(m.editor_save_error());
				}
			} else if (!(error instanceof ApiError && error.status === 401)) {
				// A 401 already sends the browser to the login page (see
				// `#lib/api/client`), so a toast would only flash on the way out.
				toast.error(refusalOr(error, m.editor_save_error()));
			}
			return null;
		}
	}

	async function handleCancel() {
		// A dirty form asks first: `discardChanges` flushes on the way out. The
		// flag may be left from an earlier import's "Keep editing".
		if (dirty) {
			discardForShare = false;
			discardOpen = true;
			return;
		}
		await flushImages();
		void leaveTo(cancelHref);
	}

	/**
	 * Waits for the photos still going up or out, with the buttons busy
	 * meanwhile. An apply's photos are part of the unsaved apply:
	 * leaving without a save takes them back off the server.
	 */
	async function flushImages() {
		flushing = true;
		await Promise.all(refinedPhotos.map((key) => images?.dropPhoto(key)));
		refinedPhotos = [];
		await images?.flush();
		flushing = false;
	}

	async function discardChanges() {
		bypassGuard = true;
		const target = pendingUrl;
		const delta = pendingDelta;
		pendingUrl = null;
		pendingDelta = null;
		// `target` is the URL SvelteKit itself was navigating to, so it is
		// already an internal path - the cast only says so to `resolve`, the
		// same way the login page treats its `next` param.
		const href = target
			? resolvePath(`${target.pathname.slice(1)}${target.search}${target.hash}` as Path)
			: cancelHref;
		await flushImages();
		// A Back takes its own steps; a forward step or a link replaces the editor.
		if (delta !== null && delta < 0) back(-delta);
		else void leaveTo(href);
	}

	// The recipe's refine with the AI: one job at a time per editor, followed
	// while the editor is open; the job itself runs on the server.
	const run = new RefineRun();
	let refineOpen = $state(false);
	/** The jobs started here: a new recipe's way back finds its editor by them. */
	const refineJobs = new SvelteSet<string>();
	onDestroy(() => run.stop());

	// The way back (`openScan`) opens this recipe's refine here, in place.
	$effect(() => {
		const editor = {
			recipeId: existing?.id,
			jobs: refineJobs,
			open: (job: ScanJob) => openRefineJob(job)
		};
		refineDialog.editor = editor;
		return () => {
			// The store holds a proxy of `editor`; its `jobs`, a class, stays itself.
			if (refineDialog.editor?.jobs === refineJobs) refineDialog.editor = null;
		};
	});

	/** Opens the dialog on `job`: its wait, its review, or its input back. */
	function openRefineJob(job: ScanJob) {
		// A closed dialog stopped following; a review on the screen stays.
		if (run.id !== job.id || run.phase !== 'done') run.resume(job);
		refineOpen = true;
	}

	/**
	 * A refine's answer for a new recipe whose editor is not the one that
	 * sent it (a reload, the push): the form starts from the sent recipe, so
	 * the review fits it. Never over unsaved work: that review opens in its
	 * changed mode instead. The seeded form is unsaved work itself, so it
	 * counts as dirty and leaving asks first.
	 */
	function seedFrom(result: RefineResult) {
		if (existing || dirty || sameInput(toInput(form), result.recipe)) return;
		form = fromRecipe(result.recipe);
	}

	/** The last apply's counts, for the bar's marker and the rail; Undo ends them. */
	let refined = $state.raw<Applied | null>(null);
	/** The photos the last apply added, which its Undo takes out. */
	let undoPhotos: string[] = [];
	/** The dialog holds a review, on the screen or kept for its next opening. */
	let refineHeld = $state(false);
	// The held review's way back is the rail and the marker, not the capsule.
	$effect(() => {
		const id = refineHeld && !saved ? run.id : null;
		if (!id) return;
		refineDialog.held = id;
		return () => {
			if (refineDialog.held === id) refineDialog.held = null;
		};
	});
	/**
	 * A kept review, as after an Undo: "Refine" wears the pending mark and
	 * opens it again; gone once the review is applied or dropped, or a save.
	 */
	const reviewKept = $derived(refineHeld && !refined && !refineOpen && !saved);
	/** This recipe's refine, the one followed here or, after a reload, found in the list. */
	const mine = (job: ScanJob) =>
		run.id
			? job.id === run.id
			: !!job.refine && (existing ? job.refine.recipeId === existing.id : refineJobs.has(job.id));
	/**
	 * Suggestions wait: a kept review, or this recipe's refine that ended in
	 * the background, which the capsule marks done. "Refine" wears the pending mark.
	 */
	const doneJob = $derived(
		!refineOpen && !saved ? scanJobs.jobs.find((j) => j.state === 'done' && mine(j)) : undefined
	);
	const reviewWaiting = $derived(reviewKept || !!doneJob);
	/** An answer with nothing to take waits as a result, never as suggestions. */
	const refineLabel = $derived(
		!reviewWaiting
			? m.refine_entry_label()
			: !reviewKept && doneJob?.refine?.nothing
				? m.refine_entry_label_result()
				: m.refine_entry_label_pending()
	);
	/** The form is as the apply left it: Undo is offered only while so, and until a save. */
	let canUndo = $state.raw<(() => boolean) | null>(null);
	/** The apply's Undo, while `canUndo` holds. */
	let undoApply = () => false;
	/** Lets go of the applied refine's sent input (its photos): no Undo leads back any more. */
	let forgetApplied = () => {};
	function dropUndo() {
		canUndo = null;
		forgetApplied();
		forgetApplied = () => {};
	}
	// An edit since the apply leaves nothing to undo, and leaving the editor leaves no editor to.
	$effect(() => {
		if (canUndo && !canUndo()) dropUndo();
	});
	onDestroy(dropUndo);

	/**
	 * The chosen changes are in the form, each changed field marked by its
	 * difference to the saved recipe, and the page goes to the first. The
	 * rail and the bar's marker count them and offer Undo; no toast says it a third time.
	 */
	async function onapplied(
		applied: Applied,
		undo: () => boolean,
		forget: () => void,
		can: () => boolean
	) {
		refined = applied;
		// The form moved: the effect above lets go of the last apply, then this one is held.
		await tick();
		forgetApplied = forget;
		undoApply = undo;
		undoPhotos = (applied.photos ?? []).flatMap(
			({ file }) =>
				images?.addPhoto(
					file instanceof File ? file : new File([file], 'refine.jpg', { type: file.type })
				) ?? []
		);
		refinedPhotos = [...refinedPhotos, ...undoPhotos];
		const first = applied.places[0]
			? document.getElementById(anchorId(applied.places[0]))
			: undoPhotos.length
				? document.getElementById('editor-section-images')
				: null;
		if (first) {
			const section = first.closest<HTMLElement>('section[id]');
			if (section) steer(section.id);
			// On a phone right under the bar (the page's `scroll-padding-top`), label and field in view.
			(first.closest('li') ?? first).scrollIntoView({
				block: narrow.current ? 'start' : 'center',
				behavior: prefersReducedMotion.current ? 'auto' : 'smooth'
			});
		}
		canUndo = can;
		// The dialog's button went: the focus goes to what the apply did, the rail's
		// count or, on a phone, the bar's marker, never to the page's body.
		[...document.querySelectorAll<HTMLElement>('[data-applied-status]')]
			.find((el) => el.checkVisibility())
			?.focus({ preventScroll: true });
	}

	/**
	 * Puts the form back as it was before the apply and stays here; the
	 * review keeps every choice, and the rail or the bar's marker offers it again.
	 */
	function undoApplied() {
		canUndo = null;
		if (!undoApply()) return;
		for (const key of undoPhotos) void images?.dropPhoto(key);
		refinedPhotos = refinedPhotos.filter((key) => !undoPhotos.includes(key));
		undoPhotos = [];
		refined = null;
		toast(m.refine_undone(), { id: REFINE_TOAST });
	}

	/** Goes to a section the apply changed, as the contents sheet's entries do. */
	function jumpTo(id: string) {
		contentsOpen = false;
		scrollToSection(id);
	}
	/** Closes the contents sheet, if open, before `then`. */
	const fromSheet = (then: () => void) => () => {
		contentsOpen = false;
		then();
	};

	/**
	 * "Refine": Save's checks first, but a missing title aside, since the
	 * AI may fill an empty recipe from a photo; the service takes it empty. This recipe's running refine reopens its wait.
	 */
	async function openRefine() {
		// Open suggestions come back as they were, whatever the form holds now.
		if (reviewKept) return void (refineOpen = true);
		const lacking = (key: string) => key === 'title';
		const blocking = Object.entries(problems).filter(
			([key, problem]) => !lacking(key) && problem?.severity === 'error'
		);
		if (blocking.length > 0) {
			v.server({});
			const open = v.submit().filter((key) => !lacking(key));
			await revealAnchor(anchorId(open[0] ?? blocking[0][0]));
			return;
		}
		// After a reload this recipe's running refine is found in the list;
		// a closed wait is followed again.
		const job = run.phase === 'done' ? null : (run.job ?? scanJobs.jobs.find(mine));
		if (job) return openRefineJob(job);
		refineOpen = true;
	}

	// A job named by the page's `?refine`: opened once, the URL cleaned, so
	// a reload does not open it again (the capsule still leads back).
	$effect(() => {
		const wanted = refine;
		if (!wanted) return;
		untrack(async () => {
			const url = new URL(page.url.href);
			url.searchParams.delete('refine');
			replaceState(url, page.state);
			await scanJobs.refresh();
			const job = scanJobs.jobs.find((j) => j.id === wanted.id);
			// Only this recipe's refine (a new recipe's has none): a scan or another recipe's is no way back.
			if (job?.refine && (job.refine.recipeId ?? undefined) === existing?.id) openRefineJob(job);
			else toast(m.refine_gone(), { id: REFINE_TOAST });
		});
	});

	beforeNavigate((navigation) => {
		// A 401 anywhere in the app clears `session.user` and then sends the
		// browser to the login page (see `#lib/api/client`). Holding that
		// navigation back with the discard dialog would strand the user on a
		// form that cannot be saved any more, so the guard steps aside.
		if (session.user === null) {
			return;
		}
		// A refine's way back to this same page keeps the form: its review opens over it.
		const to = navigation.to?.url;
		if (to?.pathname === page.url.pathname && to.searchParams.has('refine')) {
			return;
		}
		if (!dirty || bypassGuard) {
			return;
		}
		// Leaving the app entirely (reload, closing the tab, an external link)
		// is the `beforeunload` handler's job below - a dialog we render would
		// never be seen.
		if (navigation.type === 'leave') {
			return;
		}
		navigation.cancel();
		pendingUrl = navigation.to?.url ?? null;
		pendingDelta = navigation.type === 'popstate' ? navigation.delta : null;
		discardForShare = navigation.to?.route.id === '/import';
		discardOpen = true;
	});

	// The discard dialog closed without "Discard" (which clears `pendingUrl`
	// first): the navigation is given up, and an import riding on it with it.
	$effect(() => {
		if (discardOpen || pendingUrl === null) {
			return;
		}
		pendingUrl = pendingDelta = null;
		takeDraft(); // drops it
	});

	$effect(() => {
		if (!dirty) {
			return;
		}
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	});

	// The editor owns the whole screen, so the top bar's "Importieren" /
	// "+ Neues Rezept" give way to the editor's own action, the refine,
	// top right where a page carries its actions.
	$effect(() => {
		shell.breadcrumb = heading;
		shell.actions = refineAction;
		return () => {
			shell.breadcrumb = undefined;
			shell.actions = undefined;
		};
	});
</script>

<!-- The shopping list's "Add several" twin: the AI section is `Button`'s. -->
{#snippet refineAction()}
	<Button
		variant="secondary"
		ai
		disabled={!saving.idle || flushing}
		onclick={openRefine}
		label={refineLabel}
	>
		<ListPlus class="size-4" aria-hidden="true" />{m.refine_entry()}
		{#if reviewWaiting}<PendingMark />{/if}
	</Button>
{/snippet}

<!-- A phone's top is `EditorBar`, pinned and 60px high; the page starts under it. -->
<div class="pt-15 md:pt-10 md:pb-0" inert={saved}>
	<!-- No visible headline: on a phone the bar and the first card say where
	     you are, on desktop the top bar's breadcrumb does. It stays on every
	     width for assistive tech, so the page still has a heading. -->
	<h1 class="sr-only">{heading}</h1>
	<!-- The apply's count, said once: the rail and the bar's marker show it. -->
	<p role="status" class="sr-only">{refined && !saved ? appliedCount(refined.changed) : ''}</p>

	<EditorBar
		entries={contents}
		current={activeSection}
		progress={sectionProgress}
		dirty={dirty && !saved}
		refined={saved ? 0 : (refined?.changed ?? 0)}
		kept={reviewWaiting}
		{refineLabel}
		status={flushing ? 'saving' : saving.status}
		{errorIds}
		expanded={contentsOpen}
		onopen={() => {
			// A modal sheet under a toast reads as broken, and the sheet marks
			// the sections with errors itself.
			toast.dismiss();
			contentsOpen = true;
		}}
		oncancel={handleCancel}
		onsave={handleSave}
		onrefine={openRefine}
	/>
	<!-- The apply's lines, the rail's on a computer and the sheet's head on a phone. -->
	{#snippet refineStatus()}
		{#if refined}
			{@const counts = appliedCounts(refined)}
			<AppliedChanges
				applied={refined}
				sections={sections.flatMap((s) => {
					const c = counts.get(s.id);
					return c ? [{ ...s, ...c }] : [];
				})}
				onjump={jumpTo}
				onundo={canUndo ? fromSheet(undoApplied) : undefined}
			/>
		{/if}
	{/snippet}
	<ContentsSheet
		bind:open={contentsOpen}
		entries={contents}
		current={activeSection}
		lead={refined && !saved ? refineStatus : undefined}
		actions={[
			{ id: 'refine', label: m.refine_entry(), icon: AiSparkle, onselect: () => void openRefine() }
		]}
		onselect={scrollToSection}
	/>

	<div class="mt-3 md:mt-5 md:grid md:grid-cols-[200px_minmax(0,720px)] md:items-start md:gap-14">
		<!--
			Desktop: the rail is one sticky block, the section entries and,
			under them, the save actions. Keeping the actions here rather than
			over the form is what stops them covering anything - see `SaveBar`.
		-->
		<div class="hidden md:sticky md:top-6 md:flex md:flex-col md:gap-5">
			<nav
				aria-label={m.editor_sections_label()}
				class="flex flex-col gap-1.5 text-body-sm font-medium text-text-muted"
			>
				{#each sections as section (section.id)}
					<!-- eslint-disable-next-line design/raw-button-look -- a section nav item, selected by fill like a tab, not an action -->
					<button
						type="button"
						onclick={() => scrollToSection(section.id)}
						aria-current={activeSection === section.id ? 'true' : undefined}
						class="flex items-center gap-2 rounded-pill px-3.5 py-2 text-left transition {activeSection ===
						section.id
							? 'bg-accent font-semibold text-accent-foreground'
							: 'hover:text-text'}"
					>
						{section.label}
						{#if errorIds.has(section.id)}
							<ErrorDot />
						{/if}
					</button>
				{/each}
			</nav>

			<SaveBar
				dirty={dirty && !saved && !refined}
				status={flushing ? 'saving' : saving.status}
				oncancel={handleCancel}
				onsave={handleSave}
				refine={refined && !saved ? refineStatus : undefined}
			/>
		</div>

		<form
			{@attach trackSections}
			onsubmit={(event) => event.preventDefault()}
			oninput={(event) => keysOf(event).forEach((key) => v.input(key))}
			onfocusout={(event) => keysOf(event).forEach((key) => v.blur(key))}
			class="flex flex-col gap-5 max-md:-mx-2 md:gap-8"
		>
			<SectionCard id="editor-section-basics" class={sectionCard}>
				<!-- The legend sits once, by the first section, where the first
				     star is, and keeps its star when the fields have turned to
				     checks: it explains the star. Hidden from assistive tech,
				     which hears `aria-required` on each field and has no star to
				     decode. -->
				<div class="mb-3 flex items-baseline justify-between gap-3 md:mb-4">
					<h2 class="font-display text-heading font-medium">{m.editor_section_basics()}</h2>
					<p aria-hidden="true" class="text-micro text-text-muted">
						<RequiredMark state="empty" />
						{m.editor_required_legend()}
					</p>
				</div>
				<AiHints {hints} ondismiss={() => (hints = [])} class="mb-4" />
				<!-- A phone's way to fill an empty recipe from a photo or a text: the
				     top bar's pill, which the phone bar only has room for as an icon. -->
				{#if empty}
					<Button
						variant="secondary"
						disabled={!saving.idle || flushing}
						onclick={openRefine}
						label={refineLabel}
						class="relative mb-4 w-full gap-2 md:hidden"
					>
						<AiSparkle class="size-4" />{m.refine_entry()}
						{#if reviewWaiting}<PendingMark />{/if}
					</Button>
				{/if}
				<BasicsSection bind:form {problem} changed={isChanged} bind:suggestedTags />
			</SectionCard>

			<!-- The whole card takes dropped photos: `ImagesSection` sets `data-dropping`. -->
			<SectionCard
				id="editor-section-images"
				class="{sectionCard} data-dropping:bg-accent/45 data-dropping:outline-2 data-dropping:-outline-offset-2 data-dropping:outline-primary data-dropping:outline-dashed"
			>
				<!-- The focus button sits by the heading, where it stays put however
				     many photos there are, and opens on the cover to walk them all. -->
				<div class="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 md:mb-4">
					<h2 class="font-display text-heading font-medium">{m.editor_section_images()}</h2>
					<div class="flex items-center gap-3">
						{#if images?.canFocus()}
							<Button variant="accent" size="sm" class="gap-1.5" onclick={() => images?.focusAll()}>
								<Focus class="size-4" aria-hidden="true" />
								{m.images_focus_open()}
							</Button>
						{/if}
						<span class="text-caption whitespace-nowrap text-text-muted tabular-nums">
							{photoCounter[0]}<b class="font-semibold text-text">{photoCount}</b>{photoCounter[1]}
						</span>
					</div>
				</div>
				<ImagesSection
					bind:this={images}
					recipeId={existing?.id}
					{card}
					initialImages={existing?.images ?? []}
					bind:pending={pendingFiles}
					bind:visible={photoTiles}
					oncount={(count) => (photoCount = count)}
					note={existing && refinedPhotos.length ? m.refine_photo_on_save() : undefined}
				/>
			</SectionCard>

			<SectionCard
				id="editor-section-ingredients"
				class={sectionCard}
				title={m.recipe_ingredients()}
			>
				{#if ingredientsProblem}
					<div class="mb-3">
						<FieldBubble id="ingredients-error" problem={ingredientsProblem} arrow="none" />
					</div>
				{/if}
				<IngredientGroupEditor bind:groups={form.ingredientGroups} {problem} changed={isChanged} />
			</SectionCard>

			<SectionCard id="editor-section-steps" class={sectionCard} title={m.editor_section_steps()}>
				{#if stepsProblem}
					<div class="mb-3">
						<FieldBubble id="steps-error" problem={stepsProblem} arrow="none" />
					</div>
				{/if}
				<StepEditor
					bind:steps={form.steps}
					groups={form.ingredientGroups}
					tiles={photoTiles}
					{problem}
					changed={isChanged}
				/>
			</SectionCard>

			<SectionCard
				id="editor-section-editing"
				class={sectionCard}
				title={m.editor_section_editing()}
			>
				<EditingSection
					bind:policy={form.editPolicy}
					canChange={access?.canChangePolicy ?? true}
					isAuthor={access?.isAuthor ?? true}
					authorName={access?.authorName ?? ''}
				/>
			</SectionCard>

			<!-- What a save left to fix: last in the form, it rides the bottom of
			     the window while the form is in view and settles under the last
			     card at its end, never over the rail's or the bar's actions. Its
			     status line is always there and absolutely placed, so the form
			     is a flex column: a gap, unlike `space-y`, adds nothing for it. -->
			<ProblemBar
				class="sticky bottom-4 z-30 mx-auto w-full max-w-md"
				count={v.submitted ? v.open : 0}
				onnext={revealNextError}
			/>
		</form>
	</div>
</div>

<RefineDialog
	bind:open={refineOpen}
	bind:held={refineHeld}
	{run}
	{form}
	recipeId={existing?.id}
	hasQueuedPhotos={existing === undefined && pendingFiles.length > 0}
	hasPhotos={photoCount > 0}
	save={persist}
	onstarted={(id) => refineJobs.add(id)}
	onresult={seedFrom}
	{onapplied}
/>

<ConfirmDialog
	bind:open={discardOpen}
	title={discardForShare ? m.editor_discard_share_title() : m.editor_discard_confirm_title()}
	text={m.editor_discard_confirm_text()}
	confirmLabel={m.editor_discard_confirm()}
	cancelLabel={discardForShare ? m.editor_discard_share_keep() : undefined}
	destructive
	onconfirm={discardChanges}
/>
