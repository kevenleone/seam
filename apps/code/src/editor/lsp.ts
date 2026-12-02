import type { Text } from '@codemirror/state';

import {
    type Completion,
    type CompletionContext,
    type CompletionResult,
} from '@codemirror/autocomplete';
import { type Diagnostic, forceLinting, linter } from '@codemirror/lint';
import { type EditorView, hoverTooltip, ViewPlugin } from '@codemirror/view';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';

import { api } from '../lib/api';
import { getSettings, updateSettings } from '../lib/settings';
import { hoverCard } from './hoverCard';
import {
    type CodeAction,
    COMPLETION_TYPES,
    type Definition,
    definitionNavigation,
    fallbackCompletions,
    type HoverInfo,
    type InlayHint,
    type IntelligenceHooks,
    type Problem,
    type Refactorer,
    type Reference,
    type ServerStatus,
    type SignatureInfo,
    type TextEdit,
    type WorkspaceSymbol,
} from './intelligence';
import { refactorTools } from './refactor';

export type ServerLanguage = 'go' | 'python' | 'rust';

interface Client {
    busy: Set<number | string>;
    capabilities: {
        codeActionProvider?: { resolveProvider?: boolean } | boolean;
        completionProvider?: { resolveProvider?: boolean; triggerCharacters?: string[] };
        inlayHintProvider?: unknown;
        renameProvider?: { prepareProvider?: boolean } | boolean;
    };
    diagnostics: Map<string, LspDiagnostic[]>;
    language: ServerLanguage;
    name: string;
    nextId: number;
    opened: Map<string, { doc: Text; version: number }>;
    pending: Map<number, { reject: (error: Error) => void; resolve: (value: unknown) => void }>;
}

interface LspCodeAction {
    arguments?: unknown[];
    command?: { arguments?: unknown[]; command: string; title: string } | string;
    data?: unknown;
    edit?: WorkspaceEdit;
    isPreferred?: boolean;
    kind?: string;
    title: string;
}

interface LspCompletionItem {
    detail?: string;
    documentation?: Markup;
    insertText?: string;
    insertTextFormat?: number;
    kind?: number;
    label: string;
    sortText?: string;
    textEdit?: { insert?: Range; newText: string; range?: Range };
}

interface LspDiagnostic {
    code?: number | string;
    message: string;
    range: Range;
    severity?: number;
    source?: string;
}

type Markup =
    { kind: string; value: string } | { language: string; value: string } | Markup[] | string;

interface Message {
    error?: { message: string };
    id?: number | string;
    method?: string;
    params?: unknown;
    result?: unknown;
}

interface Position {
    character: number;
    line: number;
}

interface Range {
    end: Position;
    start: Position;
}

interface WorkspaceEdit {
    changes?: Record<string, { newText: string; range: Range }[]>;
    documentChanges?: (
        | { edits: { newText: string; range: Range }[]; textDocument: { uri: string } }
        | { kind: string }
    )[];
}

export const INSTALL_HINTS: Record<ServerLanguage, string> = {
    go: 'go install golang.org/x/tools/gopls@latest',
    python: 'npm install -g pyright',
    rust: 'rustup component add rust-analyzer',
};

const LANGUAGE_NAMES: Record<ServerLanguage, string> = { go: 'Go', python: 'Python', rust: 'Rust' };
const SERVER_NAMES: Record<ServerLanguage, string> = {
    go: 'gopls',
    python: 'pyright',
    rust: 'rust-analyzer',
};

// LSP's CompletionItemKind, in protocol order from 1.
const ITEM_KINDS = [
    'text',
    'method',
    'function',
    'constructor',
    'field',
    'variable',
    'class',
    'interface',
    'module',
    'property',
    'unit',
    'value',
    'enum',
    'keyword',
    'snippet',
    'color',
    'file',
    'reference',
    'folder',
    'enumMember',
    'constant',
    'struct',
    'event',
    'operator',
    'typeParameter',
];

const clients = new Map<ServerLanguage, Promise<Client | null>>();
const running = new Map<ServerLanguage, Client>();
const views = new Map<string, EditorView>();
let hooks: IntelligenceHooks | null = null;
let listening: null | Promise<void> = null;
let root: null | Promise<string> = null;
/** The folder's path, settled before any file reaches a server. */
let rootValue = '';

export function closeServerFile(path: string): void {
    const language = serverLanguageFor(path);
    const client = language ? running.get(language) : undefined;

    if (client?.opened.delete(path)) {
        void notify(client, 'textDocument/didClose', { textDocument: { uri: uriOf(path) } });
    }
}

/** Installs the server with its toolchain's own command, then starts it. */
export async function installServer(language: ServerLanguage): Promise<void> {
    const name = SERVER_NAMES[language];

    hooks?.onServer(language, { detail: INSTALL_HINTS[language], name, state: 'installing' });

    try {
        await api.lspInstall(language);
    } catch (error) {
        hooks?.onServer(language, {
            detail: `Couldn’t install ${name}: ${String(error)}`,
            name,
            state: 'missing',
        });

        return;
    }

    restartServer(language);
}

export function languageServerCompletions(path: string, language: ServerLanguage) {
    return async (context: CompletionContext): Promise<CompletionResult | null> => {
        const client = running.get(language);
        const word = context.matchBefore(/[\w$]*/);
        const from = word?.from ?? context.pos;
        const before = context.state.sliceDoc(Math.max(0, from - 1), from);
        const triggers = client?.capabilities.completionProvider?.triggerCharacters ?? ['.'];
        const triggered = !word?.text && triggers.includes(before);

        if (!client) {
            return fallbackCompletions(context);
        }

        if (!context.explicit && !word?.text && !triggered) {
            return null;
        }

        await sync(client, path, context.state.doc);

        const found = (await request(client, 'textDocument/completion', {
            ...at(path, context.state.doc, context.pos),
            context: triggered ? { triggerCharacter: before, triggerKind: 2 } : { triggerKind: 1 },
        }).catch(() => null)) as
            { isIncomplete?: boolean; items: LspCompletionItem[] } | LspCompletionItem[] | null;

        if (!found || context.aborted) {
            return null;
        }

        const items = (Array.isArray(found) ? found : found.items)
            .slice(0, 1500)
            .sort((first, second) =>
                (first.sortText ?? first.label).localeCompare(second.sortText ?? second.label),
            );
        const edit = items.find((item) => item.textEdit)?.textEdit;
        const editRange = edit?.range ?? edit?.insert;
        const start = editRange ? offsetOf(context.state.doc, editRange.start) : from;

        return {
            from: Math.min(start, context.pos),
            options: items.map((item, index): Completion => ({
                apply: plain(item.textEdit?.newText ?? item.insertText ?? item.label, item),
                boost: 99 - Math.floor((index * 198) / Math.max(1, items.length)),
                detail: item.detail,
                info: () => completionInfo(client, item, path),
                label: item.label.trim(),
                type: COMPLETION_TYPES[ITEM_KINDS[(item.kind ?? 1) - 1] ?? 'text'] ?? 'text',
            })),
            validFor: Array.isArray(found) || !found.isIncomplete ? /^[\w$]*$/ : undefined,
        };
    };
}

export function languageServerSupport(
    path: string,
    language: ServerLanguage,
    intelligence: IntelligenceHooks,
) {
    hooks = intelligence;

    const goTo = async (view: EditorView, pos: number): Promise<void> => {
        const client = await ready(language, path, view.state.doc);

        if (!client) {
            return;
        }

        const found = await request(
            client,
            'textDocument/definition',
            at(path, view.state.doc, pos),
        );
        const definition = await toDefinition(found);

        if (definition) {
            intelligence.onDefinition(definition);
        }
    };

    return [
        ViewPlugin.define((view) => {
            views.set(path, view);

            return {
                destroy: () => {
                    if (views.get(path) === view) {
                        views.delete(path);
                    }
                },
            };
        }),
        hoverTooltip(
            async (view, pos) => {
                const doc = view.state.doc;
                const client = await ready(language, path, doc);

                if (!client) {
                    return null;
                }

                const [hover, definition] = await Promise.all([
                    request(client, 'textDocument/hover', at(path, doc, pos)),
                    request(client, 'textDocument/definition', at(path, doc, pos)).catch(
                        () => null,
                    ),
                ]);
                const info = await toHover(hover, doc, pos, definition);

                return info
                    ? {
                          above: true,
                          create: () => ({ dom: hoverCard(info, path) }),
                          end: info.to,
                          pos: info.from,
                      }
                    : null;
            },
            { hideOnChange: true, hoverTime: 350 },
        ),
        linter(
            async (view) => {
                const doc = view.state.doc;
                const client = await ready(language, path, doc);

                return client && view.state.doc === doc
                    ? (client.diagnostics.get(path) ?? []).map((item) => toDiagnostic(doc, item))
                    : [];
            },
            { delay: 400 },
        ),
        definitionNavigation((view, pos) => void goTo(view, pos)),
        refactorTools(refactorer(path, language), intelligence),
    ];
}

const SYMBOL_KINDS = [
    '',
    'file',
    'module',
    'namespace',
    'package',
    'class',
    'method',
    'property',
    'field',
    'constructor',
    'enum',
    'interface',
    'function',
    'variable',
    'constant',
    'string',
    'number',
    'boolean',
    'array',
    'object',
    'key',
    'null',
    'enum member',
    'struct',
    'event',
    'operator',
    'type parameter',
];

/** Starts a stopped or missing server again, say after installing it. */
export function restartServer(language: ServerLanguage): void {
    clients.delete(language);
    views.forEach((view) => forceLinting(view));
}

export function serverLanguageFor(path: string): null | ServerLanguage {
    const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();

    return extension === 'rs'
        ? 'rust'
        : extension === 'go'
          ? 'go'
          : extension === 'py' || extension === 'pyi'
            ? 'python'
            : null;
}

/** Symbols matching `query` from the servers already running; none is started for this. */
export async function serverWorkspaceSymbols(query: string): Promise<WorkspaceSymbol[]> {
    const lists = await Promise.all(
        [...running.values()].map((client) =>
            request(client, 'workspace/symbol', { query }).catch(() => null),
        ),
    );
    const symbols: WorkspaceSymbol[] = [];

    for (const list of lists) {
        for (const item of (list ?? []) as {
            containerName?: string;
            kind: number;
            location: { range?: Range; uri: string };
            name: string;
        }[]) {
            const path = await relativePath(item.location.uri);

            if (path) {
                symbols.push({
                    column: (item.location.range?.start.character ?? 0) + 1,
                    container: item.containerName ?? '',
                    kind: SYMBOL_KINDS[item.kind] ?? '',
                    line: (item.location.range?.start.line ?? 0) + 1,
                    name: item.name,
                    path,
                });
            }
        }
    }

    return symbols;
}

/** Lets this folder's language servers run, then starts the ones its open files need. */
export async function trustFolder(): Promise<void> {
    const folder = await rootPath();

    updateSettings({ trustedFolders: [...getSettings().trustedFolders, folder] });
    clients.clear();
    views.forEach((view) => forceLinting(view));
}

function at(path: string, doc: Text, pos: number) {
    return { position: positionOf(doc, pos), textDocument: { uri: uriOf(path) } };
}

async function completionInfo(
    client: Client,
    item: LspCompletionItem,
    path: string,
): Promise<HTMLElement | null> {
    let documentation = item.documentation;

    if (!documentation && client.capabilities.completionProvider?.resolveProvider) {
        const resolved = (await request(client, 'completionItem/resolve', item).catch(
            () => null,
        )) as LspCompletionItem | null;

        documentation = resolved?.documentation;
    }

    const text = documentation ? markupText(documentation) : '';

    return item.detail || text
        ? hoverCard(
              {
                  definition: null,
                  documentation: text,
                  from: 0,
                  signature: item.detail ?? '',
                  tags: [],
                  to: 0,
              },
              path,
          )
        : null;
}

function connect(language: ServerLanguage): Promise<Client | null> {
    let client = clients.get(language);

    if (!client) {
        client = start(language);
        clients.set(language, client);
    }

    return client;
}

function listen(): Promise<void> {
    listening ??= (async () => {
        const window = getCurrentWebviewWindow();

        await window.listen<{ language: ServerLanguage; message: Message }>('lsp', (event) => {
            const client = running.get(event.payload.language);

            if (client) {
                receive(client, event.payload.message);
            }
        });
        await window.listen<{ error: string; language: ServerLanguage; name: string }>(
            'lsp-exit',
            (event) => {
                const { error, language, name } = event.payload;
                const client = running.get(language);

                client?.pending.forEach((waiter) => waiter.reject(new Error(`${name} stopped`)));
                running.delete(language);
                clients.set(language, Promise.resolve(null));
                // rustup puts a stand-in rust-analyzer on PATH that only says the component is missing.
                hooks?.onServer(
                    language,
                    /unknown binary|component add/i.test(error)
                        ? missing(language)
                        : {
                              detail: error.split('\n').filter(Boolean).pop() ?? `${name} stopped.`,
                              name,
                              state: 'stopped',
                          },
                );
            },
        );
    })();

    return listening;
}

function markupText(markup: Markup): string {
    if (typeof markup === 'string') {
        return markup;
    }

    if (Array.isArray(markup)) {
        return markup.map(markupText).join('\n\n');
    }

    return 'language' in markup
        ? `\`\`\`${markup.language}\n${markup.value}\n\`\`\``
        : markup.value;
}

function missing(language: ServerLanguage): ServerStatus {
    return {
        detail: `${LANGUAGE_NAMES[language]} hover details, completions and problems need ${SERVER_NAMES[language]}. Install it with “${INSTALL_HINTS[language]}”?`,
        name: SERVER_NAMES[language],
        state: 'missing',
    };
}

function notify(client: Client, method: string, params: unknown): Promise<void> {
    return api.lspSend(client.language, { jsonrpc: '2.0', method, params });
}

function offsetOf(doc: Text, position: Position): number {
    const line = doc.line(Math.min(doc.lines, Math.max(1, position.line + 1)));

    return Math.min(line.to, line.from + position.character);
}

/** Snippet placeholders become their default text; the editor has no snippet mode. */
function plain(text: string, item: LspCompletionItem): string {
    return item.insertTextFormat === 2
        ? text.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\{\d+\}|\$\d+/g, '')
        : text;
}

function positionOf(doc: Text, pos: number): Position {
    const line = doc.lineAt(pos);

    return { character: pos - line.from, line: line.number - 1 };
}

async function ready(language: ServerLanguage, path: string, doc: Text): Promise<Client | null> {
    const client = await connect(language);

    if (client) {
        await sync(client, path, doc);
    }

    return client;
}

function receive(client: Client, message: Message): void {
    if (message.method === 'workspace/applyEdit' && message.id !== undefined) {
        const { edit, label } = message.params as { edit: WorkspaceEdit; label?: string };
        const id = message.id;

        void toEdits(edit)
            .then((edits) => hooks?.onEdits(edits, label ?? 'Edit') ?? false)
            .catch(() => false)
            .then((applied) =>
                api.lspSend(client.language, { id, jsonrpc: '2.0', result: { applied } }),
            );

        return;
    }

    if (message.method && message.id !== undefined) {
        void api.lspSend(client.language, { id: message.id, jsonrpc: '2.0', ...reply(message) });

        return;
    }

    if (message.method) {
        receiveNotification(client, message.method, message.params);

        return;
    }

    const waiter = typeof message.id === 'number' ? client.pending.get(message.id) : undefined;

    if (!waiter) {
        return;
    }

    client.pending.delete(message.id as number);

    if (message.error) {
        waiter.reject(new Error(message.error.message));
    } else {
        waiter.resolve(message.result ?? null);
    }
}

function receiveNotification(client: Client, method: string, params: unknown): void {
    if (method === 'textDocument/publishDiagnostics') {
        const { diagnostics, uri } = params as { diagnostics: LspDiagnostic[]; uri: string };

        void relativePath(uri).then((path) => {
            if (!path) {
                return;
            }

            client.diagnostics.set(path, diagnostics);
            hooks?.onProblems(
                path,
                diagnostics.map((item): Problem => ({
                    column: item.range.start.character + 1,
                    line: item.range.start.line + 1,
                    message: item.message,
                    severity: severityOf(item),
                    source: item.source ?? client.name,
                })),
            );

            const view = views.get(path);

            if (view) {
                forceLinting(view);
            }
        });

        return;
    }

    if (method === '$/progress') {
        const { token, value } = params as {
            token: number | string;
            value: { kind: string; message?: string; title?: string };
        };

        if (value.kind === 'begin') {
            client.busy.add(token);
        } else if (value.kind === 'end') {
            client.busy.delete(token);
        }

        hooks?.onServer(client.language, {
            detail: value.kind === 'end' ? undefined : (value.title ?? value.message),
            name: client.name,
            state: client.busy.size ? 'busy' : 'ready',
        });
    }
}

function refactorer(path: string, language: ServerLanguage): Refactorer {
    const client = async (view: EditorView): Promise<Client> => {
        const found = await ready(language, path, view.state.doc);

        if (!found) {
            throw new Error(`${SERVER_NAMES[language]} isn’t running.`);
        }

        return found;
    };

    return {
        codeActions: async (view, from, to) => {
            const server = await client(view);
            const doc = view.state.doc;
            const range = { end: positionOf(doc, to), start: positionOf(doc, from) };
            const diagnostics = (server.diagnostics.get(path) ?? []).filter(
                (item) =>
                    item.range.start.line <= range.end.line &&
                    item.range.end.line >= range.start.line,
            );
            const found = ((await request(server, 'textDocument/codeAction', {
                context: { diagnostics },
                range,
                textDocument: { uri: uriOf(path) },
            })) ?? []) as LspCodeAction[];

            return found.map((action): CodeAction => ({
                preferred: action.isPreferred,
                run: () => runCodeAction(server, action),
                title: action.title,
            }));
        },
        inlayHints: async (view, from, to) => {
            const server = await client(view);

            if (!server.capabilities.inlayHintProvider) {
                return [];
            }

            const doc = view.state.doc;
            const found = ((await request(server, 'textDocument/inlayHint', {
                range: { end: positionOf(doc, to), start: positionOf(doc, from) },
                textDocument: { uri: uriOf(path) },
            })) ?? []) as {
                kind?: number;
                label: { value: string }[] | string;
                paddingLeft?: boolean;
                paddingRight?: boolean;
                position: Position;
            }[];

            return found.map((hint): InlayHint => ({
                kind: hint.kind === 1 ? 'type' : hint.kind === 2 ? 'parameter' : 'other',
                label:
                    typeof hint.label === 'string'
                        ? hint.label
                        : hint.label.map((part) => part.value).join(''),
                paddingLeft: hint.paddingLeft ?? false,
                paddingRight: hint.paddingRight ?? false,
                pos: offsetOf(doc, hint.position),
            }));
        },
        prepareRename: async (view, pos) => {
            const server = await client(view);
            const word = view.state.wordAt(pos);
            const fallback = word
                ? { from: word.from, name: view.state.sliceDoc(word.from, word.to), to: word.to }
                : 'Put the cursor on a name to rename it.';
            const provider = server.capabilities.renameProvider;

            if (!provider) {
                return `${server.name} can’t rename.`;
            }

            if (typeof provider !== 'object' || !provider.prepareProvider) {
                return fallback;
            }

            const doc = view.state.doc;
            const found = (await request(
                server,
                'textDocument/prepareRename',
                at(path, doc, pos),
            )) as
                { defaultBehavior: boolean } | { placeholder: string; range: Range } | null | Range;

            if (!found) {
                return 'This can’t be renamed.';
            }

            if ('defaultBehavior' in found) {
                return fallback;
            }

            const range = 'range' in found ? found.range : found;
            const from = offsetOf(doc, range.start);
            const to = offsetOf(doc, range.end);

            return {
                from,
                name: 'placeholder' in found ? found.placeholder : doc.sliceString(from, to),
                to,
            };
        },
        references: async (view, pos) => {
            const server = await client(view);
            const found = ((await request(server, 'textDocument/references', {
                ...at(path, view.state.doc, pos),
                context: { includeDeclaration: true },
            })) ?? []) as { range: Range; uri: string }[];
            const references: Reference[] = [];

            for (const item of found) {
                const relative = await relativePath(item.uri);

                if (relative) {
                    references.push({
                        column: item.range.start.character + 1,
                        length:
                            item.range.end.line === item.range.start.line
                                ? item.range.end.character - item.range.start.character
                                : 0,
                        line: item.range.start.line + 1,
                        path: relative,
                    });
                }
            }

            return references;
        },
        rename: async (view, pos, name) => {
            const server = await client(view);
            const edit = (await request(server, 'textDocument/rename', {
                ...at(path, view.state.doc, pos),
                newName: name,
            })) as null | WorkspaceEdit;

            return edit ? toEdits(edit) : [];
        },
        signature: async (view, pos) => {
            const server = await client(view);
            const found = (await request(
                server,
                'textDocument/signatureHelp',
                at(path, view.state.doc, pos),
            )) as {
                activeParameter?: number;
                activeSignature?: number;
                signatures: {
                    activeParameter?: number;
                    documentation?: Markup;
                    label: string;
                    parameters?: { label: [number, number] | string }[];
                }[];
            } | null;
            const index = found?.activeSignature ?? 0;
            const signature = found?.signatures[index];

            if (!found || !signature) {
                return null;
            }

            let searchFrom = signature.label.indexOf('(') + 1;
            const parameters = (signature.parameters ?? []).map((parameter): [number, number] => {
                if (Array.isArray(parameter.label)) {
                    return parameter.label;
                }

                const start = signature.label.indexOf(parameter.label, searchFrom);

                if (start < 0) {
                    return [0, 0];
                }

                searchFrom = start + parameter.label.length;

                return [start, searchFrom];
            });

            return {
                active: signature.activeParameter ?? found.activeParameter ?? 0,
                count: found.signatures.length,
                documentation: signature.documentation ? markupText(signature.documentation) : '',
                index,
                label: signature.label,
                parameters,
            } satisfies SignatureInfo;
        },
    };
}

async function relativePath(uri: string): Promise<null | string> {
    const folder = await rootPath();
    const path = decodeURIComponent(uri.replace(/^file:\/\//, ''));

    return path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : null;
}

/** Answers what a server asks of the editor. */
function reply(
    message: Message,
): { error: { code: number; message: string } } | { result: unknown } {
    switch (message.method) {
        case 'client/registerCapability':
        case 'client/unregisterCapability':
        case 'window/showMessageRequest':
        case 'window/workDoneProgress/create':
            return { result: null };
        case 'workspace/configuration':
            return {
                result: ((message.params as { items?: unknown[] }).items ?? []).map(() => null),
            };
        default:
            return { error: { code: -32601, message: `${message.method} isn’t supported.` } };
    }
}

function request(client: Client, method: string, params: unknown): Promise<unknown> {
    const id = client.nextId++;

    return new Promise((resolve, reject) => {
        client.pending.set(id, { reject, resolve });
        api.lspSend(client.language, { id, jsonrpc: '2.0', method, params }).catch(
            (error: unknown) => {
                client.pending.delete(id);
                reject(error instanceof Error ? error : new Error(String(error)));
            },
        );
    });
}

function rootPath(): Promise<string> {
    root ??= api.folderInfo().then((info) => (rootValue = info.root));

    return root;
}

async function runCodeAction(client: Client, action: LspCodeAction): Promise<null | TextEdit[]> {
    let chosen = action;
    const provider = client.capabilities.codeActionProvider;

    if (
        !chosen.edit &&
        chosen.data !== undefined &&
        typeof provider === 'object' &&
        provider.resolveProvider
    ) {
        chosen = ((await request(client, 'codeAction/resolve', chosen)) as LspCodeAction) ?? chosen;
    }

    const edits = chosen.edit ? await toEdits(chosen.edit) : [];
    // A bare Command carries `command` as a string; a CodeAction nests it in an object.
    const command =
        typeof chosen.command === 'string'
            ? { arguments: chosen.arguments, command: chosen.command }
            : chosen.command;

    if (!command) {
        return edits;
    }

    if (edits.length && !(await hooks?.onEdits(edits, chosen.title))) {
        return null;
    }

    // The server applies what the command changes through workspace/applyEdit.
    await request(client, 'workspace/executeCommand', {
        arguments: command.arguments,
        command: command.command,
    });

    return null;
}

function severityOf(item: LspDiagnostic): Problem['severity'] {
    return item.severity === 1 || item.severity === undefined
        ? 'error'
        : item.severity === 2
          ? 'warning'
          : 'info';
}

async function start(language: ServerLanguage): Promise<Client | null> {
    const folder = await rootPath();
    const name = SERVER_NAMES[language];

    if (!getSettings().trustedFolders.includes(folder)) {
        hooks?.onServer(language, {
            detail: `${name} builds the project to understand it, which can run its build scripts.`,
            name,
            state: 'untrusted',
        });

        return null;
    }

    await listen();
    hooks?.onServer(language, { name, state: 'starting' });

    const started = await api.lspStart(language).catch((error: unknown) => {
        hooks?.onServer(language, { detail: String(error), name, state: 'stopped' });

        return null;
    });

    if (!started) {
        return null;
    }

    if (started.kind === 'missing') {
        hooks?.onServer(language, missing(language));

        return null;
    }

    const client: Client = {
        busy: new Set(),
        capabilities: {},
        diagnostics: new Map(),
        language,
        name: started.name,
        nextId: 1,
        opened: new Map(),
        pending: new Map(),
    };

    running.set(language, client);

    const uri = `file://${encodeURI(folder)}`;

    try {
        const result = (await request(client, 'initialize', {
            capabilities: {
                general: { positionEncodings: ['utf-16'] },
                textDocument: {
                    codeAction: {
                        codeActionLiteralSupport: {
                            codeActionKind: {
                                valueSet: [
                                    '',
                                    'quickfix',
                                    'refactor',
                                    'refactor.extract',
                                    'refactor.inline',
                                    'refactor.rewrite',
                                    'source',
                                    'source.organizeImports',
                                ],
                            },
                        },
                        dataSupport: true,
                        isPreferredSupport: true,
                        resolveSupport: { properties: ['edit'] },
                    },
                    completion: {
                        completionItem: {
                            documentationFormat: ['plaintext', 'markdown'],
                            insertReplaceSupport: true,
                            resolveSupport: { properties: ['documentation', 'detail'] },
                            snippetSupport: false,
                        },
                        contextSupport: true,
                    },
                    definition: { linkSupport: true },
                    hover: { contentFormat: ['markdown', 'plaintext'] },
                    inlayHint: {},
                    publishDiagnostics: {},
                    references: {},
                    rename: { prepareSupport: true },
                    signatureHelp: {
                        signatureInformation: {
                            activeParameterSupport: true,
                            documentationFormat: ['plaintext', 'markdown'],
                            parameterInformation: { labelOffsetSupport: true },
                        },
                    },
                    synchronization: { didSave: false },
                },
                window: { workDoneProgress: true },
                workspace: {
                    applyEdit: true,
                    configuration: true,
                    symbol: {},
                    workspaceEdit: { documentChanges: true },
                    workspaceFolders: true,
                },
            },
            clientInfo: { name: 'Seam Code' },
            processId: null,
            rootPath: folder,
            rootUri: uri,
            workspaceFolders: [{ name: folder.split('/').pop(), uri }],
        })) as { capabilities?: Client['capabilities'] };

        client.capabilities = result.capabilities ?? {};
        await notify(client, 'initialized', {});
    } catch (error) {
        hooks?.onServer(language, { detail: String(error), name: started.name, state: 'stopped' });

        return null;
    }

    hooks?.onServer(language, { name: started.name, state: 'ready' });

    return client;
}

async function sync(client: Client, path: string, doc: Text): Promise<void> {
    const opened = client.opened.get(path);

    if (opened?.doc === doc) {
        return;
    }

    const uri = uriOf(path);

    if (!opened) {
        client.opened.set(path, { doc, version: 1 });
        await notify(client, 'textDocument/didOpen', {
            textDocument: { languageId: client.language, text: doc.toString(), uri, version: 1 },
        });

        return;
    }

    const version = opened.version + 1;

    client.opened.set(path, { doc, version });
    await notify(client, 'textDocument/didChange', {
        contentChanges: [{ text: doc.toString() }],
        textDocument: { uri, version },
    });
}

async function toDefinition(found: unknown): Promise<Definition | null> {
    const first = (Array.isArray(found) ? found[0] : found) as
        | { range: Range; uri: string }
        | { targetSelectionRange: Range; targetUri: string }
        | null
        | undefined;

    if (!first) {
        return null;
    }

    const uri = 'uri' in first ? first.uri : first.targetUri;
    const range = 'range' in first ? first.range : first.targetSelectionRange;

    return {
        column: range.start.character + 1,
        line: range.start.line + 1,
        path: await relativePath(uri),
    };
}

function toDiagnostic(doc: Text, item: LspDiagnostic): Diagnostic {
    const from = offsetOf(doc, item.range.start);

    return {
        from,
        message: item.message,
        severity: severityOf(item),
        source: item.source,
        to: Math.max(from, offsetOf(doc, item.range.end)),
    };
}

/** A server's WorkspaceEdit as edits to files in this folder; creating or moving files isn't supported. */
async function toEdits(edit: WorkspaceEdit): Promise<TextEdit[]> {
    const groups: [string, { newText: string; range: Range }[]][] = [];

    for (const change of edit.documentChanges ?? []) {
        if (!('textDocument' in change)) {
            throw new Error(
                'This change creates, renames or deletes files, which Seam Code doesn’t do yet.',
            );
        }

        groups.push([change.textDocument.uri, change.edits]);
    }

    if (!edit.documentChanges) {
        groups.push(...Object.entries(edit.changes ?? {}));
    }

    const edits: TextEdit[] = [];

    for (const [uri, items] of groups) {
        const path = await relativePath(uri);

        if (!path) {
            throw new Error('This change reaches files outside the folder.');
        }

        for (const item of items) {
            edits.push({
                end: item.range.end,
                newText: item.newText,
                path,
                start: item.range.start,
            });
        }
    }

    return edits;
}

async function toHover(
    hover: unknown,
    doc: Text,
    pos: number,
    definitionResult: unknown,
): Promise<HoverInfo | null> {
    const found = hover as { contents?: Markup; range?: Range } | null;

    if (!found?.contents) {
        return null;
    }

    const text = markupText(found.contents).trim();

    if (!text) {
        return null;
    }

    const fence = /```[\w-]*\n([\s\S]*?)```/.exec(text);
    const signature = fence?.[1].trim() ?? '';
    const documentation = (fence ? text.replace(fence[0], '') : text).trim();
    const definition = await toDefinition(definitionResult);

    return {
        definition,
        documentation,
        from: found.range ? offsetOf(doc, found.range.start) : pos,
        signature,
        tags: [],
        to: found.range ? offsetOf(doc, found.range.end) : pos,
    };
}

function uriOf(path: string): string {
    return `file://${encodeURI(`${rootValue}/${path}`)}`;
}
