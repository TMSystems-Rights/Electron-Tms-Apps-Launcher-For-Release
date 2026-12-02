/**
 * このリポジトリの JavaScript と TypeScript の ESLint ルールを定義する
 * HTML と CSS の整形は scripts/format-renderer-assets.mjs が行う
 * @file
 */
// @ts-check

import GLOBALS from 'globals';
import JS from '@eslint/js';
import JSDOC from 'eslint-plugin-jsdoc';
import ALIGN_ASSIGNMENTS from '@tms/eslint-plugin-align-assignments';
import TSESLINT from 'typescript-eslint';

/** @type {import('eslint').Linter.RulesRecord} */
const BASE_RULES = {
	'no-var': 'error',
	eqeqeq: ['error', 'always'],
	'dot-location': ['error', 'property'],
	'comma-style': 'off',
	'spaced-comment': ['error', 'always'],
	'no-eval': 'error',
	'no-implied-eval': 'error',
	'no-labels': 'error',
	'no-new-wrappers': 'error',
	'no-floating-decimal': 'error',
	'no-func-assign': 'error',
	'comma-dangle': 'off',
	'no-path-concat': 'error',
	'no-proto': 'error',
	'jsdoc/require-jsdoc': [
		'error',
		{
			require: {
				FunctionDeclaration: true,
				MethodDefinition: true,
				ClassDeclaration: true,
				ArrowFunctionExpression: true,
				FunctionExpression: true
			}
		}
	],
	semi: ['error', 'always'],
	'semi-spacing': ['error', { after: true, before: false }],
	'semi-style': ['error', 'last'],
	'no-extra-semi': 'error',
	'no-unexpected-multiline': 'error',
	'no-unreachable': 'error',
	'no-irregular-whitespace': [
		'error',
		{
			skipStrings: true,
			skipComments: true,
			skipRegExps: true,
			skipTemplates: true
		}
	],
	'align-assignments/align-assignments': 'error',
	indent: ['error', 'tab', { SwitchCase: 1 }],
	'brace-style': ['error', '1tbs'],
	'object-curly-spacing': ['error', 'always'],
	'array-bracket-spacing': ['error', 'never'],
	'comma-spacing': 'off',
	'keyword-spacing': ['error', { before: true, after: true }],
	'space-before-blocks': 'error',
	'space-before-function-paren': [
		'error',
		{
			anonymous: 'always',
			named: 'never',
			asyncArrow: 'always'
		}
	],
	'no-undef': 'error',
	'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }]
};

export default [
	{
		ignores: ['node_modules/**', 'dist/**', 'release/**', '**/*.min.js', 'main.js']
	},
	{
		files: ['**/*.js', '**/*.mjs'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'module',
			globals: {
				...GLOBALS.browser,
				...GLOBALS.node,
				launcherApi: 'readonly'
			}
		},
		plugins: {
			jsdoc: JSDOC,
			'align-assignments': ALIGN_ASSIGNMENTS
		},
		rules: {
			...JS.configs.recommended.rules,
			...BASE_RULES,
			strict: ['warn', 'global']
		}
	},
	{
		files: ['src/renderer/common/**/*.js'],
		languageOptions: {
			sourceType: 'script',
			globals: {
				...GLOBALS.browser,
				launcherApi: 'readonly'
			}
		}
	},
	{
		files: ['src/renderer/main-view/**/*.js', 'src/renderer/modal-edit/**/*.js', 'src/renderer/modal-settings/**/*.js'],
		languageOptions: {
			sourceType: 'script',
			globals: {
				...GLOBALS.browser,
				launcherApi: 'readonly',
				TMS_AL_COMMON: 'readonly',
				TMS_AL: 'readonly'
			}
		}
	},
	{
		files: ['src/renderer/modal-settings/**/*.js'],
		rules: {
			'align-assignments/align-assignments': 'off'
		}
	},
	...TSESLINT.configs.recommended.map((config) => ({
		...config,
		files: ['src/main/**/*.ts', 'src/preload/**/*.ts']
	})),
	{
		files: ['src/main/**/*.ts', 'src/preload/**/*.ts'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'module',
			globals: GLOBALS.node
		},
		plugins: {
			jsdoc: JSDOC,
			'align-assignments': ALIGN_ASSIGNMENTS
		},
		rules: {
			...BASE_RULES,
			'@typescript-eslint/no-require-imports': 'off',
			'no-undef': 'off',
			'no-unused-vars': 'off',
			'@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }]
		}
	}
];
