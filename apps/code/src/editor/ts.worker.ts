/// <reference lib="webworker" />
// The language service reads files synchronously and a worker can't: a request touching a file
// it doesn't hold answers `need`, and the main thread reads those files and asks again.
import ts from 'typescript';

import type { TsRequest, TsResponse } from './typescript';

const LIB_ROOT = '/__lib__/';
const libs = import.meta.glob<string>('../../../../node_modules/typescript/lib/lib.*.d.ts', {
    eager: true,
    import: 'default',
    query: '?raw',
});
const libTexts = new Map<string, string>();

for (const [path, text] of Object.entries(libs)) {
    libTexts.set(LIB_ROOT + path.slice(path.lastIndexOf('/') + 1), text);
}

const DEFAULTS: ts.CompilerOptions = {
    allowImportingTsExtensions: true,
    allowJs: true,
    esModuleInterop: true,
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
};

/** Files read from disk or an open buffer, by worker path ("/src/a.ts"). */
const known = new Map<string, { text: string; version: number }>();
/** Paths read from disk that don't exist (or can't be read). */
const missing = new Set<string>();
/** Paths the current request asked for and the worker doesn't have yet. */
let wanted = new Set<string>();
const roots = new Set<string>();
let options: ts.CompilerOptions = DEFAULTS;
let projectVersion = 0;
/** Files arrived or vanished since the last answer, so earlier module lookups may be wrong. */
let resolutionsStale = false;

const lookup = (path: string): 'known' | 'missing' | 'wanted' => {
    if (known.has(path) || libTexts.has(path)) {
        return 'known';
    }

    if (missing.has(path)) {
        return 'missing';
    }

    wanted.add(path);

    return 'wanted';
};

const textOf = (path: string): string | undefined =>
    known.get(path)?.text ?? libTexts.get(path) ?? undefined;

// `hasInvalidatedResolutions` is honoured by the language service but missing from its public type.
const host: ts.LanguageServiceHost & { hasInvalidatedResolutions: (path: string) => boolean } = {
    directoryExists: (path) => {
        const prefix = path.endsWith('/') ? path : `${path}/`;

        if (prefix === LIB_ROOT || prefix === '/') {
            return true;
        }

        for (const file of known.keys()) {
            if (file.startsWith(prefix)) {
                return true;
            }
        }

        // Unknown folders are assumed to exist; the files probed inside them are then asked for.
        return true;
    },
    fileExists: (path) => lookup(path) === 'known',
    getCompilationSettings: () => options,
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: (settings) => LIB_ROOT + ts.getDefaultLibFileName(settings),
    getDirectories: () => [],
    getProjectVersion: () => String(projectVersion),
    getScriptFileNames: () => [...roots],
    getScriptSnapshot: (path) => {
        if (lookup(path) !== 'known') {
            return undefined;
        }

        return ts.ScriptSnapshot.fromString(textOf(path)!);
    },
    getScriptVersion: (path) => String(known.get(path)?.version ?? 0),
    hasInvalidatedResolutions: () => resolutionsStale,
    readFile: (path) => (lookup(path) === 'known' ? textOf(path) : undefined),
    useCaseSensitiveFileNames: () => true,
};

const service = ts.createLanguageService(host, ts.createDocumentRegistry());

function readConfig(text: string): void {
    const parsed = ts.parseConfigFileTextToJson('/tsconfig.json', text);
    const compilerOptions = (parsed.config as { compilerOptions?: object } | undefined)
        ?.compilerOptions;
    const converted = ts.convertCompilerOptionsFromJson(compilerOptions ?? {}, '/');

    options = { ...DEFAULTS, ...converted.options, noEmit: true };
    projectVersion++;
}

function setFile(path: string, text: null | string): void {
    const current = known.get(path);

    if (text === null) {
        if (current || !missing.has(path)) {
            known.delete(path);
            missing.add(path);
            projectVersion++;
            resolutionsStale = true;
        }

        return;
    }

    if (current?.text === text) {
        return;
    }

    known.set(path, { text, version: (current?.version ?? 0) + 1 });
    missing.delete(path);
    projectVersion++;

    if (!current) {
        resolutionsStale = true;
    }
}

const flatten = (text: string | ts.DiagnosticMessageChain): string =>
    ts.flattenDiagnosticMessageText(text, '\n');

function answer(request: TsRequest): unknown {
    const path = `/${'path' in request ? request.path : ''}`;

    switch (request.kind) {
        case 'close':
            roots.delete(path);
            projectVersion++;

            return null;

        case 'completionDetails': {
            const details = service.getCompletionEntryDetails(
                path,
                request.pos,
                request.name,
                undefined,
                request.source,
                undefined,
                undefined,
            );

            return details
                ? {
                      documentation: ts.displayPartsToString(details.documentation),
                      signature: ts.displayPartsToString(details.displayParts),
                  }
                : null;
        }

        case 'completions': {
            const completions = service.getCompletionsAtPosition(path, request.pos, {
                includeAutomaticOptionalChainCompletions: true,
                includeCompletionsWithInsertText: true,
            });

            return completions
                ? {
                      entries: completions.entries.slice(0, 1500).map((entry) => ({
                          insertText: entry.insertText,
                          kind: entry.kind,
                          name: entry.name,
                          sortText: entry.sortText,
                          source: entry.source,
                      })),
                  }
                : null;
        }

        case 'config':
            readConfig(request.text);

            return null;

        case 'definition': {
            const definitions = service.getDefinitionAtPosition(path, request.pos) ?? [];
            const first = definitions[0];

            return first ? location(first) : null;
        }

        case 'diagnostics': {
            const diagnostics = [
                ...service.getSyntacticDiagnostics(path),
                ...service.getSemanticDiagnostics(path),
            ];

            return diagnostics.map((diagnostic) => ({
                code: diagnostic.code,
                from: diagnostic.start ?? 0,
                message: flatten(diagnostic.messageText),
                severity:
                    diagnostic.category === ts.DiagnosticCategory.Error
                        ? 'error'
                        : diagnostic.category === ts.DiagnosticCategory.Warning
                          ? 'warning'
                          : 'info',
                to: (diagnostic.start ?? 0) + (diagnostic.length ?? 0),
            }));
        }

        case 'files':
            for (const [file, text] of request.files) {
                setFile(`/${file}`, text);
            }

            return null;
        case 'forget':
            for (const file of request.paths) {
                // An open buffer is the truth for its file, whatever is on disk.
                if (roots.has(`/${file}`)) {
                    continue;
                }

                if (known.delete(`/${file}`) || missing.delete(`/${file}`)) {
                    projectVersion++;
                }
            }

            return null;

        case 'hover': {
            const info = service.getQuickInfoAtPosition(path, request.pos);

            if (!info) {
                return null;
            }

            const definition = service.getDefinitionAtPosition(path, request.pos)?.[0];

            return {
                definition: definition ? location(definition) : null,
                documentation: ts.displayPartsToString(info.documentation),
                from: info.textSpan.start,
                signature: ts.displayPartsToString(info.displayParts),
                tags: (info.tags ?? []).map(
                    (tag) =>
                        `@${tag.name}${tag.text ? ` ${ts.displayPartsToString(tag.text)}` : ''}`,
                ),
                to: info.textSpan.start + info.textSpan.length,
            };
        }

        case 'open':
            roots.add(path);
            setFile(path, request.text);

            return null;
    }
}

function location(span: { fileName: string; textSpan: ts.TextSpan }): {
    column: number;
    line: number;
    path: null | string;
} {
    const before = (textOf(span.fileName) ?? '').slice(0, span.textSpan.start);
    const line = before.split('\n').length;
    const column = before.length - before.lastIndexOf('\n');

    return {
        column,
        line,
        path: span.fileName.startsWith(LIB_ROOT) ? null : span.fileName.slice(1),
    };
}

self.onmessage = (event: MessageEvent<{ id: number; request: TsRequest }>) => {
    const { id, request } = event.data;
    let response: TsResponse;

    wanted = new Set();

    try {
        const result = answer(request);
        const need = [...wanted]
            .filter((path) => !path.startsWith(LIB_ROOT))
            .map((path) => path.slice(1));

        if (!need.length && request.kind !== 'files' && request.kind !== 'open') {
            resolutionsStale = false;
        }

        response = need.length ? { id, need } : { id, result };
    } catch (error) {
        response = { error: String(error), id };
    }

    self.postMessage(response);
};
