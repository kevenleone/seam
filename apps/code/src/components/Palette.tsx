import { type ReactElement, useEffect, useMemo, useRef, useState } from 'react';

import type { WorkspaceSymbol } from '../editor/intelligence';

import { serverWorkspaceSymbols } from '../editor/lsp';
import { isTypeScript, typescriptWorkspaceSymbols } from '../editor/typescript';
import { api } from '../lib/api';
import { COMMANDS, runCommand } from '../lib/commands';
import { fuzzyFilter } from '../lib/fuzzy';
import { useSettings } from '../lib/settings';
import {
    baseName,
    currentView,
    focusEditor,
    openFile,
    type PaletteMode,
    stateOf,
    useCode,
} from '../lib/store';
import { symbolsOf } from '../lib/symbols';

interface Item {
    detail?: string;
    id: string;
    keys?: string;
    label: string;
    run: () => void;
}

const PREFIX: Record<string, PaletteMode> = {
    ':': 'line',
    '@': 'symbols',
    '#': 'workspace',
    '>': 'commands',
};
const PLACEHOLDER: Record<PaletteMode, string> = {
    commands: 'Run a command',
    files: 'Go to file — type > for commands, @ or # for symbols, : for a line',
    line: 'Go to line, or line:column',
    new: '',
    recent: 'Open a folder you worked in before',
    symbols: 'Go to symbol in this file',
    workspace: 'Go to symbol in the folder',
};

export function Palette(): null | ReactElement {
    const palette = useCode((state) => state.palette);

    if (!palette) {
        return null;
    }

    return <PaletteBox initial={palette.initial} mode={palette.mode} />;
}

function close(): void {
    useCode.setState({ palette: null });
}

function PaletteBox({
    initial,
    mode: openedAs,
}: {
    initial: string;
    mode: PaletteMode;
}): ReactElement {
    const prefix =
        openedAs === 'commands'
            ? '>'
            : openedAs === 'symbols'
              ? '@'
              : openedAs === 'workspace'
                ? '#'
                : openedAs === 'line'
                  ? ':'
                  : '';
    const [text, setText] = useState(prefix + initial);
    const [selected, setSelected] = useState(0);
    const list = useRef<HTMLUListElement>(null);
    const entries = useCode((state) => state.entries);
    const recent = useCode((state) => state.tabs);
    const active = useCode((state) => state.active);
    const root = useCode((state) => state.root);
    const { recentFolders } = useSettings();
    const mode: PaletteMode = openedAs === 'recent' ? 'recent' : (PREFIX[text[0]] ?? 'files');
    const query = mode === 'files' || mode === 'recent' ? text : text.slice(1);
    const [found, setFound] = useState<{ query: string; symbols: WorkspaceSymbol[] } | null>(null);

    useEffect(() => {
        if (mode !== 'workspace' || !query.trim()) {
            return;
        }

        let live = true;
        const scripts = entries.some((entry) => !entry.dir && isTypeScript(entry.path));
        const timer = window.setTimeout(() => {
            void Promise.all([
                scripts ? typescriptWorkspaceSymbols(query).catch(() => []) : [],
                serverWorkspaceSymbols(query).catch(() => []),
            ]).then((lists) => {
                if (live) {
                    setFound({ query, symbols: lists.flat() });
                }
            });
        }, 150);

        return () => {
            live = false;
            window.clearTimeout(timer);
        };
    }, [entries, mode, query]);

    const items = useMemo((): Item[] => {
        if (mode === 'recent') {
            const folders = recentFolders.filter((folder) => folder !== root);

            return fuzzyFilter(query, folders, (folder) => folder).map((folder) => ({
                detail: folder.replace(/^\/Users\/[^/]+/, '~'),
                id: folder,
                label: baseName(folder),
                run: () => void api.openRecent(folder),
            }));
        }

        if (mode === 'commands') {
            return fuzzyFilter(query, COMMANDS, (command) => command.title).map((command) => ({
                id: command.id,
                keys: command.keys,
                label: command.title,
                run: () => void runCommand(command.id),
            }));
        }

        if (mode === 'line') {
            const [line, column] = query.split(/[:,]/).map(Number);
            const state = active ? stateOf(active) : undefined;

            if (!state || !line) {
                return [];
            }

            return [
                {
                    detail: `of ${state.doc.lines}`,
                    id: 'line',
                    label: `Go to line ${line}${column ? `, column ${column}` : ''}`,
                    run: () => void openFile(active!, { column: column || 1, line }),
                },
            ];
        }

        if (mode === 'workspace') {
            return fuzzyFilter(query, found?.symbols ?? [], (symbol) => symbol.name)
                .slice(0, 200)
                .map((symbol) => ({
                    detail: `${symbol.kind}${symbol.container ? ` in ${symbol.container}` : ''} · ${symbol.path}:${symbol.line}`,
                    id: `${symbol.path}:${symbol.line}:${symbol.column}:${symbol.name}`,
                    label: symbol.name,
                    run: () =>
                        void openFile(symbol.path, { column: symbol.column, line: symbol.line }),
                }));
        }

        if (mode === 'symbols') {
            const state = active ? stateOf(active) : undefined;

            if (!state || !active) {
                return [];
            }

            return fuzzyFilter(
                query,
                symbolsOf(active, state.doc.toString()),
                (symbol) => symbol.name,
            ).map((symbol) => ({
                detail: `${symbol.detail} · ${symbol.line}`,
                id: `${symbol.line}:${symbol.name}`,
                label: symbol.name,
                run: () => void openFile(active, { column: symbol.column, line: symbol.line }),
            }));
        }

        const paths = entries.filter((entry) => !entry.dir).map((entry) => entry.path);
        const ordered = query.trim()
            ? paths
            : [
                  ...recent.filter((path) => path !== active).reverse(),
                  ...paths.filter((path) => !recent.includes(path)),
              ];

        return fuzzyFilter(query.replace(/:\d+(:\d+)?$/, ''), ordered, (path) => path).map(
            (path) => {
                const position = /:(\d+)(?::(\d+))?$/.exec(query);

                return {
                    detail: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
                    id: path,
                    label: baseName(path),
                    run: () =>
                        void openFile(
                            path,
                            position
                                ? { column: Number(position[2] ?? 1), line: Number(position[1]) }
                                : undefined,
                        ),
                };
            },
        );
    }, [active, entries, found, mode, query, recent, recentFolders, root]);

    useEffect(() => setSelected(0), [text]);

    useEffect(() => {
        list.current?.children[selected]?.scrollIntoView({ block: 'nearest' });
    }, [selected]);

    const run = (item: Item | undefined): void => {
        if (!item) {
            return;
        }

        close();
        item.run();

        if (mode !== 'commands') {
            requestAnimationFrame(() => (currentView() ? focusEditor() : undefined));
        }
    };

    return (
        <div
            className="fixed inset-0 z-40"
            onMouseDown={(event) => event.target === event.currentTarget && close()}
        >
            <div className="absolute top-14 left-1/2 w-[620px] max-w-[calc(100vw-32px)] -translate-x-1/2 overflow-hidden rounded-xl border border-control-line bg-panel shadow-2xl">
                <input
                    autoFocus
                    className="w-full border-0 border-b border-line bg-transparent px-4 py-3 text-[14px] text-fg outline-none"
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                            close();
                            focusEditor();
                        } else if (
                            event.key === 'ArrowDown' ||
                            (event.ctrlKey && event.key === 'n')
                        ) {
                            event.preventDefault();
                            setSelected((index) => Math.min(index + 1, items.length - 1));
                        } else if (
                            event.key === 'ArrowUp' ||
                            (event.ctrlKey && event.key === 'p')
                        ) {
                            event.preventDefault();
                            setSelected((index) => Math.max(index - 1, 0));
                        } else if (event.key === 'Enter') {
                            event.preventDefault();
                            run(items[selected]);
                        }
                    }}
                    placeholder={PLACEHOLDER[mode]}
                    spellCheck={false}
                    value={text}
                />
                <ul
                    className="m-0 max-h-[52vh] list-none overflow-y-auto p-1.5"
                    ref={list}
                    role="listbox"
                >
                    {items.map((item, index) => (
                        <li
                            aria-selected={index === selected}
                            className={`flex cursor-pointer items-baseline gap-2.5 rounded-md px-2.5 py-1.5 ${
                                index === selected ? 'bg-accent-bg text-fg' : 'text-body'
                            }`}
                            key={item.id}
                            onClick={() => run(item)}
                            onMouseMove={() => setSelected(index)}
                            role="option"
                        >
                            <span className="truncate">{item.label}</span>
                            {item.detail ? (
                                <span className="truncate text-[12px] text-muted">
                                    {item.detail}
                                </span>
                            ) : null}
                            {item.keys ? (
                                <span className="ml-auto shrink-0 font-mono text-[11.5px] text-muted">
                                    {item.keys}
                                </span>
                            ) : null}
                        </li>
                    ))}
                    {!items.length ? (
                        <li className="px-2.5 py-2 text-muted">
                            {mode !== 'workspace'
                                ? 'No matches'
                                : !query.trim()
                                  ? 'Type a name to search the whole folder'
                                  : found?.query !== query
                                    ? 'Searching…'
                                    : 'No matches'}
                        </li>
                    ) : null}
                </ul>
            </div>
        </div>
    );
}
