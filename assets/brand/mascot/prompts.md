# The mascot

`rezepte-mascot-original.jpg` is the mascot exactly as the generator returned it: a waving cookbook holding a wooden spoon, in vintage-cookbook gouache on its own cream ground. `rezepte-mascot.png` is the same picture with that ground flood-filled away from the four corners and trimmed (ImageMagick, `-fuzz 9%`), the master `mise run //frontend:brand:export` derives every lockup, icon and preview from. Both are in Git LFS.

`rezepte-mascot-favicon-original.jpg` is the favicon's own painting: a close-up of the face in a circle, generated from the mascot, since a crop of the mascot loses the pages and ribbon that make it a book.

## Settings

| Setting       | Value                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| Tool          | `generate_image` of the [`mcp-image`](https://www.npmjs.com/package/mcp-image) MCP server, version 0.14.0 |
| Provider      | `gemini` (server default)                                                                                 |
| Model         | `gemini-3.1-flash-image`                                                                                  |
| `aspectRatio` | `1:1`                                                                                                     |
| `imageSize`   | `2K` (returns 2048 × 2048 px)                                                                             |

**purpose** for every step: Brand mascot and logo source for a recipe app, shown large on the login page and later simplified into an icon down to 16 px

The mascot took three steps, each an edit of the one before (`inputImagePath`, `maintainCharacterConsistency: true`).

## 1. The character

> Mascot illustration for a cooking app aimed at adults, in the style of a vintage cookbook illustration: gouache texture with a subtle dark ink outline, bold simplified shapes, warm muted colors with an amber-brown cover and a sage-green ribbon, no text, no letters, no frame, no border, no vignette. Subject: a hardcover cookbook character in a lively three-quarter pose, leaning slightly as it tips an imaginary hat, waving with one hand, a wooden spoon tucked under the other arm; the cover slightly open so a few cream pages fan out at the edge; face on the cover: two small, simple dark eyes, one brow slightly raised, a warm, knowing smile, no blush, no sparkle highlights. Characterful and friendly like a seasoned cook who is glad to see you, not cute, not childish. Full figure. Absolutely nothing else in the image. Centered, fills about 80% of the square. Flat, even, solid background color #f4ede2 (warm cream) filling the whole square edge to edge.

## 2. The spoon in hand, the palette

> Edit this illustration and keep the same cookbook character, same pose, same face and expression, same gouache style, same cream background #f4ede2, same framing. Two changes only: (1) the character's lower arm now clearly holds the wooden spoon, the hand visibly wrapped around the spoon's handle, the spoon resting diagonally against its body, naturally connected to the arm; (2) recolor the cover to a deep, rich amber-brown (between #b45309 and #7c3d0a) with the dark brown ink outline, keep the ribbon bookmark sage green (#7fb069) and the pages cream. No text.

## 3. A friendlier face (`rezepte-mascot-original.jpg`)

> Edit this illustration and keep everything the same: same cookbook character, same pose, same waving hand, same spoon, same colors, same gouache style, same background, same framing. Keep a little of its playful personality but make it clearly friendly: one eyebrow only very slightly higher than the other in a playful, good-humored way (not questioning), eyes open and warm, and a big, genuine, slightly lopsided grin that clearly reads as happy. Charming, fun and welcoming, not skeptical, not smug. No text.

## The favicon

### `rezepte-mascot-favicon-original.jpg`

An edit of `rezepte-mascot-original.jpg` (`maintainCharacterConsistency: true`), generator model `gemini-nano-banana-2.1`, 1024 × 1024 px, the other settings as in the table. `mise run //frontend:brand:export` trims its white, cuts the circle a hair inside the painted one and writes `favicon.svg` and `favicon.ico`.

**purpose**: Browser favicon for a recipe app, shown at 32 px and 16 px, round

> Edit this illustration and keep the same cookbook character exactly: same amber-brown cover, same face (same eye shapes with their small highlights, same eyebrows with one very slightly higher, same warm lopsided grin, same cheeks), same vintage-cookbook gouache style with dark ink outline. New framing: an extreme close-up portrait. A perfect circle filled with the book's amber-brown cover itself; the face fills about 70 percent of the circle's width, centered; at the top of the circle a narrow strip of the cream page edges and the sage-green ribbon tip peek in, so it still reads as a book. The circle edge crops the cover. Same expression, same proportions of the face, not exaggerated, no googly eyes, just the face painted a little cleaner and with slightly clearer dark lines so it survives being shown very small. No arms, no spoon. Outside the circle pure flat white edge to edge. No text, no ring, no shadow.

Softer prompts ("a close-up of the upper part of the book") came back as the whole figure on a cream disc.

## The error page poses

Two poses for `frontend/src/routes/+error.svelte`, each an edit of `rezepte-mascot-original.jpg` with the same settings (`maintainCharacterConsistency: true`), generator model `gemini-nano-banana-2.1`. Neither is cut out: their loose pages and smoke are close to the ground's color, so the page shows each with its ground, as a card. `mise run //frontend:brand:export` moves that ground onto the app's background and writes them to `../lockups/rezepte-mascot-<pose>.webp` at 640 px.

**purpose**: Brand mascot pose for a recipe app's "page not found" / "something went wrong" error page

### `rezepte-mascot-not-found-original.jpg`

A first edit, then the spoon removed from it:

> Edit this illustration and keep the same cookbook character: same book, same amber-brown cover, same sage-green ribbon bookmark, same cream pages, same face style, same vintage-cookbook gouache style with dark ink outline, same flat cream background #f4ede2, same framing (full figure, centered, about 80% of the square). Change only the pose and expression: the book's cover is opened a little and the character peeks at its own fanned-out pages with one hand, while the other hand is raised palm up in a small shrug, the wooden spoon tucked under that arm. Expression: puzzled but good-humored, one eyebrow raised, a small crooked smile, as if saying "hm, that page isn't in me". Not sad, not cute, no blush, no sparkle highlights. No text, no question marks, no symbols.

> Edit this illustration and keep everything else exactly the same: same cookbook character, same pose, same hand lifting the page edge, same raised shrugging hand, same face and expression, same colors, same gouache style, same cream background #f4ede2, same framing. One change only: remove the wooden spoon completely; the arm that lifts the page simply lifts the page, nothing tucked under it. No text.

### `rezepte-mascot-error-original.jpg`

> Edit this illustration and keep the same cookbook character: same book, same amber-brown cover, same sage-green ribbon bookmark, same cream pages, same face style, same vintage-cookbook gouache style with dark ink outline, same flat cream background #f4ede2 edge to edge, same framing (full figure, centered, about 80% of the square). New scene: something just exploded on the stove. The book sits on the floor after being blown backwards, its top edge and the upper part of its cover blackened with soot, the page edges slightly singed and curled, a few wisps of gray smoke rising from its top; the sage ribbon is frizzled at the end. Beside it a small copper saucepan lies on its side, blackened inside, a thin curl of smoke coming out. The wooden spoon is still in one hand, its tip charred black. Face: soot smudges across the cover around the eyes, blinking, dazed, a sheepish lopsided grin with raised eyebrows, "oops, that went wrong", funny, not hurt, not scary, no fire, no flames, no blush, no sparkle highlights. Soft contact shadows. No text, no symbols, no motion lines.

## The dead public link pose

### `rezepte-mascot-link-expired-original.jpg`

For the page a stranger sees when a public recipe link has expired or never existed (`/s/<token>`). An edit of `rezepte-mascot-original.jpg` (`inputImagePaths`), `generate_image` of `mcp-image`, generator model `gemini-nano-banana-2.1`, `aspectRatio` `1:1`, `imageSize` `2K`, `maintainCharacterConsistency: true`, shown with its ground as a card like the error poses.

**purpose**: Brand mascot pose for a recipe app's "this shared link has expired" page

> Edit this illustration and keep the same cookbook character: same book, same amber-brown cover with the same face on the front cover, same sage-green ribbon bookmark, same cream pages, same face style, same vintage-cookbook gouache style with dark ink outline, same flat cream background #f4ede2 edge to edge, same framing (full figure, centered, about 80% of the square). Change only the pose and props: the character holds up a small classic wooden kitchen egg timer, an hourglass with a turned wooden frame, at eye level in one hand and looks at it; all of the sand has run into the lower bulb, the upper bulb is completely empty. The other hand is raised palm up in a small, good-natured shrug. Expression: amused and a little apologetic, one eyebrow raised, a small crooked smile, as if saying "ah, time's up". Not sad, not cute, no blush, no sparkle highlights. No wooden spoon. No text, no letters, no numbers, no clock face, no symbols, no motion lines. Soft contact shadow.

## The empty shopping lists pose

### `rezepte-mascot-shopping-original.jpg`

For the shopping lists overview while a person has no list yet (`NoteEmptyState` on `/lists`). An edit of `rezepte-mascot-original.jpg` with the same settings (`maintainCharacterConsistency: true`), generator model `gemini-nano-banana-2.1`, shown with its ground as a card like the error poses.

**purpose**: Brand mascot pose for a recipe app's empty shopping-lists page

> Edit this illustration and keep the same cookbook character: same book, same amber-brown cover, same sage-green ribbon bookmark, same cream pages, same face style, same vintage-cookbook gouache style with dark ink outline, same flat cream background #f4ede2 edge to edge, same framing (full figure, centered, about 80% of the square). Change only the pose and props: the character carries a small empty woven wicker shopping basket over one arm, and with the other hand holds up a short blank slip of cream paper and a little pencil, as if about to write down what to buy. Expression: cheerful, eager, one eyebrow slightly raised, a warm lopsided grin, "let's see what we need". The basket is empty. No wooden spoon. No text, no letters or scribbles on the paper, no symbols, no blush, no sparkle highlights. Soft contact shadow.

## The empty week pose

### `rezepte-mascot-plan-original.jpg`

For a plan's week while nothing is planned in it (`NoteEmptyState` on `/plans/<id>`). An edit of `rezepte-mascot-original.jpg` (`inputImagePaths`), `generate_image` of `mcp-image`, generator model `gemini-nano-banana-2.1`, `aspectRatio` `1:1`, `imageSize` `2K`, `maintainCharacterConsistency: true`, shown with its ground as a card like the shopping pose.

**purpose**: Brand mascot pose for a recipe app's empty meal plan (no meals planned this week yet)

> Edit this illustration and keep the same cookbook character: same book, same amber-brown cover, same sage-green ribbon bookmark, same cream pages, same face style, same vintage-cookbook gouache style with dark ink outline, same flat cream background #f4ede2 edge to edge, same framing (full figure, centered, about 80% of the square). Change only the pose and props: the character stands beside a simple wooden-framed cork pinboard showing a blank weekly grid of seven empty columns, and reaches up to pin a small cream recipe card onto the first column with a red push pin held between its fingers; two more blank recipe cards are tucked under its other arm. Expression: cheerful, focused, one eyebrow slightly raised, a warm lopsided grin, "let's plan the week". No wooden spoon. No text, no letters, no numbers, no day names, no scribbles on the cards or the board, no symbols, no blush, no sparkle highlights. Soft contact shadow.

## The empty recipe overview pose

### `rezepte-mascot-first-recipe-original.jpg`

For the recipe overview while the instance holds no recipe (`NoteEmptyState` on `/`). Two edits with the same settings (`maintainCharacterConsistency: true`), generator model `gemini-nano-banana-2.1`: the first of `rezepte-mascot-original.jpg`, the second of the first's result. A first try opened the book wide and moved the face onto the blank pages; the face belongs on the cover, so the cover only opens at a corner.

**purpose**: Brand mascot pose for a recipe app's empty recipe overview (no recipes yet)

> Edit this illustration and keep the same cookbook character exactly: same book, same amber-brown cover with the SAME FACE ON THE FRONT COVER (eyes, brows, lopsided grin stay on the brown cover), same sage-green ribbon bookmark, same cream pages, same vintage-cookbook gouache style with dark ink outline, same flat cream background #f4ede2 edge to edge, same framing (full figure, centered, about 80% of the square). Change only the pose and props: the character stands upright facing us and with one hand lifts the edge of its front cover a little away from the page block, like opening a door a crack, so a few blank cream pages are visible on the side; with the other hand it holds up a little pencil, inviting someone to write the first recipe. The wooden spoon is tucked under that arm. Expression: eager and welcoming, eyebrows raised, warm lopsided grin. The pages are blank. No text, no letters, no scribbles, no symbols, no blush, no sparkle highlights. Soft contact shadow.

> Edit this illustration and keep everything else exactly the same: same cookbook character, same face on the front cover, same expression, same raised right hand holding the little pencil, same lifted lower-right corner of the cover showing blank cream pages, same sage-green ribbon, same colors, same vintage gouache style with dark ink outline, same flat cream background #f4ede2 edge to edge, same framing. Two changes only: (1) remove the wooden spoon completely; (2) the other arm now reaches across in front of the body and its hand holds the lifted lower-right corner of its own cover, clearly peeling the cover open by itself so the blank pages beneath are visible. Only that one corner is open; the left side of the book stays closed. The pages are blank. No text, no letters, no scribbles, no symbols, no blush, no sparkle highlights.

## The "Who's cooking?" pose

### `rezepte-mascot-switch-hat-original.jpg`

For the header of "Who's cooking?" (`/switch`), where the people on a shared device pick who cooks: the book hands over the chef's hat. An edit of `rezepte-mascot-original.jpg` (`inputImagePaths`), `generate_image` of `mcp-image` 0.14, provider `gemini` (the server answered with model `gemini-nano-banana-2.1`), `aspectRatio` `1:1`, `imageSize` `2K`, `category` `illustration`, `maintainCharacterConsistency: true`. Unlike the card poses it is cut out like the master, since it stands on the page's ground in both themes: `rezepte-mascot-switch-hat.png` (Git LFS) is the painting with its ground flood-filled away from the four corners and trimmed, made once with ImageMagick:

```sh
magick rezepte-mascot-switch-hat-original.jpg -alpha set -fuzz 9% -fill none \
  -draw "color 0,0 floodfill" -draw "color 2047,0 floodfill" \
  -draw "color 0,2047 floodfill" -draw "color 2047,2047 floodfill" \
  -trim +repage rezepte-mascot-switch-hat.png
```

`mise run //frontend:brand:export` writes it as `../lockups/rezepte-mascot-switch.webp`, 640 px on its longer side. An earlier attempt with two wooden spoons was turned down by the owner as confusing.

**purpose**: Brand mascot pose for a recipe app's account switcher screen ("Who's cooking?"), handing the chef's hat to the next household member

> Edit this illustration and keep the same cookbook character, same face and friendly lopsided grin, same colors (amber-brown cover, sage-green ribbon, cream pages), same gouache style with subtle dark ink outline, same flat cream background #f4ede2, same framing. New pose: no wooden spoon at all. With both hands the character holds out a classic white pleated chef's hat (toque) toward the viewer, leaning slightly forward, as if handing the chef's hat over to the next cook: "your turn". Warm, inviting, clearly readable at small size. Full figure, centered, fills about 80% of the square. Absolutely nothing else in the image. No text.
