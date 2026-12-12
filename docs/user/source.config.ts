import { defineConfig, defineDocs } from 'fumadocs-mdx/config';
import { remarkMdxMermaid } from 'fumadocs-core/mdx-plugins';
import { pageSchema } from 'fumadocs-core/source/schema';
import { z } from 'zod';

// End-user content lives in docs/user/content and is the only collection of
// this app; the agent memory is a separate site in docs/.
export const docs = defineDocs({
	dir: 'content',
	docs: {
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
		}),
		postprocess: { includeProcessedMarkdown: true }
	}
});

export default defineConfig({
	mdxOptions: {
		remarkPlugins: [remarkMdxMermaid],
		// Fumadocs defaults to github-light/github-dark, whose cool grays and
		// blues sit oddly on the warm paper of the Rezepte palette. Vitesse is
		// muted and warm-leaning; only its syntax colors are used, because the
		// code block's surface comes from `fd-card`. `defaultColor: false` is
		// part of the default and has to be repeated: passing `themes` replaces
		// the defaults wholesale, and without it Shiki emits fixed colors
		// instead of the --shiki-light/--shiki-dark variables that dark mode
		// reads.
		rehypeCodeOptions: {
			themes: { light: 'vitesse-light', dark: 'vitesse-dark' },
			defaultColor: false
		}
	}
});
