import { defineConfig } from 'fumadocs-mdx/config';
import { remarkMdxMermaid } from 'fumadocs-core/mdx-plugins';

// Global MDX options only; the collection itself is declared in lib/source.ts
// with fumadocs-mdx's macro API.
export default defineConfig({
	mdxOptions: {
		remarkPlugins: [remarkMdxMermaid]
	}
});
