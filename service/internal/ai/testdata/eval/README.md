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

`--source own` sends each case in `own.json` as a member's own text instead of the pages and checks the recipe: only the ingredients the text names, none estimated, no servings, time or tags it does not state, the title as meant, and steps. The cases are written for this project.
