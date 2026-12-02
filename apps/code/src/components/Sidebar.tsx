import { type ReactElement, useEffect, useMemo, useState } from 'react';

import type { Change, Entry } from '../lib/types';

import { runCommand } from '../lib/commands';
import {
    askText,
    baseName,
    openChanges,
    openFile,
    renamePath,
    replaceAll,
    runSearch,
    setSearch,
    trashPath,
    useCode,
} from '../lib/store';
import { Icon } from './Icon';

interface Node {
    children: Node[];
    dir: boolean;
    name: string;
    path: string;
}

function buildTree(entries: Entry[]): Node[] {
    const root: Node = { children: [], dir: true, name: '', path: '' };
    const folders = new Map<string, Node>([['', root]]);

    for (const entry of entries) {
        const slash = entry.path.lastIndexOf('/');
        const parent = folders.get(slash === -1 ? '' : entry.path.slice(0, slash));

        if (!parent) {
            continue;
        }

        const node: Node = {
            children: [],
            dir: entry.dir,
            name: entry.path.slice(slash + 1),
            path: entry.path,
        };

        parent.children.push(node);

        if (entry.dir) {
            folders.set(entry.path, node);
        }
    }

    const sort = (nodes: Node[]): Node[] =>
        nodes
            .sort((first, second) =>
                first.dir === second.dir
                    ? first.name.localeCompare(second.name)
                    : first.dir
                      ? -1
                      : 1,
            )
            .map((node) => ({ ...node, children: sort(node.children) }));

    return sort(root.children);
}

const STATUS_CLASS: Record<string, string> = {
    A: 'text-add',
    C: 'text-warn',
    D: 'text-del',
    M: 'text-warn',
    R: 'text-add',
    U: 'text-add',
};

interface Menu {
    node: Node;
    x: number;
    y: number;
}

export function Sidebar(): ReactElement {
    const side = useCode((state) => state.side);

    return (
        <aside className="flex min-h-0 w-full flex-col bg-panel">
            {side === 'files' ? (
                <FileTree />
            ) : side === 'search' ? (
                <SearchPanel />
            ) : (
                <ChangesPanel />
            )}
        </aside>
    );
}

function ChangesPanel(): ReactElement {
    const git = useCode((state) => state.git);
    const active = useCode((state) => state.active);

    if (!git) {
        return (
            <>
                <Header title="Changes" />
                <p className="px-3 text-muted">This folder isn’t in a git repository.</p>
            </>
        );
    }

    return (
        <>
            <Header
                actions={
                    <IconButton
                        label="Open in Seam"
                        name="external"
                        onClick={() => void runCommand('open-in-seam')}
                    />
                }
                title={`Changes · ${git.changes.length}`}
            />
            <div className="min-h-0 flex-1 overflow-y-auto pb-4">
                {git.changes.map((change: Change) => (
                    <button
                        className={`flex h-[26px] w-full items-center gap-1.5 truncate px-3 text-left ${
                            change.path === active
                                ? 'bg-selected text-fg'
                                : 'text-body hover:bg-hover'
                        }`}
                        disabled={change.status === 'D'}
                        key={change.path}
                        onClick={() =>
                            change.status === 'M' || change.status === 'R'
                                ? openChanges(change.path)
                                : void openFile(change.path)
                        }
                        title={change.from ? `${change.from} → ${change.path}` : change.path}
                        type="button"
                    >
                        <span
                            className={`w-3 shrink-0 font-mono text-[11px] ${STATUS_CLASS[change.status]}`}
                        >
                            {change.status}
                        </span>
                        <span
                            className={`truncate ${change.status === 'D' ? 'line-through opacity-60' : ''}`}
                        >
                            {baseName(change.path)}
                        </span>
                        <span className="truncate text-[11.5px] text-muted">
                            {change.path.includes('/')
                                ? change.path.slice(0, change.path.lastIndexOf('/'))
                                : ''}
                        </span>
                    </button>
                ))}
                {!git.changes.length ? (
                    <p className="px-3 text-muted">Nothing changed since the last commit.</p>
                ) : null}
            </div>
            <div className="border-t border-line p-3">
                <button
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-accent px-3 py-1.5 font-medium text-on-accent"
                    onClick={() => void runCommand('open-in-seam')}
                    type="button"
                >
                    <Icon name="external" size={13} />
                    Stage and commit in Seam
                </button>
            </div>
        </>
    );
}

function FileTree(): ReactElement {
    const entries = useCode((state) => state.entries);
    const truncated = useCode((state) => state.truncated);
    const name = useCode((state) => state.name);
    const active = useCode((state) => state.active);
    const git = useCode((state) => state.git);
    const tree = useMemo(() => buildTree(entries), [entries]);
    const [open, setOpen] = useState<Set<string>>(() => new Set());
    const [menu, setMenu] = useState<Menu | null>(null);

    const statuses = useMemo(() => {
        const map = new Map<string, string>();

        for (const change of git?.changes ?? []) {
            map.set(change.path, change.status);

            let folder = change.path;

            while (folder.includes('/')) {
                folder = folder.slice(0, folder.lastIndexOf('/'));

                if (!map.has(folder)) {
                    map.set(folder, 'dot');
                }
            }
        }

        return map;
    }, [git]);

    useEffect(() => {
        if (!active?.includes('/')) {
            return;
        }

        setOpen((current) => {
            const next = new Set(current);
            let folder = active;

            while (folder.includes('/')) {
                folder = folder.slice(0, folder.lastIndexOf('/'));
                next.add(folder);
            }

            return next.size === current.size ? current : next;
        });
    }, [active]);

    useEffect(() => {
        if (!menu) {
            return;
        }

        const dismiss = (): void => setMenu(null);

        window.addEventListener('mousedown', dismiss);
        window.addEventListener('blur', dismiss);

        return () => {
            window.removeEventListener('mousedown', dismiss);
            window.removeEventListener('blur', dismiss);
        };
    }, [menu]);

    const toggle = (path: string): void =>
        setOpen((current) => {
            const next = new Set(current);

            if (!next.delete(path)) {
                next.add(path);
            }

            return next;
        });

    const rename = async (node: Node): Promise<void> => {
        const answer = await askText({
            actions: [
                { label: 'Cancel', value: 'cancel' },
                { label: 'Rename', tone: 'primary', value: 'rename' },
            ],
            input: node.path,
            message: 'Edit the path to move it to another folder too.',
            title: `Rename ${node.name}`,
        });
        const target =
            answer?.choice === 'rename' ? answer.input.trim().replace(/^\/+|\/+$/g, '') : '';

        if (target) {
            await renamePath(node.path, target);
        }
    };

    const rows: ReactElement[] = [];

    const walk = (nodes: Node[], depth: number): void => {
        for (const node of nodes) {
            const status = statuses.get(node.path);
            const expanded = open.has(node.path);

            rows.push(
                <button
                    className={`flex h-[26px] w-full items-center gap-1.5 truncate pr-2 text-left ${
                        node.path === active ? 'bg-selected text-fg' : 'text-body hover:bg-hover'
                    }`}
                    key={node.path}
                    onClick={() => (node.dir ? toggle(node.path) : void openFile(node.path))}
                    onContextMenu={(event) => {
                        event.preventDefault();
                        setMenu({ node, x: event.clientX, y: event.clientY });
                    }}
                    style={{ paddingLeft: 10 + depth * 12 }}
                    title={node.path}
                    type="button"
                >
                    <Icon
                        className="shrink-0 text-dim"
                        name={node.dir ? (expanded ? 'chevronDown' : 'chevronRight') : 'file'}
                        size={node.dir ? 12 : 13}
                    />
                    <span
                        className={`truncate ${status && status !== 'dot' ? STATUS_CLASS[status] : ''}`}
                    >
                        {node.name}
                    </span>
                    <span className="flex-1" />
                    {status === 'dot' ? (
                        <span className="size-1.5 shrink-0 rounded-full bg-warn opacity-70" />
                    ) : status ? (
                        <span className={`shrink-0 font-mono text-[11px] ${STATUS_CLASS[status]}`}>
                            {status}
                        </span>
                    ) : null}
                </button>,
            );

            if (node.dir && expanded) {
                walk(node.children, depth + 1);
            }
        }
    };

    walk(tree, 0);

    return (
        <>
            <Header
                actions={
                    <>
                        <IconButton
                            label="New File"
                            name="newFile"
                            onClick={() => void runCommand('new-file')}
                        />
                        <IconButton
                            label="New Folder"
                            name="newFolder"
                            onClick={() => void runCommand('new-folder')}
                        />
                        <IconButton
                            label="Collapse Folders"
                            name="collapse"
                            onClick={() => setOpen(new Set())}
                        />
                    </>
                }
                title={name}
            />
            <div className="min-h-0 flex-1 overflow-y-auto pb-6" role="tree">
                {rows}
                {truncated ? (
                    <p className="px-3 py-2 text-[12px] text-muted">
                        Showing the first 50,000 entries. Quick open (⌘P) and search still find the
                        rest.
                    </p>
                ) : null}
            </div>
            {menu ? (
                <div
                    className="fixed z-50 min-w-[180px] rounded-lg border border-control-line bg-panel p-1 shadow-xl"
                    onMouseDown={(event) => event.stopPropagation()}
                    style={{ left: menu.x, top: menu.y }}
                >
                    {[
                        ['Rename…', () => void rename(menu.node)],
                        [
                            'Copy Path',
                            () =>
                                void navigator.clipboard.writeText(
                                    `${useCode.getState().root}/${menu.node.path}`,
                                ),
                        ],
                        [
                            'Copy Relative Path',
                            () => void navigator.clipboard.writeText(menu.node.path),
                        ],
                        ['Move to Trash', () => void trashPath(menu.node.path)],
                    ].map(([label, run]) => (
                        <button
                            className={`block w-full rounded px-2.5 py-1 text-left hover:bg-accent-bg ${label === 'Move to Trash' ? 'text-del' : 'text-fg'}`}
                            key={label as string}
                            onClick={() => {
                                setMenu(null);
                                (run as () => void)();
                            }}
                            type="button"
                        >
                            {label as string}
                        </button>
                    ))}
                </div>
            ) : null}
        </>
    );
}

function Header({ actions, title }: { actions?: ReactElement; title: string }): ReactElement {
    return (
        <div className="flex h-9 shrink-0 items-center gap-1 pr-2 pl-3.5 text-[11.5px] font-semibold text-muted">
            <span className="truncate">{title}</span>
            <span className="flex-1" />
            {actions}
        </div>
    );
}

/** The matched line, trimmed of indentation, with the match ranges (UTF-16 offsets) marked. */
function Highlighted({ line, ranges }: { line: string; ranges: [number, number][] }): ReactElement {
    const indent = line.length - line.trimStart().length;
    const parts: ReactElement[] = [];
    let at = indent;

    ranges.forEach(([start, end], index) => {
        if (start < at) {
            return;
        }

        parts.push(<span key={`text-${index}`}>{line.slice(at, start)}</span>);
        parts.push(
            <mark
                className="rounded-sm bg-warn-bg text-fg outline outline-del-line"
                key={`match-${index}`}
            >
                {line.slice(start, end)}
            </mark>,
        );
        at = end;
    });
    parts.push(<span key="rest">{line.slice(at)}</span>);

    return <>{parts}</>;
}

function IconButton({
    label,
    name,
    onClick,
}: {
    label: string;
    name: Parameters<typeof Icon>[0]['name'];
    onClick: () => void;
}): ReactElement {
    return (
        <button
            aria-label={label}
            className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-fg"
            onClick={onClick}
            title={label}
            type="button"
        >
            <Icon name={name} size={14} />
        </button>
    );
}

function SearchPanel(): ReactElement {
    const search = useCode((state) => state.search);
    const { query } = search;
    const total =
        search.result?.files.reduce(
            (sum, file) => sum + file.lines.reduce((count, line) => count + line.ranges.length, 0),
            0,
        ) ?? 0;

    useEffect(() => {
        const timer = window.setTimeout(() => void runSearch(), 220);

        return () => window.clearTimeout(timer);
    }, [query]);

    const setQuery = (patch: Partial<typeof query>): void =>
        setSearch({ query: { ...query, ...patch } });

    return (
        <>
            <Header title="Search" />
            <div className="flex flex-col gap-1.5 px-3 pb-2">
                <div className="field pr-1">
                    <input
                        autoFocus
                        className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono text-[12.5px] text-fg outline-none"
                        id="search-input"
                        onChange={(event) => setQuery({ text: event.target.value })}
                        placeholder="Search"
                        spellCheck={false}
                        value={query.text}
                    />
                    <Toggle
                        label="Match Case"
                        on={query.caseSensitive}
                        onClick={() => setQuery({ caseSensitive: !query.caseSensitive })}
                        text="Aa"
                    />
                    <Toggle
                        label="Whole Word"
                        on={query.wholeWord}
                        onClick={() => setQuery({ wholeWord: !query.wholeWord })}
                        text="ab"
                    />
                    <Toggle
                        label="Regular Expression"
                        on={query.regex}
                        onClick={() => setQuery({ regex: !query.regex })}
                        text=".*"
                    />
                </div>
                <div className="field gap-1 pr-1">
                    <input
                        className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono text-[12.5px] text-fg outline-none"
                        onChange={(event) => setSearch({ replace: event.target.value })}
                        placeholder="Replace"
                        spellCheck={false}
                        value={search.replace}
                    />
                    <IconButton
                        label="Replace All"
                        name="replace"
                        onClick={() => void replaceAll()}
                    />
                </div>
                <p className="m-0 text-[12px] text-muted">
                    {search.error
                        ? search.error
                        : search.busy
                          ? 'Searching…'
                          : search.result
                            ? `${total} result${total === 1 ? '' : 's'} in ${search.result.files.length} file${search.result.files.length === 1 ? '' : 's'}${search.result.truncated ? ' (stopped at 2,000)' : ''}`
                            : 'Skips .git and what the repository ignores.'}
                </p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pb-6">
                {search.result?.files.map((file) => (
                    <div key={file.path}>
                        <button
                            className="flex w-full items-center gap-1.5 truncate px-3 py-1 text-left text-fg hover:bg-hover"
                            onClick={() => void openFile(file.path, { line: file.lines[0].line })}
                            title={file.path}
                            type="button"
                        >
                            <Icon className="shrink-0 text-dim" name="file" size={13} />
                            <span className="truncate font-medium">{baseName(file.path)}</span>
                            <span className="truncate text-[11.5px] text-muted">
                                {file.path.includes('/')
                                    ? file.path.slice(0, file.path.lastIndexOf('/'))
                                    : ''}
                            </span>
                        </button>
                        {file.lines.map((line) => (
                            <button
                                className="block w-full truncate py-0.5 pr-3 pl-8 text-left font-mono text-[12px] text-soft hover:bg-hover"
                                key={line.line}
                                onClick={() =>
                                    void openFile(file.path, {
                                        column: line.ranges[0][0] + 1,
                                        line: line.line,
                                    })
                                }
                                type="button"
                            >
                                <Highlighted line={line.text} ranges={line.ranges} />
                            </button>
                        ))}
                    </div>
                ))}
            </div>
        </>
    );
}

function Toggle({
    label,
    on,
    onClick,
    text,
}: {
    label: string;
    on: boolean;
    onClick: () => void;
    text: string;
}): ReactElement {
    return (
        <button
            aria-label={label}
            aria-pressed={on}
            className={`grid h-6 min-w-6 place-items-center rounded px-1 font-mono text-[11.5px] ${
                on ? 'bg-accent-bg text-accent' : 'text-muted hover:text-fg'
            }`}
            onClick={onClick}
            title={label}
            type="button"
        >
            {text}
        </button>
    );
}
