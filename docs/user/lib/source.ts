import { loader, llms } from 'fumadocs-core/source';
import { openapiPlugin } from 'fumadocs-openapi/server';
import { lucideIconsPlugin } from 'fumadocs-core/source/plugins/lucide-icons';
import { pageSchema } from 'fumadocs-core/source/schema';
import { defineDocs } from 'fumadocs-mdx/macro';
import { z } from 'zod';
import { SITE_URL } from '@/lib/shared';
import { ROLE_LABEL } from '@/components/audience';

// Pages generated from the OpenAPI document live under this prefix. They are
// real files in content/api/reference/, but their body is a single
// <OpenAPIPage> tag, so anything that wants text out of them needs the branch
// in `renderPage` below rather than the page itself.
export const API_REFERENCE_PREFIX = '/api/reference';

// End-user content lives in docs/user/content and is the only collection of
// this app; the agent memory is a separate site in docs/memory. `async: false`
// loads every page up front, so `page.data.body`, `toc` and `structuredData`
// (which the search index reads) are there without a `load()`; the static
// export renders every page anyway.
export const docs = defineDocs({
	dir: 'content',
	docs: {
		async: false,
		// Two fields only the changelog pages use (content/(releases)/changelog/): the
		// release date, and what someone running an instance must do before
		// upgrading. mise/lib/release/ writes and reads the same fields.
		// `audience` marks a page that is not for everyone; components/audience.tsx
		// turns it into the mark beside the page's name and title.
		schema: pageSchema.extend({
			date: z.coerce.date().optional(),
			upgrade: z.string().optional(),
			// Outside contributors; only the GitHub release body shows them.
			thanks: z.array(z.string()).optional(),
			audience: z.enum(['admin', 'owner']).optional(),
			// The release a page is new or much changed in, like v1.3.0; the
			// sidebar marks it while that release is in the newest minor line.
			new: z.string().regex(/^v\d+\.\d+\.\d+$/).optional()
		})
	}
});

export const source = loader({
	baseUrl: '/',
	source: docs.toFumadocsSource(),
	// lucideIconsPlugin turns the `icon` names in meta.json (Lucide's) into the
	// icons the section tabs show; openapiPlugin adds the HTTP method badge to
	// each generated page in the page tree.
	plugins: [lucideIconsPlugin(), openapiPlugin()]
});

// The loader's URLs are root-relative ("/guide"), which a browser resolves
// against the page but an assistant handed /llms.txt as text cannot. Everything
// the llms routes serve goes through this, so a Markdown link always names the
// full address.
export function absoluteLinks(markdown: string): string {
	return markdown.replaceAll('](/', `](${SITE_URL}`);
}

export const docsLlms = llms(source, {
	renderPage: async (page) => {
		// fumadocs-openapi renders through a React component, so a generated
		// page carries no prose: `getText('processed')` would return the
		// component call, not the endpoints. Name the page and point at the
		// document instead - it is the machine-readable form anyway, and it is
		// what a reader of these routes actually wants.
		if (page.url.startsWith(API_REFERENCE_PREFIX)) {
			return [
				`# ${page.data.title} (${SITE_URL}${page.url.slice(1)})`,
				'',
				`The endpoints of this page are defined in the OpenAPI document: ${SITE_URL}openapi.json`,
				''
			].join('\n');
		}
		// A changelog page's upgrade notice is frontmatter, rendered by page.tsx;
		// without this line the Markdown view would silently drop it.
		const upgrade = page.data.upgrade ? `> **Before you upgrade:** ${page.data.upgrade}\n\n` : '';
		// The audience is a badge in the page chrome, which the Markdown view has
		// none of; a line keeps it.
		const audience = page.data.audience ? `> **${ROLE_LABEL[page.data.audience]}.**\n\n` : '';
		// An empty <span id> keeps a renamed heading's old anchor working in the
		// browser (conventions/user-docs.mdx); as text it is noise.
		const body = (await page.data.getText('processed')).replace(/^<span id="[^"]+" \/>\n\n?/gm, '');
		const text = `${audience}${upgrade}${body}`;
		return `# ${page.data.title} (${SITE_URL}${page.url.slice(1)})\n\n${absoluteLinks(text)}`;
	}
});
