import { EditorView } from '@codemirror/view';
import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { ServerStatus } from '../editor/intelligence';

import { hunkLines, revertChunk } from '../editor/gutter';
import { languageFor } from '../editor/languages';
import { installServer, restartServer, serverLanguageFor, trustFolder } from '../editor/lsp';
import { runCommand } from '../lib/commands';
import { useSettings } from '../lib/settings';
import {
    activate,
    attachView,
    baseName,
    closeChanges,
    closeTab,
    fileMeta,
    indentFor,
    openFile,
    recentFiles,
    showInView,
    showToast,
    useCode,
} from '../lib/store';
import { ChangesView } from './ChangesView';
import { CodeMark, Icon } from './Icon';
import { isMarkdown, MarkdownPreview } from './MarkdownPreview';

export function EditorPane(): ReactElement {
    const host = useRef<HTMLDivElement>(null);
    const active = useCode((state) => state.active);
    const unopenable = useCode((state) => (active ? state.unopenable[active] : undefined));
    const compare = useCode((state) => state.compare);
    const preview = useCode((state) => state.preview);
    const previewing = Boolean(preview && active && !unopenable && isMarkdown(active));
    const settings = useSettings();

    useLayoutEffect(() => {
        const view = new EditorView({ parent: host.current! });

        attachView(view);

        return () => {
            attachView(null);
            view.destroy();
        };
    }, []);

    useLayoutEffect(() => {
        showInView(unopenable ? null : active);

        if (compare && compare !== active) {
            closeChanges();
        }
    }, [active, compare, unopenable]);

    return (
        <div className="relative min-h-0 flex-1" style={{ fontSize: settings.fontSize }}>
            <div
                className={`absolute inset-y-0 left-0 ${previewing ? 'right-1/2' : 'right-0'} ${active && !unopenable ? '' : 'invisible'}`}
                ref={host}
            />
            {previewing ? (
                <div className="absolute inset-y-0 right-0 left-1/2 flex border-l border-line bg-app">
                    <MarkdownPreview key={active} path={active!} />
                </div>
            ) : null}
            {active && unopenable ? (
                <div className="absolute inset-0 grid place-items-center text-muted">
                    {unopenable === 'binary'
                        ? 'This file is binary, so it isn’t shown here.'
                        : 'This file is larger than 10 MB, so it isn’t opened here.'}
                </div>
            ) : null}
            {!active ? <EmptyEditor /> : null}
            {compare && compare === active ? <ChangesView key={compare} path={compare} /> : null}
            <HunkPopover />
        </div>
    );
}

const STATUS_CLASS: Record<string, string> = {
    A: 'text-add',
    C: 'text-warn',
    D: 'text-del',
    M: 'text-warn',
    R: 'text-add',
    U: 'text-add',
};

export function Breadcrumbs(): null | ReactElement {
    const active = useCode((state) => state.active);
    const preview = useCode((state) => state.preview);
    const name = useCode((state) => state.name);

    if (!active) {
        return null;
    }

    const parts = [name, ...active.split('/')];

    return (
        <nav
            aria-label="Breadcrumbs"
            className="flex h-[26px] shrink-0 items-center gap-1 overflow-hidden border-b border-line px-3.5 text-[12px] whitespace-nowrap text-muted"
        >
            {parts.map((part, index) => (
                <span className="flex items-center gap-1" key={`${index}:${part}`}>
                    {index ? <span className="text-dim">›</span> : null}
                    <span className={index === parts.length - 1 ? 'text-soft' : ''}>{part}</span>
                </span>
            ))}
            {isMarkdown(active) ? (
                <button
                    aria-pressed={preview}
                    className={`ml-auto rounded px-1.5 leading-[18px] ${preview ? 'bg-accent-bg text-fg' : 'hover:bg-hover hover:text-fg'}`}
                    onClick={() => void runCommand('toggle-preview')}
                    title="Toggle Markdown preview (⇧⌘V)"
                    type="button"
                >
                    Preview
                </button>
            ) : null}
        </nav>
    );
}

export function StatusBar(): ReactElement {
    const git = useCode((state) => state.git);
    const active = useCode((state) => state.active);
    const cursor = useCode((state) => state.cursor);
    const docs = useCode((state) => state.docs);
    const problems = useCode((state) => state.problems);
    const servers = useCode((state) => state.servers);
    const settings = useSettings();
    const dirty = Object.values(docs).filter((status) => status.dirty).length;
    const meta = active ? fileMeta(active) : undefined;
    const indent = active ? indentFor(active) : null;
    const status = active ? docs[active] : undefined;
    const language = active ? (languageFor(active)?.name ?? 'Plain Text') : null;
    const all = Object.values(problems).flat();
    const errors = all.filter((problem) => problem.severity === 'error').length;
    const warnings = all.length - errors;
    const item =
        'inline-flex h-[22px] items-center gap-1.5 rounded-[5px] px-[7px] hover:bg-hover hover:text-fg';
    const plain = 'inline-flex h-[22px] items-center px-[7px]';

    return (
        <footer className="flex h-7 shrink-0 items-center gap-0.5 overflow-hidden border-t border-line bg-panel px-1.5 text-[12px] whitespace-nowrap text-muted">
            {git ? (
                <button
                    className={`${item} font-mono`}
                    onClick={() => void runCommand('show-changes')}
                    title="Changes"
                    type="button"
                >
                    <Icon name="branch" size={12} />
                    {git.branch ?? 'detached'}
                    {git.ahead ? ` ↑${git.ahead}` : ''}
                    {git.behind ? ` ↓${git.behind}` : ''}
                </button>
            ) : null}
            <button
                className={item}
                onClick={() => useCode.setState({ panelOpen: true, panelTab: 'problems' })}
                title="Problems"
                type="button"
            >
                <Icon className={errors ? 'text-del' : ''} name="x" size={12} />
                {errors}
                <Icon className={warnings ? 'text-warn' : ''} name="warning" size={12} />
                {warnings}
            </button>
            {dirty ? (
                <button
                    className={item}
                    onClick={() => void runCommand('save-all')}
                    title="Save All (⌥⌘S)"
                    type="button"
                >
                    {dirty} unsaved
                </button>
            ) : null}
            {status?.diskChanged ? (
                <span className={`${plain} text-del`}>Changed on disk</span>
            ) : null}
            {status?.readOnly ? <span className={plain}>Read-only</span> : null}
            <span className="flex-1" />
            {active ? (
                <>
                    <span className={plain}>
                        Ln {cursor.line}, Col {cursor.column}
                        {cursor.selected ? ` (${cursor.selected} selected)` : ''}
                    </span>
                    {indent ? (
                        <span className={plain}>
                            {indent.tabs ? `Tabs: ${indent.size}` : `Spaces: ${indent.size}`}
                        </span>
                    ) : null}
                    <span className={plain}>{meta?.bom ? 'UTF-8 with BOM' : 'UTF-8'}</span>
                    <span className={plain}>{meta?.eol === 'crlf' ? 'CRLF' : 'LF'}</span>
                    <ServerItem className={item} path={active} servers={servers} />
                    <span className={plain}>{language}</span>
                    <button
                        className={item}
                        onClick={() => void runCommand('toggle-format-on-save')}
                        title={
                            settings.formatOnSave ? 'Format on save is on' : 'Format on save is off'
                        }
                        type="button"
                    >
                        {settings.formatOnSave ? 'Format ✓' : 'Format off'}
                    </button>
                </>
            ) : null}
        </footer>
    );
}

export function Tabs(): ReactElement {
    const tabs = useCode((state) => state.tabs);
    const active = useCode((state) => state.active);
    const docs = useCode((state) => state.docs);
    const git = useCode((state) => state.git);
    const strip = useRef<HTMLDivElement>(null);

    useEffect(() => {
        strip.current
            ?.querySelector('[aria-selected="true"]')
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [active]);

    const names = new Map<string, number>();
    const changes = new Map(git?.changes.map((change) => [change.path, change.status]));

    tabs.forEach((path) => names.set(baseName(path), (names.get(baseName(path)) ?? 0) + 1));

    return (
        <div
            className="flex h-9 shrink-0 [scrollbar-width:none] items-stretch overflow-x-auto border-b border-line bg-panel"
            ref={strip}
            role="tablist"
        >
            {tabs.map((path) => {
                const status = docs[path];
                const name = baseName(path);
                const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

                return (
                    <div
                        aria-selected={path === active}
                        className={`group flex max-w-[240px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-line pr-1.5 pl-3 ${
                            path === active
                                ? 'bg-app text-fg shadow-[inset_0_2px_0_var(--accent)]'
                                : 'text-muted hover:text-fg'
                        }`}
                        key={path}
                        onAuxClick={(event) => event.button === 1 && void closeTab(path)}
                        onClick={() => activate(path)}
                        role="tab"
                        title={path}
                    >
                        <span className="truncate">{name}</span>
                        {(names.get(name) ?? 0) > 1 && folder ? (
                            <span className="truncate text-[11px] text-dim">
                                {folder.split('/').pop()}
                            </span>
                        ) : null}
                        {changes.get(path) ? (
                            <span
                                className={`font-mono text-[11px] font-semibold ${STATUS_CLASS[changes.get(path)!]}`}
                            >
                                {changes.get(path)}
                            </span>
                        ) : null}
                        <button
                            aria-label={`Close ${name}`}
                            className="relative grid size-5 shrink-0 place-items-center rounded hover:bg-hover"
                            onClick={(event) => {
                                event.stopPropagation();
                                void closeTab(path);
                            }}
                            type="button"
                        >
                            {status?.dirty ? (
                                <span
                                    className={`size-2 rounded-full group-hover:hidden ${status.diskChanged ? 'bg-del' : 'bg-soft'}`}
                                />
                            ) : null}
                            <Icon
                                className={
                                    status?.dirty
                                        ? 'hidden group-hover:block'
                                        : 'opacity-0 group-hover:opacity-100 [[aria-selected=true]_&]:opacity-100'
                                }
                                name="x"
                                size={12}
                            />
                        </button>
                    </div>
                );
            })}
        </div>
    );
}

const START: [string, string, string][] = [
    ['Go to File', '⌘P', 'quick-open'],
    ['Find in Files', '⇧⌘F', 'find-in-files'],
    ['Commands', '⇧⌘P', 'commands'],
    ['New File', '⌘N', 'new-file'],
    ['Open Recent Folder', '⌃R', 'open-recent'],
];

function EmptyEditor(): ReactElement {
    const name = useCode((state) => state.name);
    const git = useCode((state) => state.git);
    const [recent] = useState(() => recentFiles().slice(0, 6));
    const changed = git?.changes.length ?? 0;

    return (
        <div className="absolute inset-0 overflow-auto">
            <div className="mx-auto flex min-h-full max-w-[640px] flex-col justify-center gap-8 px-10 py-12">
                <div className="flex items-center gap-4">
                    <CodeMark size={48} />
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-[22px] font-semibold tracking-tight text-fg">
                            {name}
                        </span>
                        <span className="flex items-center gap-2 text-[12.5px] text-muted">
                            {git?.branch ? (
                                <span className="flex items-center gap-1 font-mono">
                                    <Icon name="branch" size={12} /> {git.branch}
                                </span>
                            ) : null}
                            {git ? (
                                <span>
                                    {changed === 0
                                        ? 'No changes'
                                        : `${changed} changed file${changed === 1 ? '' : 's'}`}
                                </span>
                            ) : (
                                <span>Not a git repository</span>
                            )}
                        </span>
                    </div>
                </div>
                <div className="grid grid-cols-2 gap-8">
                    <section className="flex flex-col gap-1">
                        <h3 className="m-0 mb-1 px-2 text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">
                            Start
                        </h3>
                        {START.map(([label, keys, command]) => (
                            <button
                                className="flex items-center justify-between rounded-md px-2 py-1.5 text-left text-soft hover:bg-hover hover:text-fg"
                                key={command}
                                onClick={() => void runCommand(command)}
                                type="button"
                            >
                                <span>{label}</span>
                                <Keys keys={keys} />
                            </button>
                        ))}
                        {git ? (
                            <button
                                className="flex items-center justify-between rounded-md px-2 py-1.5 text-left text-soft hover:bg-hover hover:text-fg"
                                onClick={() => void runCommand('open-in-seam')}
                                type="button"
                            >
                                <span>Commit in Seam</span>
                                <Icon className="text-dim" name="external" size={12} />
                            </button>
                        ) : null}
                    </section>
                    <section className="flex min-w-0 flex-col gap-1">
                        <h3 className="m-0 mb-1 px-2 text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">
                            Recent files
                        </h3>
                        {recent.length === 0 ? (
                            <span className="px-2 py-1.5 leading-normal text-muted">
                                Files you open in this folder appear here.
                            </span>
                        ) : (
                            recent.map((path) => (
                                <button
                                    className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                                    key={path}
                                    onClick={() => void openFile(path)}
                                    title={path}
                                    type="button"
                                >
                                    <Icon className="shrink-0 text-dim" name="file" size={13} />
                                    <span className="shrink-0 text-fg">{baseName(path)}</span>
                                    <span className="truncate text-[12px] text-muted">
                                        {path.split('/').slice(0, -1).join('/')}
                                    </span>
                                </button>
                            ))
                        )}
                    </section>
                </div>
            </div>
        </div>
    );
}

function HunkPopover(): null | ReactElement {
    const hunk = useCode((state) => state.hunk);
    const box = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!hunk) {
            return;
        }

        const dismiss = (event: MouseEvent): void => {
            if (!box.current?.contains(event.target as Node)) {
                useCode.setState({ hunk: null });
            }
        };

        const escape = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                useCode.setState({ hunk: null });
            }
        };

        window.addEventListener('mousedown', dismiss, true);
        window.addEventListener('keydown', escape);
        box.current?.querySelector('button')?.focus();

        return () => {
            window.removeEventListener('mousedown', dismiss, true);
            window.removeEventListener('keydown', escape);
        };
    }, [hunk]);

    if (!hunk) {
        return null;
    }

    const { chunk, lineFrom, view } = hunk;
    const { added, removed } = hunkLines(view.state, chunk);
    const line = view.state.doc.lineAt(lineFrom).number;
    const coords = view.coordsAtPos(lineFrom);
    const frame = view.dom.getBoundingClientRect();
    const top = coords ? coords.bottom - frame.top + 4 : 40;
    const summary = [
        removed.length ? `${removed.length} removed` : '',
        added.length ? `${added.length} added` : '',
    ]
        .filter(Boolean)
        .join(', ');

    return (
        <div
            aria-label="Change since the last commit"
            className="absolute right-6 left-12 z-30 overflow-hidden rounded-lg border border-control-line bg-panel shadow-2xl"
            ref={box}
            role="dialog"
            style={{ top: Math.min(top, frame.height - 160) }}
        >
            <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
                <span className="text-soft">
                    Line {line} · {summary} since the last commit
                </span>
                <span className="flex-1" />
                <button
                    className="flex items-center gap-1.5 rounded-md border border-control-line bg-control px-2.5 py-1 text-del"
                    onClick={() => {
                        revertChunk(view, chunk);
                        useCode.setState({ hunk: null });
                        showToast(`Reverted the change at line ${line}. ⌘Z brings it back.`);
                        view.focus();
                    }}
                    type="button"
                >
                    <Icon name="undo" size={12} />
                    Revert
                </button>
                <button
                    aria-label="Close"
                    className="grid size-6 place-items-center rounded text-muted hover:bg-hover"
                    onClick={() => useCode.setState({ hunk: null })}
                    type="button"
                >
                    <Icon name="x" size={12} />
                </button>
            </div>
            <pre className="m-0 max-h-64 overflow-auto py-1 font-mono text-[12.5px] leading-relaxed">
                {removed.map((text, index) => (
                    <div className="bg-del-bg px-3 text-body" key={`removed-${index}`}>
                        <span className="mr-2 text-del select-none">−</span>
                        {text}
                    </div>
                ))}
                {added.map((text, index) => (
                    <div className="bg-add-bg px-3 text-body" key={`added-${index}`}>
                        <span className="mr-2 text-add select-none">+</span>
                        {text}
                    </div>
                ))}
            </pre>
        </div>
    );
}

function Keys({ keys }: { keys: string }): ReactElement {
    return (
        <span className="flex gap-0.5">
            {[...keys].map((key, index) => (
                <kbd
                    className="min-w-[18px] rounded border border-control-line bg-control px-1 text-center font-sans text-[11px] leading-[17px] text-muted"
                    key={index}
                >
                    {key}
                </kbd>
            ))}
        </span>
    );
}

function ServerItem({
    className,
    path,
    servers,
}: {
    className: string;
    path: string;
    servers: Record<string, ServerStatus>;
}): null | ReactElement {
    const language = serverLanguageFor(path);
    const server = language ? servers[language] : undefined;

    if (!language || !server) {
        return null;
    }

    const views: Record<ServerStatus['state'], [string, string, () => void]> = {
        busy: [`${server.name}: ${server.detail ?? 'working'}…`, '', () => undefined],
        installing: [`Installing ${server.name}…`, '', () => undefined],
        missing: [`Install ${server.name}`, 'text-warn', () => void installServer(language)],
        ready: [`${server.name} ✓`, '', () => undefined],
        starting: [`${server.name}…`, '', () => undefined],
        stopped: [`${server.name} stopped`, 'text-del', () => restartServer(language)],
        untrusted: [`Turn on ${server.name}`, 'text-accent', () => void trustFolder()],
    };
    const [label, tone, run] = views[server.state];

    return (
        <button
            className={`${className} max-w-[260px] truncate ${tone}`}
            onClick={run}
            title={
                server.state === 'stopped'
                    ? `${server.detail ?? ''}\nClick to start it again.`
                    : (server.detail ?? server.name)
            }
            type="button"
        >
            {label}
        </button>
    );
}
