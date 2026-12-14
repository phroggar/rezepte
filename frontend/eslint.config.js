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
		// An e2e test waits on a signal, never on the clock, and awaits every
		// promise (Playwright's own advice).
		files: ['e2e/**/*.ts'],
		languageOptions: { parserOptions: { projectService: true } },
		rules: {
			'@typescript-eslint/no-floating-promises': 'error',
			'no-restricted-syntax': [
				'error',
				{
					selector: "CallExpression[callee.property.name='waitForTimeout']",
					message:
						'Wait on a signal: a web-first assertion, expect.poll, or frames() after a handled signal.'
				},
				{
					selector: "CallExpression[callee.object.name='test'][callee.property.name='setTimeout']",
					message: 'Split the test instead of giving it more time.'
				},
				{
					selector: "CallExpression[callee.object.name='test'][callee.property.name='slow']",
					message: 'Split the test instead of giving it more time.'
				},
				{
					selector: "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout']",
					message: 'Hold the answer on a promise the test releases; never sleep.'
				},
				{
					selector: "Literal[value='networkidle']",
					message: 'Wait for the response or the state, not for silence.'
				},
				{
					selector:
						'CallExpression[callee.property.name=/^is(Visible|Hidden|Checked|Enabled|Disabled|Editable)$/]',
					message:
						'Assert the state web-first, then branch on what the test knows (viewport, project).'
				},
				{
					selector:
						"CallExpression[callee.name='expect'] > AwaitExpression > CallExpression[callee.property.name=/^(evaluate|evaluateAll|boundingBox|textContent|innerText|innerHTML|getAttribute|inputValue|count|content)$/]",
					message: 'A value read once: expect.poll or toPass toward it.'
				},
				{
					selector: "Property[key.name='timeout'] > Literal",
					message: 'Name what is slow with a constant from helpers.ts; never tighten a budget.'
				},
				{
					selector: "Property[key.name='force'][value.value=true]",
					message: 'Say why the actionability check is skipped.'
				}
			]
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
