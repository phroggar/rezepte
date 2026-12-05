import prettier from 'eslint-config-prettier';
import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import ts from 'typescript-eslint';
import designGate from './eslint/design-gate.js';

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	js.configs.recommended,
	ts.configs.recommended,
	svelte.configs.recommended,
	prettier,
	svelte.configs.prettier,
	{
		rules: {
			// typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
			// see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
			'no-undef': 'off'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser
			}
		}
	},
	{
		// The design language's mechanical rules; ui/ is where the language is defined.
		files: ['src/**/*.svelte'],
		plugins: { design: designGate },
		rules: {
			'design/banned-utilities': 'error',
			'design/button-geometry': 'error',
			'design/dialog-root': 'error',
			'design/outline-trap': 'error',
			'design/no-media-query': 'error',
			'design/native-field-limits': 'error',
			'design/raw-button-look': 'error'
		}
	},
	{
		files: ['src/lib/components/ui/**'],
		rules: {
			'design/dialog-root': 'off',
			'design/raw-button-look': 'off',
			'design/no-media-query': 'off'
		}
	}
);
