# Sauerbraten: demo photos

AI-generated originals for the sample recipe "Sauerbraten", kept exactly as the generator returned them. `1.jpg` is the cover.

## Settings

Same settings as `../koenigsberger-klopse/prompts.md` (mcp-image, `gemini-nano-banana-3`, `balanced`, `photo`, `2K`, JPEG, generated 2026-12-13). All three are `4:3` (2336 × 1752 px); `2.jpg` and `3.jpg` pass `inputImagePaths` = the unedited cover with `maintainCharacterConsistency: true`.

Scene: a Sunday dinner in the evening on a dark slate table with a charcoal linen runner, warm lamp light against a cool dark background.

`1.jpg` and `3.jpg` are made in two steps: the generator embossed brand-like lettering on the cast-iron pot's lid, so each result was edited in place (input: that result, no `maintainCharacterConsistency`) with the **edit prompt** below. Ask for "plain lid with concentric rings" up front next time.

**edit prompt** (same for both, with the photo's own objects named in "keep")

> Edit this photo. Remove all embossed lettering and any logo from the lid of the black cast-iron pot in the background, so the lid shows only plain concentric rings and its metal knob. Keep everything else exactly as it is: … light and framing. Do not add any object. No text, no brand names.

## 1.jpg: cover

**purpose**

> Cover photo for a recipe in a home cookbook app, shown 4:3 on the detail page and center-cropped to a square on recipe cards

**prompt**

> Homemade German Sauerbraten served for a Sunday dinner in the evening: an oval stoneware platter with the braised beef sliced into finger-thick slices, generously covered with a glossy dark sweet-and-sour gravy with plump raisins, next to it a pale ceramic bowl of deep violet braised red cabbage (Rotkohl) and a bowl of two potato dumplings (Kartoffelklöße) with a little gravy. The table is a dark slate-gray surface with a charcoal linen runner; a gravy boat with a spoon in it, a glass of red wine, a carving fork resting flat on the platter, a used napkin, a few drops of gravy on the table. Behind, softly out of focus: the cast-iron roasting pot with its lid ajar, a warm table lamp glow. Three-quarter angle from slightly above, warm low evening light from one side against a cool dark background, deep soft shadows, cozy and lived-in. Style: realistic home cooking photography, natural rich colors, the red cabbage clearly violet, homely, not glossy magazine, no sepia, NOT a rustic wooden table. Landscape 4:3 frame: the platter and bowls are centered and fill about half the frame, everything important inside the central square so it survives a square center crop. Plain unbranded tableware. Each item appears once. No text, no labels, no hands, no people.

## 2.jpg: close-up

**purpose**

> Second gallery photo (appetizing close-up detail) for a recipe in a home cookbook app, shown 4:3 in the gallery

**prompt**

> Close-up of the Sauerbraten from the reference image, low angle almost at platter height: two finger-thick slices of tender braised beef with visible fibers, coated in glossy dark sweet-and-sour gravy with plump raisins, a little gravy pooling on the platter, the carving fork resting flat on the platter edge. Behind, strongly blurred: the violet red cabbage bowl, the potato dumplings, the wine glass and the warm lamp glow. Same dark slate table, charcoal linen runner and warm low evening side light as the reference. Macro food photography, shallow depth of field, realistic home cooking, natural rich colors, cozy, no sepia. No text, no hands, no people.

## 3.jpg: preparation

Linked from step 3 ("mit der kalten Beize ganz bedecken"). A first try had the vegetable cubes floating neatly on top of the meat; asking for the roast "completely submerged" and the vegetables "roughly chopped, sunk around it" fixed it.

**purpose**

> Third gallery photo (preparation step: the roast lies in its wine marinade) for a recipe in a home cookbook app, shown 4:3 in the gallery

**prompt**

> A preparation step for Sauerbraten, in the same home with the same dark slate surface as the reference image: a deep, narrow pale ceramic bowl filled almost to the rim with a deep ruby-red marinade of red wine and vinegar; a whole raw beef roast lies at the bottom, completely submerged, its dark red shape only visible through the liquid. Roughly and unevenly chopped onion, carrot and celery root pieces are sunk around it and only a few bob at the surface, together with two bay leaves, juniper berries, peppercorns and cloves floating naturally. Three-quarter angle from slightly above. Beside the bowl: a cutting board with peelings and a knife lying flat, a small dish of whole spices, an uncorked unlabeled bottle of red wine, a plate ready to cover the bowl, a few wine drops on the slate. Cool clear window daylight, soft shadows. Realistic home cooking photography, homely and slightly messy, natural rich colors, no sepia. Plain unbranded cookware. Each item appears once. No text, no labels, no brand names, no hands, no people.

## 3.jpg (final, kitchen; approved 2026-12-13)
### 3.jpg — Küche, 4:3, Zubereitung
Schritt: 3 ("Rinderbraten in eine enge Schüssel legen, mit der kalten Beize ganz bedecken …").
Purpose: preparation step: the raw roast lies submerged in its wine marinade.

> A preparation step for Sauerbraten, set in the KITCHEN of the same home as the reference image, a few days before the dinner, in daylight. Do NOT show the dining table, the table runner, the lamp, the wine glass, the cast-iron pot or any cooked food. A home kitchen countertop of dark gray stone along a wall of matte off-white tiles, daylight from a kitchen window at the side; at the edge of the frame the stove top with the empty stainless steel saucepan in which the marinade was boiled, a ladle resting in it. On the countertop, three-quarter angle from slightly above: a deep, narrow off-white speckled stoneware bowl (same tableware as the reference) filled almost to the rim with a deep ruby-red marinade of red wine and vinegar; a whole raw beef roast lies at the bottom, completely submerged, only its dark shape visible through the liquid. Roughly and unevenly chopped onion, carrot and celery root pieces have sunk around it; only two bay leaves, a few juniper berries and peppercorns float on the surface. Beside the bowl: a cutting board with onion skins, carrot peelings and a knife lying flat, a small dish of whole spices, an unlabeled bottle of red wine vinegar, a plain plate ready to cover the bowl, a charcoal linen kitchen towel, a few red drops on the stone. Realistic home cooking photography in the middle of preparation, homely and slightly messy, cool clear daylight, natural rich colors, the marinade clearly ruby red, not clinical, no sepia. Plain unbranded cookware. Each item appears once. No text, no labels, no brand names, no hands, no people.
