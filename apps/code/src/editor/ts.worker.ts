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
/** Every script in the folder, added once references or rename need the whole project. */
const projectRoots = new Set<string>();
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

interface Project {
    options: ts.CompilerOptions;
    service: ts.LanguageService;
}

/** Thrown when a request needs files the worker hasn't been given yet; `wanted` names them. */
class Pending extends Error {}

const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json'];
const registry = ts.createDocumentRegistry();
/** The nearest tsconfig of each folder ("" for none), once every candidate has been read. */
const configOf = new Map<string, string>();
/** A language service per tsconfig, as tsserver keeps one per project. */
const projects = new Map<string, Project>();
/** The files the configs were read from, extended ones included. */
const configFiles = new Set<string>();

const isConfig = (path: string): boolean =>
    configFiles.has(path) || CONFIG_NAMES.some((name) => path.endsWith(`/${name}`));

/** The tsconfig that governs `file`: the nearest one in its folder or above, as tsc finds it. */
function configFor(file: string): string {
    const folder = file.slice(0, file.lastIndexOf('/') + 1);
    const cached = configOf.get(folder);

    if (cached !== undefined) {
        return cached;
    }

    const folders: string[] = [];

    for (let current = folder; current; current = parentOf(current)) {
        folders.push(current);
    }

    // Every candidate is looked up before deciding, so a cold start asks for all of them in one round.
    const states = folders.map((current) =>
        CONFIG_NAMES.map((name) => [current + name, lookup(current + name)] as const),
    );
    let found = '';

    search: for (const candidates of states) {
        for (const [candidate, state] of candidates) {
            if (state === 'wanted') {
                throw new Pending();
            }

            if (state === 'known') {
                found = candidate;
                break search;
            }
        }
    }

    configOf.set(folder, found);

    return found;
}

function hostFor(config: string, options: ts.CompilerOptions): ts.LanguageServiceHost {
    // `hasInvalidatedResolutions` is honoured by the language service but missing from its public type.
    const host: ts.LanguageServiceHost & { hasInvalidatedResolutions: () => boolean } = {
        directoryExists: () => true,
        fileExists: (path) => lookup(path) === 'known',
        getCompilationSettings: () => options,
        getCurrentDirectory: () => (config ? parentOf(config) : '/'),
        getDefaultLibFileName: (settings) => LIB_ROOT + ts.getDefaultLibFileName(settings),
        getDirectories: () => [],
        getProjectVersion: () => String(projectVersion),
        getScriptFileNames: () =>
            [...new Set([...roots, ...projectRoots])].filter((file) => {
                try {
                    return configFor(file) === config;
                } catch {
                    return false;
                }
            }),
        getScriptSnapshot: (path) =>
            lookup(path) === 'known' ? ts.ScriptSnapshot.fromString(textOf(path)!) : undefined,
        getScriptVersion: (path) => String(known.get(path)?.version ?? 0),
        hasInvalidatedResolutions: () => resolutionsStale,
        readFile: (path) => (lookup(path) === 'known' ? textOf(path) : undefined),
        useCaseSensitiveFileNames: () => true,
    };

    return host;
}

/** "/a/b/" → "/a/", and "/" → "". */
function parentOf(folder: string): string {
    const trimmed = folder.endsWith('/') ? folder.slice(0, -1) : folder;

    return trimmed ? trimmed.slice(0, trimmed.lastIndexOf('/') + 1) : '';
}

function project(config: string): Project {
    const existing = projects.get(config);

    if (existing) {
        return existing;
    }

    const options = config ? readConfig(config) : DEFAULTS;
    const created = {
        options,
        service: ts.createLanguageService(hostFor(config, options), registry),
    };

    projects.set(config, created);

    return created;
}

/** The config's options with `extends` followed and paths taken from its own folder, as tsc reads them. */
function readConfig(config: string): ts.CompilerOptions {
    const before = wanted.size;
    const json: unknown = ts.parseConfigFileTextToJson(config, textOf(config) ?? '').config ?? {};
    const parsed = ts.parseJsonConfigFileContent(
        json,
        {
            fileExists: (path) => lookup(path) === 'known',
            readDirectory: () => [],
            readFile: (path) => {
                configFiles.add(path);

                return lookup(path) === 'known' ? textOf(path) : undefined;
            },
            useCaseSensitiveFileNames: true,
        },
        parentOf(config),
        undefined,
        config,
    );

    configFiles.add(config);

    if (wanted.size > before) {
        throw new Pending();
    }

    return { ...DEFAULTS, ...parsed.options, noEmit: true };
}

function resetProjects(): void {
    projects.forEach((existing) => existing.service.dispose());
    projects.clear();
    configOf.clear();
    configFiles.clear();
}

function setFile(path: string, text: null | string): void {
    const current = known.get(path);

    if (isConfig(path) && (current ? current.text !== text : text !== null && missing.has(path))) {
        resetProjects();
    }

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

interface WorkerEdit {
    end: { character: number; line: number };
    newText: string;
    path: string;
    start: { character: number; line: number };
}

function answer(request: TsRequest): unknown {
    const path = `/${'path' in request ? request.path : ''}`;
    const service = (): ts.LanguageService => project(configFor(path)).service;

    switch (request.kind) {
        case 'close':
            roots.delete(path);
            projectVersion++;

            return null;

        case 'codeActions': {
            const diagnostics = [
                ...service().getSyntacticDiagnostics(path),
                ...service().getSemanticDiagnostics(path),
            ].filter(
                (diagnostic) =>
                    diagnostic.start !== undefined &&
                    diagnostic.start <= request.to &&
                    diagnostic.start + (diagnostic.length ?? 0) >= request.from,
            );
            const actions: { edits: WorkerEdit[]; title: string }[] = [];
            const seen = new Set<string>();

            for (const diagnostic of diagnostics) {
                const start = diagnostic.start ?? 0;
                const fixes = service().getCodeFixesAtPosition(
                    path,
                    start,
                    start + (diagnostic.length ?? 0),
                    [diagnostic.code],
                    FORMAT,
                    PREFERENCES,
                );

                for (const fix of fixes) {
                    if (!seen.has(fix.description)) {
                        seen.add(fix.description);
                        actions.push({ edits: editsOf(fix.changes), title: fix.description });
                    }
                }
            }

            const organized = service().organizeImports(
                { fileName: path, type: 'file' },
                FORMAT,
                PREFERENCES,
            );

            if (organized.length) {
                actions.push({ edits: editsOf(organized), title: 'Organize imports' });
            }

            return actions;
        }

        case 'completionDetails': {
            const details = service().getCompletionEntryDetails(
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
            const completions = service().getCompletionsAtPosition(path, request.pos, {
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

        case 'definition': {
            const definitions = service().getDefinitionAtPosition(path, request.pos) ?? [];
            const first = definitions[0];

            return first ? location(first) : null;
        }

        case 'diagnostics': {
            const diagnostics = [
                ...service().getSyntacticDiagnostics(path),
                ...service().getSemanticDiagnostics(path),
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

                if (isConfig(`/${file}`)) {
                    resetProjects();
                }

                if (known.delete(`/${file}`) || missing.delete(`/${file}`)) {
                    projectVersion++;
                }
            }

            return null;

        case 'hover': {
            const info = service().getQuickInfoAtPosition(path, request.pos);

            if (!info) {
                return null;
            }

            const definition = service().getDefinitionAtPosition(path, request.pos)?.[0];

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

        case 'inlayHints': {
            const length = Math.max(0, request.to - request.from);

            return service()
                .provideInlayHints(path, { length, start: request.from }, INLAY_PREFERENCES)
                .map((hint) => ({
                    kind:
                        hint.kind === ts.InlayHintKind.Parameter
                            ? 'parameter'
                            : hint.kind === ts.InlayHintKind.Type
                              ? 'type'
                              : 'other',
                    label: hint.displayParts
                        ? hint.displayParts.map((part) => part.text).join('')
                        : hint.text,
                    paddingLeft: hint.whitespaceBefore ?? false,
                    paddingRight: hint.whitespaceAfter ?? false,
                    pos: hint.position,
                }));
        }

        case 'navigateTo': {
            const configs = new Set([...roots, ...projectRoots].map(configFor));
            const seen = new Set<string>();

            return [...configs]
                .flatMap((config) =>
                    project(config).service.getNavigateToItems(
                        request.search,
                        200,
                        undefined,
                        true,
                    ),
                )
                .filter((item) => {
                    const key = `${item.fileName}:${item.textSpan.start}`;

                    if (item.fileName.startsWith(LIB_ROOT) || seen.has(key)) {
                        return false;
                    }

                    seen.add(key);

                    return true;
                })
                .slice(0, 200)
                .map((item) => ({
                    ...location(item),
                    container: item.containerName,
                    kind: item.kind,
                    name: item.name,
                    path: item.fileName.slice(1),
                }));
        }

        case 'open':
            roots.add(path);
            setFile(path, request.text);

            return null;

        case 'prepareRename': {
            const info = service().getRenameInfo(path, request.pos, PREFERENCES);

            return info.canRename
                ? {
                      from: info.triggerSpan.start,
                      name: info.displayName,
                      to: info.triggerSpan.start + info.triggerSpan.length,
                  }
                : info.localizedErrorMessage;
        }

        case 'project':
            for (const file of request.paths) {
                projectRoots.add(`/${file}`);
            }

            projectVersion++;

            return null;

        case 'references':
            return (service().getReferencesAtPosition(path, request.pos) ?? [])
                .filter((entry) => !entry.fileName.startsWith(LIB_ROOT))
                .map((entry) => ({
                    ...location(entry),
                    length: entry.textSpan.length,
                    path: entry.fileName.slice(1),
                }));

        case 'rename': {
            const found =
                service().findRenameLocations(path, request.pos, false, false, PREFERENCES) ?? [];

            return found
                .filter((entry) => !entry.fileName.startsWith(LIB_ROOT))
                .map((entry) => ({
                    ...spanEdit(entry.fileName, entry.textSpan),
                    newText: `${entry.prefixText ?? ''}${request.name}${entry.suffixText ?? ''}`,
                }));
        }

        case 'signature': {
            const help = service().getSignatureHelpItems(path, request.pos, {});
            const item = help?.items[help.selectedItemIndex];

            if (!help || !item) {
                return null;
            }

            let label = ts.displayPartsToString(item.prefixDisplayParts);
            const separator = ts.displayPartsToString(item.separatorDisplayParts);
            const parameters: [number, number][] = item.parameters.map((parameter, index) => {
                if (index > 0) {
                    label += separator;
                }

                const start = label.length;

                label += ts.displayPartsToString(parameter.displayParts);

                return [start, label.length];
            });

            label += ts.displayPartsToString(item.suffixDisplayParts);

            return {
                active: help.argumentIndex,
                count: help.items.length,
                documentation: ts.displayPartsToString(item.documentation),
                index: help.selectedItemIndex,
                label,
                parameters,
            };
        }
    }
}

const FORMAT: ts.FormatCodeSettings = {
    ...ts.getDefaultFormatCodeSettings('\n'),
    convertTabsToSpaces: true,
    indentSize: 4,
    tabSize: 4,
};

const INLAY_PREFERENCES: ts.UserPreferences = {
    includeInlayEnumMemberValueHints: true,
    includeInlayFunctionLikeReturnTypeHints: true,
    includeInlayParameterNameHints: 'literals',
    includeInlayParameterNameHintsWhenArgumentMatchesName: false,
    includeInlayPropertyDeclarationTypeHints: true,
    includeInlayVariableTypeHints: true,
    includeInlayVariableTypeHintsWhenTypeMatchesName: false,
};

const PREFERENCES: ts.UserPreferences = {
    allowRenameOfImportPath: false,
    providePrefixAndSuffixTextForRename: false,
    quotePreference: 'auto',
};

function editsOf(changes: readonly ts.FileTextChanges[]): WorkerEdit[] {
    return changes.flatMap((change) =>
        change.isNewFile || change.fileName.startsWith(LIB_ROOT)
            ? []
            : change.textChanges.map((text) => ({
                  ...spanEdit(change.fileName, text.span),
                  newText: text.newText,
              })),
    );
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

function positionAt(text: string, offset: number): { character: number; line: number } {
    const before = text.slice(0, offset);
    const line = before.split('\n').length - 1;

    return { character: offset - (before.lastIndexOf('\n') + 1), line };
}

function spanEdit(fileName: string, span: ts.TextSpan): Omit<WorkerEdit, 'newText'> {
    const text = textOf(fileName) ?? '';

    return {
        end: positionAt(text, span.start + span.length),
        path: fileName.slice(1),
        start: positionAt(text, span.start),
    };
}

self.onmessage = (event: MessageEvent<{ id: number; request: TsRequest }>) => {
    const { id, request } = event.data;
    let response: TsResponse;

    wanted = new Set();

    try {
        let result: unknown = null;

        try {
            result = answer(request);
        } catch (error) {
            if (!(error instanceof Pending)) {
                throw error;
            }
        }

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
