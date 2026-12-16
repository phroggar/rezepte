# Contributing to Rezepte

Thanks for wanting to help. Rezepte is a small project with one maintainer, so the right channel makes the difference between a quick answer and a long wait.

## Where things go

| You have | Go to |
|---|---|
| A bug: something does not work as the [documentation](https://getrezepte.app/) says | [Open a bug report](https://github.com/s-frei/rezepte/issues/new/choose). Two fields are enough; the version, your device and a screenshot help find it faster |
| An idea or a feature wish | [Ideas in Discussions](https://github.com/s-frei/rezepte/discussions/categories/ideas), where we talk about whether and how |
| A question about installing or using Rezepte | [Q&A in Discussions](https://github.com/s-frei/rezepte/discussions/categories/q-a) |
| A security problem | **Not an issue.** See [SECURITY.md](SECURITY.md) |
| A new interface language | [Add a language](https://getrezepte.app/contributing/add-a-language/) - a pull request is welcome right away |

## From idea to change

An idea we decide to build becomes an issue that describes the plan. When it changes what people see, mockups come first: they are attached to the issue, and the work on the UI starts once we agree on how it should look. A larger feature can land in several pull requests that all point at that one issue.

## Pull requests

Translations can come as a pull request without asking first. For anything else, start with an issue or a discussion, so we agree on the change before you spend time on it - a pull request that arrives unannounced may not fit where Rezepte is going.

When you do open one:

- Base it on `develop`, not `main`. `main` only moves with releases.
- Link the issue: `Closes #12`, or `Part of #12` when more pull requests follow. The template gives the description its outline - what and why, the technical changes, screenshots for anything visible, how to check it; delete what does not apply.
- Install the toolchain with [mise](https://mise.jdx.dev): `mise trust && mise install && mise run setup`. Every tool comes from there.
- `mise run check` must pass. It is the same gate CI runs.
- Read [`AGENTS.md`](AGENTS.md) first. It lists the rules the codebase follows - American English everywhere, UI texts in both `frontend/messages/en.json` and `de.json`, commit message format - and links the developer notes in [`docs/memory/content/`](docs/memory/content/index.mdx), which explain how the parts fit together and why.

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE), like the rest of Rezepte.
