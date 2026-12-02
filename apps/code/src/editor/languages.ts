import type { Extension } from '@codemirror/state';

import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { yaml } from '@codemirror/lang-yaml';
import { LanguageDescription } from '@codemirror/language';

export interface Language {
    extension: () => Extension;
    name: string;
}

const typescript = { extension: () => javascript({ typescript: true }), name: 'TypeScript' };
const tsx = {
    extension: () => javascript({ jsx: true, typescript: true }),
    name: 'TypeScript JSX',
};
const js = { extension: () => javascript(), name: 'JavaScript' };
const jsx = { extension: () => javascript({ jsx: true }), name: 'JavaScript JSX' };
const rustLanguage = { extension: () => rust(), name: 'Rust' };
const goLanguage = { extension: () => go(), name: 'Go' };
const pythonLanguage = { extension: () => python(), name: 'Python' };
const jsonLanguage = { extension: () => json(), name: 'JSON' };
const cssLanguage = { extension: () => css(), name: 'CSS' };
const yamlLanguage = { extension: () => yaml(), name: 'YAML' };

const CODE_BLOCKS = [
    LanguageDescription.of({
        alias: ['ts'],
        name: 'typescript',
        support: javascript({ typescript: true }),
    }),
    LanguageDescription.of({
        alias: ['tsx'],
        name: 'tsx',
        support: javascript({ jsx: true, typescript: true }),
    }),
    LanguageDescription.of({
        alias: ['js', 'jsx'],
        name: 'javascript',
        support: javascript({ jsx: true }),
    }),
    LanguageDescription.of({ alias: ['rs'], name: 'rust', support: rust() }),
    LanguageDescription.of({ alias: ['golang'], name: 'go', support: go() }),
    LanguageDescription.of({ alias: ['py'], name: 'python', support: python() }),
    LanguageDescription.of({ alias: ['jsonc'], name: 'json', support: json() }),
    LanguageDescription.of({ alias: ['yml'], name: 'yaml', support: yaml() }),
    LanguageDescription.of({ name: 'css', support: css() }),
];

const markdownLanguage = {
    extension: () => markdown({ codeLanguages: CODE_BLOCKS }),
    name: 'Markdown',
};

const BY_EXTENSION: Record<string, Language> = {
    cjs: js,
    css: cssLanguage,
    cts: typescript,
    go: goLanguage,
    js: js,
    json: jsonLanguage,
    jsonc: jsonLanguage,
    jsx: jsx,
    markdown: markdownLanguage,
    md: markdownLanguage,
    mdx: markdownLanguage,
    mjs: js,
    mts: typescript,
    py: pythonLanguage,
    pyi: pythonLanguage,
    rs: rustLanguage,
    ts: typescript,
    tsx: tsx,
    yaml: yamlLanguage,
    yml: yamlLanguage,
};

export function languageFor(path: string): Language | null {
    const name = path.split('/').pop() ?? '';
    const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';

    if (name === 'go.mod' || name === 'go.sum') {
        return null;
    }

    return BY_EXTENSION[extension] ?? null;
}
