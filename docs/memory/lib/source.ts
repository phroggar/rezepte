import { loader, llms } from 'fumadocs-core/source';
import { defineDocs } from 'fumadocs-mdx/macro';

// Agent-memory content lives in docs/memory/content and is the only
// collection of this app; the end-user docs are a separate site in
// docs/user. `async: false` loads every page up front, so `page.data.body`,
// `toc` and `structuredData` (which the search index reads) are there without
// a `load()`; the static export renders every page anyway.
export const docs = defineDocs({
	dir: 'content',
	docs: { async: false }
});

export const source = loader({
	baseUrl: '/',
	source: docs.toFumadocsSource()
});

export const docsLlms = llms(source, {
	renderPage: async (page) =>
		`# ${page.data.title} (${page.url})\n\n${await page.data.getText('processed')}`
});
