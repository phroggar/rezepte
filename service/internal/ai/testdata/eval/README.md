# Evaluation pages

Test pages for `mise run ai:eval`, which measures a model on recipe pages.
Each is scaled to the size the app sends (long edge 1600 px, JPEG quality 0.85) and carries no EXIF data.

| Image | What it is |
| --- | --- |
| `omas-apfelkuchen.jpg` | A printed single-column page |
| `omas-apfelkuchen-handschrift.jpg` | A handwritten recipe card |

Source: both are AI-generated test images made for this project with a Gemini image model. They contain no third-party content. License: the same as the repository.

A two-column page is not available yet. Real photos by the owner may join later.

`--mode text` reads `<image>.txt` next to each image (the text tesseract recognizes). An image without one is skipped.

`pages.json` says what each image shows: its `title` and, with `noDescription`, that it has no description. Each image sent alone (without `--all`) that has a case is checked: the title as printed, no description the page lacks, nothing marked estimated. Neither page has a description.

`--source own` sends each case in `own.json` as a member's own text instead of the pages and checks the recipe: only the ingredients the text names, no amount it does not state (`noAmount`), no servings, time or tags it does not state, the title as meant, and one step per instruction the text gives (`steps`; none for a text without instructions). The cases are in the member’s language or, under “another language”, in the other one, so the title and stems check the answer’s language. The cases are written for this project.
