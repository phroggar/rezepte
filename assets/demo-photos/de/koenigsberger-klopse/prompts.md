# Königsberger Klopse: demo photos

AI-generated originals for the sample recipe "Königsberger Klopse", kept exactly as the generator returned them. `1.jpg` is the cover.

## Settings

| Setting       | Value                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| Tool          | `generate_image` of the [`mcp-image`](https://www.npmjs.com/package/mcp-image) MCP server                 |
| Provider      | `gemini` (server default)                                                                                 |
| Model         | `gemini-nano-banana-3` (as reported by the server)                                                        |
| `quality`     | `balanced`                                                                                                |
| `category`    | `photo`                                                                                                   |
| `aspectRatio` | `3:4` for `1.jpg` (returns 1752 × 2336 px), `4:3` for `2.jpg` and `3.jpg` (2336 × 1752 px)                |
| `imageSize`   | `2K`                                                                                                      |
| Output        | JPEG                                                                                                      |
| Generated     | 2026-12-13                                                                                                |

Photos 2 and 3 also pass `inputImagePaths` pointing at `1.jpg` and `maintainCharacterConsistency: true`, so they keep the cover's kitchen, light and tableware.

Scene: a lived-in home kitchen with a pale stone countertop and a sage-green handmade tile wall. A first try on bare tiles shot from above looked clinical, "like cooking in a bathroom"; the kitchen context (stove, pot, spoons, herbs, sauce drops) fixed it.

## 1.jpg: cover

**purpose**

> Cover photo for a recipe in a home cookbook app, shown 3:4 upright on the detail page and center-cropped to a square on recipe cards

**prompt**

> Homemade Königsberger Klopse just served in a lived-in home kitchen: one plate with four pale, tender meatballs in a glossy white caper cream sauce with capers and chopped parsley, boiled yellow potatoes, and a fan of deep magenta pickled beetroot slices, one lemon wedge. The plate stands on a worn, pale speckled stone kitchen countertop, three-quarter angle from slightly above, so the background shows a wall of small handmade sage-green glazed tiles with uneven glaze, and softly out of focus behind the plate: the pot the Klopse were cooked in with a ladle resting in it, a crock of wooden spoons, a small pot of fresh parsley, a crumpled cotton kitchen towel. Signs of real cooking: a few drops of sauce on the counter, a squeezed lemon half, a small open jar-free bowl of capers with a spoon. One plain fork resting flat beside the plate. Style: realistic home cooking photography, natural daylight from a kitchen window with soft warmth, fresh natural colors, slightly imperfect and homely, not clinical, not a bathroom, no sepia, no orange cast. Upright frame: the plate sits in the lower-middle of the frame (its center about 60% down), fully inside the frame, filling about half the frame width, so it survives a square center crop; the kitchen background fills the upper part. Plain unbranded tableware and cookware. Each item appears once. No text, no labels, no hands, no people.

## 2.jpg: close-up

Reference: `1.jpg`, `maintainCharacterConsistency: true`

**purpose**

> Second gallery photo (appetizing close-up detail) for a recipe in a home cookbook app, shown 4:3 in the gallery

**prompt**

> Close-up of the Königsberger Klopse from the reference image, low side angle almost at plate height: one meatball cut open with the side of the fork, the fork resting flat on the plate rim, showing the tender, fine-grained pale inside, glossy white caper cream sauce with capers and parsley in sharp focus, the deep magenta beetroot slices and yellow potatoes beside it. Behind, strongly blurred: the same lived-in kitchen with the sage-green handmade tile wall, the pot on the stove and the parsley pot. Same pale speckled stone countertop with a few sauce drops, same plate and warm kitchen window daylight as the reference. Macro food photography, shallow depth of field, realistic home cooking, natural fresh colors, homely, not clinical, no sepia, no orange cast. No text, no hands, no people.

## 3.jpg: preparation

Reference: `1.jpg`, `maintainCharacterConsistency: true`. Linked from step 3 ("die Klopse darin 15 Minuten gar ziehen lassen").

**purpose**

> Third gallery photo (preparation step: meatballs poaching in broth) for a recipe in a home cookbook app, shown 4:3 in the gallery

**prompt**

> The same lived-in home kitchen as the reference image: the stainless steel pot on the stove top, seen from slightly above at three-quarter angle, gently simmering clear broth with a bay leaf and a few peppercorns, six pale meatballs poaching in it, a little steam rising, a slotted ladle resting across the pot's rim. On the pale speckled stone countertop beside the stove: a mixing bowl with a few leftover traces of the meat mixture, the small bowl of capers with its spoon, a lemon and the crumpled cotton kitchen towel; the sage-green handmade tile wall behind. Same warm kitchen window daylight as the reference. Realistic home cooking photography in the middle of cooking, homely and slightly messy, natural fresh colors, not clinical, no sepia, no orange cast. Plain unbranded cookware. Each item appears once. No text, no labels, no brand names, no hands, no people.
