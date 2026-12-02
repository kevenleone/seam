import type { Text } from '@codemirror/state';

import {
    type Completion,
    type CompletionContext,
    type CompletionResult,
} from '@codemirror/autocomplete';
import { type Diagnostic, linter } from '@codemirror/lint';
import { type EditorView, hoverTooltip } from '@codemirror/view';

import { api } from '../lib/api';
import { hoverCard } from './hoverCard';
import {
    type CodeAction,
    COMPLETION_TYPES,
    type Definition,
    definitionNavigation,
    type HoverInfo,
    type InlayHint,
    type IntelligenceHooks,
    type Problem,
    type Refactorer,
    type Reference,
    type RenameTarget,
    type SignatureInfo,
    type TextEdit,
    type WorkspaceSymbol,
} from './intelligence';
import { refactorTools } from './refactor';

export type TsRequest =
    | { files: [string, null | string][]; kind: 'files' }
    | { from: number; kind: 'codeActions'; path: string; to: number }
    | { from: number; kind: 'inlayHints'; path: string; to: number }
    | { kind: 'close'; path: string }
    | { kind: 'completionDetails'; name: string; path: string; pos: number; source?: string }
    | { kind: 'completions'; path: string; pos: number }
    | { kind: 'config'; text: string }
    | { kind: 'definition'; path: string; pos: number }
    | { kind: 'diagnostics'; path: string }
    | { kind: 'forget'; paths: string[] }
    | { kind: 'hover'; path: string; pos: number }
    | { kind: 'navigateTo'; search: string }
    | { kind: 'open'; path: string; text: string }
    | { kind: 'prepareRename'; path: string; pos: number }
    | { kind: 'project'; paths: string[] }
    | { kind: 'references'; path: string; pos: number }
    | { kind: 'rename'; name: string; path: string; pos: number }
    | { kind: 'signature'; path: string; pos: number };

export type TsResponse =
    | { error: string; id: number }
    | { id: number; need: string[] }
    | { id: number; result: unknown };

interface WorkerDiagnostic {
    code: number;
    from: number;
    message: string;
    severity: Problem['severity'];
    to: number;
}

// Enough rounds for a package import: its folder, package.json, then the typings it names.
const MAX_ROUNDS = 12;

let worker: null | Worker = null;
let nextId = 0;
const waiting = new Map<number, (response: TsResponse) => void>();
/** The document each open file last sent, so unchanged text isn't sent again. */
const sent = new Map<string, Text>();

interface WorkerCompletions {
    entries: {
        insertText?: string;
        kind: string;
        name: string;
        sortText: string;
        source?: string;
    }[];
}

export function closeTypeScriptFile(path: string): void {
    sent.delete(path);

    if (worker && isTypeScript(path)) {
        void post({ kind: 'close', path });
    }
}

/** Drops files that changed on disk, so the next request reads them again. */
export function forgetTypeScriptFiles(paths: string[]): void {
    if (worker && paths.length) {
        void post({ kind: 'forget', paths });
    }
}

export function isTypeScript(path: string): boolean {
    return /\.[cm]?[jt]sx?$/i.test(path);
}

const TS_KINDS: Record<string, string> = {
    alias: 'variable',
    const: 'constant',
    'enum member': 'enumMember',
    getter: 'property',
    let: 'variable',
    'local function': 'function',
    'local var': 'variable',
    parameter: 'variable',
    'primitive type': 'type',
    setter: 'property',
    var: 'variable',
};

/** TypeScript's own completions: members after a dot, an interface's fields, imports, globals. */
export function typescriptCompletions(path: string) {
    return async (context: CompletionContext): Promise<CompletionResult | null> => {
        const word = context.matchBefore(/[\w$]*/);
        const from = word?.from ?? context.pos;
        const after = context.state.sliceDoc(Math.max(0, from - 1), from);

        if (!context.explicit && !word?.text && after !== '.') {
            return null;
        }

        await sync(path, context.state.doc);

        const found = await ask<WorkerCompletions>({ kind: 'completions', path, pos: context.pos });

        if (!found || context.aborted) {
            return null;
        }

        return {
            from,
            options: found.entries.map((entry): Completion => {
                const kind = TS_KINDS[entry.kind] ?? entry.kind;

                return {
                    apply: entry.insertText ?? entry.name,
                    boost: Math.max(-99, 50 - (Number.parseInt(entry.sortText, 10) || 50)),
                    info: () => completionInfo(path, context.pos, entry.name, entry.source),
                    label: entry.name,
                    type: COMPLETION_TYPES[kind] ?? 'text',
                };
            }),
            validFor: /^[\w$]*$/,
        };
    };
}

export function typescriptSupport(path: string, hooks: IntelligenceHooks) {
    const goTo = async (view: EditorView, pos: number): Promise<void> => {
        await sync(path, view.state.doc);

        const definition = await ask<Definition>({ kind: 'definition', path, pos });

        if (definition) {
            hooks.onDefinition(definition);
        }
    };

    return [
        hoverTooltip(
            async (view, pos) => {
                await sync(path, view.state.doc);

                const info = await ask<HoverInfo>({ kind: 'hover', path, pos });

                if (!info?.signature) {
                    return null;
                }

                return {
                    above: true,
                    create: () => ({ dom: hoverCard(info, path) }),
                    end: info.to,
                    pos: info.from,
                };
            },
            { hideOnChange: true, hoverTime: 350 },
        ),
        linter(
            async (view) => {
                const doc = view.state.doc;

                await sync(path, doc);

                const found = (await ask<WorkerDiagnostic[]>({ kind: 'diagnostics', path })) ?? [];

                // The document may have changed while the worker answered.
                if (view.state.doc !== doc) {
                    return [];
                }

                hooks.onProblems(
                    path,
                    found.map((item) => toProblem(doc, item)),
                );

                return found.map((item): Diagnostic => ({
                    from: Math.min(item.from, doc.length),
                    message: item.message,
                    severity: item.severity,
                    source: `ts(${item.code})`,
                    to: Math.min(Math.max(item.to, item.from), doc.length),
                }));
            },
            { delay: 500 },
        ),
        definitionNavigation((view, pos) => void goTo(view, pos)),
        refactorTools(refactorer(path), hooks),
    ];
}

const MAX_PROJECT_FILES = 3000;

/** Symbols across the folder's scripts whose names match `search`. */
export async function typescriptWorkspaceSymbols(search: string): Promise<WorkspaceSymbol[]> {
    starting ??= start();
    await starting;
    await loadProject();

    return (await ask<WorkspaceSymbol[]>({ kind: 'navigateTo', search })) ?? [];
}

let project: null | Promise<void> = null;

async function completionInfo(
    path: string,
    pos: number,
    name: string,
    source?: string,
): Promise<HTMLElement | null> {
    const details = await ask<{ documentation: string; signature: string }>({
        kind: 'completionDetails',
        name,
        path,
        pos,
        source,
    });

    return details?.signature
        ? hoverCard({ ...details, definition: null, from: 0, tags: [], to: 0 }, path)
        : null;
}

/** Hands the worker every script in the folder, so references and renames reach unopened files. */
function loadProject(): Promise<void> {
    project ??= api
        .listFiles()
        .then((listing) =>
            post({
                kind: 'project',
                paths: listing.entries
                    .filter((entry) => !entry.dir && isTypeScript(entry.path))
                    .slice(0, MAX_PROJECT_FILES)
                    .map((entry) => entry.path),
            }),
        )
        .then(() => undefined);

    return project;
}

function refactorer(path: string): Refactorer {
    return {
        codeActions: async (view, from, to) => {
            await sync(path, view.state.doc);

            const found =
                (await ask<{ edits: TextEdit[]; title: string }[]>({
                    from,
                    kind: 'codeActions',
                    path,
                    to,
                })) ?? [];

            return found.map((action): CodeAction => ({
                run: () => Promise.resolve(action.edits),
                title: action.title,
            }));
        },
        inlayHints: async (view, from, to) => {
            await sync(path, view.state.doc);

            return (await ask<InlayHint[]>({ from, kind: 'inlayHints', path, to })) ?? [];
        },
        prepareRename: async (view, pos) => {
            await sync(path, view.state.doc);

            return (
                (await ask<RenameTarget | string>({ kind: 'prepareRename', path, pos })) ??
                'This can’t be renamed.'
            );
        },
        references: async (view, pos) => {
            await sync(path, view.state.doc);
            await loadProject();

            return (await ask<Reference[]>({ kind: 'references', path, pos })) ?? [];
        },
        rename: async (view, pos, name) => {
            await sync(path, view.state.doc);
            await loadProject();

            return (await ask<TextEdit[]>({ kind: 'rename', name, path, pos })) ?? [];
        },
        signature: async (view, pos) => {
            await sync(path, view.state.doc);

            return ask<SignatureInfo>({ kind: 'signature', path, pos });
        },
    };
}

async function start(): Promise<void> {
    worker = new Worker(new URL('./ts.worker.ts', import.meta.url), { type: 'module' });

    worker.onmessage = (event: MessageEvent<TsResponse>) => {
        waiting.get(event.data.id)?.(event.data);
        waiting.delete(event.data.id);
    };

    const [tsconfig, jsconfig] = await api.readTexts(['tsconfig.json', 'jsconfig.json']);
    const config = tsconfig ?? jsconfig;

    if (config) {
        await post({ kind: 'config', text: config });
    }
}

async function sync(path: string, doc: Text): Promise<void> {
    if (sent.get(path) === doc) {
        return;
    }

    sent.set(path, doc);
    await ask({ kind: 'open', path, text: doc.toString() });
}

function toProblem(doc: Text, item: WorkerDiagnostic): Problem {
    const line = doc.lineAt(Math.min(item.from, doc.length));

    return {
        column: item.from - line.from + 1,
        line: line.number,
        message: item.message,
        severity: item.severity,
        source: `ts(${item.code})`,
    };
}

let starting: null | Promise<void> = null;

/** Asks the worker, reading from disk whatever files it says it needs, a few rounds at most. */
async function ask<T>(request: TsRequest): Promise<null | T> {
    starting ??= start();
    await starting;

    for (let round = 0; round < MAX_ROUNDS; round++) {
        const response = await post(request);

        if ('error' in response) {
            console.warn('TypeScript:', response.error);

            return null;
        }

        if ('result' in response) {
            return response.result as T;
        }

        const texts = await api.readTexts(response.need);

        await post({
            files: response.need.map((path, index): [string, null | string] => [
                path,
                texts[index] ?? null,
            ]),
            kind: 'files',
        });
    }

    return null;
}

function post(request: TsRequest): Promise<TsResponse> {
    const id = nextId++;

    return new Promise((resolve) => {
        waiting.set(id, resolve);
        worker!.postMessage({ id, request });
    });
}
