import type { Options, Plugin } from 'prettier';

import { api } from '../lib/api';

export type FormatOutcome =
    { error: string; kind: 'error' } | { kind: 'none' } | { kind: 'text'; text: string };

const PARSERS: Record<string, string> = {
    cjs: 'babel',
    css: 'css',
    cts: 'typescript',
    js: 'babel',
    json: 'json',
    jsonc: 'json',
    jsx: 'babel',
    markdown: 'markdown',
    md: 'markdown',
    mjs: 'babel',
    mts: 'typescript',
    scss: 'scss',
    ts: 'typescript',
    tsx: 'typescript',
    yaml: 'yaml',
    yml: 'yaml',
};

const HOST_FORMATTED = new Set(['go', 'py', 'pyi', 'rs']);

let prettier: null | Promise<{
    format: (text: string, options: Options) => Promise<string>;
    plugins: Plugin[];
}> = null;

/** The folder's Prettier settings, or null when the folder doesn't use Prettier. */
export type PrettierConfig = null | Options;

export function canFormat(path: string): boolean {
    const extension = extensionOf(path);

    return extension in PARSERS || HOST_FORMATTED.has(extension);
}

export async function format(
    path: string,
    text: string,
    prettierConfig: PrettierConfig,
    indent: { size: number; tabs: boolean },
): Promise<FormatOutcome> {
    const extension = extensionOf(path);

    if (HOST_FORMATTED.has(extension)) {
        const outcome = await api.formatFile(path, text);

        if (outcome.kind === 'text') {
            return outcome;
        }

        if (outcome.kind === 'failed') {
            return { error: outcome.message, kind: 'error' };
        }

        return { kind: 'none' };
    }

    const parser = PARSERS[extension];

    if (!parser || prettierConfig === null) {
        return { kind: 'none' };
    }

    try {
        const { format: run, plugins } = await loadPrettier();
        const formatted = await run(text, {
            endOfLine: 'lf',
            tabWidth: indent.size,
            useTabs: indent.tabs,
            ...prettierConfig,
            filepath: path,
            parser,
            plugins,
        });

        return { kind: 'text', text: formatted };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        return { error: `Prettier: ${message.split('\n')[0]}`, kind: 'error' };
    }
}

export async function readPrettierConfig(
    read: (path: string) => Promise<null | string>,
): Promise<PrettierConfig> {
    for (const name of ['.prettierrc', '.prettierrc.json']) {
        const text = await read(name);

        if (text === null) {
            continue;
        }

        try {
            return withoutPlugins(JSON.parse(text));
        } catch {
            return {};
        }
    }

    const manifest = await read('package.json');

    if (manifest === null) {
        return null;
    }

    try {
        const pkg = JSON.parse(manifest);

        if (typeof pkg.prettier === 'object' && pkg.prettier) {
            return withoutPlugins(pkg.prettier);
        }

        const uses = pkg.devDependencies?.prettier ?? pkg.dependencies?.prettier;

        return uses ? {} : null;
    } catch {
        return null;
    }
}

function extensionOf(path: string): string {
    const name = path.split('/').pop() ?? '';

    return name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
}

function loadPrettier() {
    prettier ??= Promise.all([
        import('prettier/standalone'),
        import('prettier/plugins/babel'),
        import('prettier/plugins/estree'),
        import('prettier/plugins/typescript'),
        import('prettier/plugins/markdown'),
        import('prettier/plugins/postcss'),
        import('prettier/plugins/yaml'),
    ]).then(([core, ...plugins]) => ({ format: core.format, plugins: plugins as Plugin[] }));

    return prettier;
}

// The editor bundles Prettier's own parsers; a project's plugins can't load here.
function withoutPlugins(options: Record<string, unknown>): Options {
    const { overrides: _overrides, plugins: _plugins, ...rest } = options;

    return rest as Options;
}
