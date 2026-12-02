import type { Text } from '@codemirror/state';

import { type Diagnostic, linter } from '@codemirror/lint';
import { EditorView, hoverTooltip, keymap } from '@codemirror/view';

import { api } from '../lib/api';

export interface Definition {
    column: number;
    line: number;
    /** Null for a definition in TypeScript's bundled library, which isn't a file on disk. */
    path: null | string;
}

export interface Problem {
    column: number;
    line: number;
    message: string;
    severity: 'error' | 'info' | 'warning';
    source: string;
}

export type TsRequest =
    | { files: [string, null | string][]; kind: 'files' }
    | { kind: 'close'; path: string }
    | { kind: 'config'; text: string }
    | { kind: 'definition'; path: string; pos: number }
    | { kind: 'diagnostics'; path: string }
    | { kind: 'forget'; paths: string[] }
    | { kind: 'hover'; path: string; pos: number }
    | { kind: 'open'; path: string; text: string };

export type TsResponse =
    | { error: string; id: number }
    | { id: number; need: string[] }
    | { id: number; result: unknown };

export interface TypeScriptHooks {
    onDefinition: (definition: Definition) => void;
    onProblems: (path: string, problems: Problem[]) => void;
}

interface HoverInfo {
    definition: Definition | null;
    documentation: string;
    from: number;
    signature: string;
    tags: string[];
    to: number;
}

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

export function typescriptSupport(path: string, hooks: TypeScriptHooks) {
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
                    create: () => ({ dom: hoverCard(info) }),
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
        keymap.of([
            {
                key: 'F12',
                run: (view) => {
                    void goTo(view, view.state.selection.main.head);

                    return true;
                },
            },
        ]),
        EditorView.domEventHandlers({
            mousedown: (event, view) => {
                if (!event.metaKey || event.button !== 0 || event.shiftKey || event.altKey) {
                    return false;
                }

                const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });

                if (pos === null) {
                    return false;
                }

                event.preventDefault();
                void goTo(view, pos);

                return true;
            },
        }),
    ];
}

function hoverCard(info: HoverInfo): HTMLElement {
    const card = document.createElement('div');
    const code = document.createElement('code');

    card.className = 'hover-card';
    code.textContent = info.signature;
    card.append(code);

    const notes = [info.documentation, ...info.tags].filter(Boolean).join('\n\n');

    if (notes) {
        const text = document.createElement('p');

        text.textContent = notes;
        card.append(text);
    }

    if (info.definition?.path) {
        const where = document.createElement('small');

        where.textContent = `${info.definition.path}:${info.definition.line} · F12 or ⌘-click to go there`;
        card.append(where);
    }

    return card;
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
