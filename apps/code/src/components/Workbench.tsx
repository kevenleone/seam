import { getCurrentWindow } from '@tauri-apps/api/window';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import type { FsChanged } from '../lib/types';

import { runCommand } from '../lib/commands';
import { rememberFolder, useSettings } from '../lib/settings';
import {
    applySettings,
    ask,
    dirtyPaths,
    initFolder,
    onFsChanged,
    openFile,
    redoFileAction,
    saveAll,
    showToast,
    type Side,
    undoFileAction,
    useCode,
} from '../lib/store';
import { BottomPanel } from './BottomPanel';
import { DialogLayer } from './DialogLayer';
import { Breadcrumbs, EditorPane, StatusBar, Tabs } from './Editor';
import { CodeMark, Icon, type IconName } from './Icon';
import { Palette } from './Palette';
import { SettingsModal } from './settings/SettingsModal';
import { Sidebar } from './Sidebar';
import { ToastView } from './ToastView';

const SIDE_WIDTH_KEY = 'seam-code.sideWidth';

export function Workbench({
    file,
    position,
}: {
    file: null | string;
    position?: { column: number; line: number };
}): ReactElement {
    const name = useCode((state) => state.name);
    const git = useCode((state) => state.git);
    const side = useCode((state) => state.side);
    const sideOpen = useCode((state) => state.sideOpen);
    const panelOpen = useCode((state) => state.panelOpen);
    const settings = useSettings();
    const [width, setWidth] = useState(() => Number(localStorage.getItem(SIDE_WIDTH_KEY)) || 260);
    const [resizing, setResizing] = useState(false);

    useEffect(() => {
        if (sideOpen && side === 'search') {
            requestAnimationFrame(() =>
                document.querySelector<HTMLInputElement>('#search-input')?.focus(),
            );
        }
    }, [side, sideOpen]);

    const ready = useRef(false);

    useEffect(() => {
        const window = getCurrentWindow();
        const offs = [
            window.listen<string>('menu', (event) => void runCommand(event.payload)),
            window.listen<FsChanged>('fs-changed', (event) => void onFsChanged(event.payload)),
            window.listen<{ path: string; position: { column: number; line: number } | null }>(
                'open-file',
                (event) => void openFile(event.payload.path, event.payload.position ?? undefined),
            ),
            window.onCloseRequested(async (event) => {
                const dirty = dirtyPaths();

                if (!dirty.length) {
                    return;
                }

                event.preventDefault();

                const choice = await ask({
                    actions: [
                        { label: 'Cancel', value: 'cancel' },
                        { label: 'Don’t Save', tone: 'danger', value: 'discard' },
                        { label: 'Save All', tone: 'primary', value: 'save' },
                    ],
                    message: `${dirty.length} file${dirty.length === 1 ? ' has' : 's have'} unsaved changes.`,
                    title: 'Save changes before closing?',
                });

                if (choice === 'save') {
                    await saveAll();

                    if (dirtyPaths().length) {
                        return;
                    }
                } else if (choice !== 'discard') {
                    return;
                }

                // Unsaved edits stay recoverable: drafts are kept until a save or an explicit discard.
                if (choice === 'discard') {
                    localStorage.removeItem(`seam-code.drafts:${useCode.getState().root}`);
                }

                await window.destroy();
            }),
        ];

        return () => {
            offs.forEach((off) => void off.then((unlisten) => unlisten()));
        };
    }, []);

    // Listeners above are added and removed with the component (StrictMode mounts it twice);
    // the folder itself is loaded once.
    useEffect(() => {
        if (ready.current) {
            return;
        }

        ready.current = true;
        void initFolder()
            .then(async () => {
                rememberFolder(useCode.getState().root);

                if (file) {
                    await openFile(file, position);
                }
            })
            .catch((error: unknown) => showToast(String(error), 'error'));
    }, [file]);

    useEffect(() => {
        applySettings();
    }, [settings]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.ctrlKey && event.key === 'Tab') {
                event.preventDefault();
                void runCommand(event.shiftKey ? 'previous-tab' : 'next-tab');
            } else if (
                event.metaKey &&
                !event.altKey &&
                ['Digit0', 'Equal', 'Minus'].includes(event.code)
            ) {
                // ⌘+ is ⇧⌘= on most layouts, which the menu's ⌘= doesn't catch.
                event.preventDefault();
                void runCommand(
                    event.code === 'Equal'
                        ? 'zoom-in'
                        : event.code === 'Minus'
                          ? 'zoom-out'
                          : 'zoom-reset',
                );
            } else if (event.altKey && !event.metaKey && event.code === 'KeyZ') {
                event.preventDefault();
                void runCommand('toggle-wrap');
            } else if (event.metaKey && event.code === 'KeyZ' && !isTextField(event.target)) {
                event.preventDefault();
                void (event.shiftKey ? redoFileAction() : undoFileAction());
            }
        };

        window.addEventListener('keydown', onKey);

        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const startResize = (event: React.PointerEvent): void => {
        const startX = event.clientX;
        const startWidth = width;

        setResizing(true);

        const move = (moveEvent: PointerEvent): void => {
            setWidth(Math.max(180, Math.min(560, startWidth + moveEvent.clientX - startX)));
        };

        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            setResizing(false);
            setWidth((current) => {
                localStorage.setItem(SIDE_WIDTH_KEY, String(current));

                return current;
            });
        };

        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const rail: [Side, IconName, string][] = [
        ['files', 'files', 'Files (⇧⌘E)'],
        ['search', 'search', 'Search (⇧⌘F)'],
        ['changes', 'changes', 'Changes (⇧⌘G)'],
    ];
    const changeCount = git?.changes.length ?? 0;
    const railButton = (pressed: boolean): string =>
        `relative grid size-[34px] place-items-center rounded-lg ${
            pressed ? 'bg-tab text-fg' : 'text-dim hover:bg-hover hover:text-fg'
        }`;

    return (
        <div className="flex h-full flex-col bg-app text-fg">
            <header
                className="flex h-[46px] shrink-0 items-center gap-2.5 border-b border-line bg-panel pr-3 pl-[84px] whitespace-nowrap"
                data-tauri-drag-region
            >
                <span className="flex items-center gap-2 font-semibold" data-tauri-drag-region>
                    <CodeMark size={22} />
                    Seam Code
                </span>
                {name ? (
                    <span
                        className="truncate border-l border-line pl-2.5 font-semibold text-soft"
                        data-tauri-drag-region
                    >
                        {name}
                    </span>
                ) : null}
                {git ? (
                    <span
                        className="inline-flex h-7 max-w-[260px] items-center gap-1.5 truncate rounded-md border border-control-line bg-control px-2.5 font-mono text-[12px]"
                        title="Branch (switch branches in Seam)"
                    >
                        <Icon className="shrink-0 text-muted" name="branch" size={13} />
                        <span className="truncate">{git.branch ?? 'detached HEAD'}</span>
                    </span>
                ) : null}
                <span className="h-full flex-1" data-tauri-drag-region />
                {git ? (
                    <button
                        className="inline-flex h-[30px] items-center gap-2 rounded-[7px] border border-control-line bg-control px-3 hover:bg-hover"
                        onClick={() => void runCommand('open-in-seam')}
                        title="Stage and commit these changes in Seam"
                        type="button"
                    >
                        Open in Seam
                        {changeCount ? (
                            <span className="font-mono text-[11px] font-medium text-accent">
                                {changeCount}
                            </span>
                        ) : null}
                    </button>
                ) : null}
                <button
                    className="inline-flex h-[30px] items-center gap-2 rounded-[7px] px-3 text-muted hover:bg-hover hover:text-fg"
                    onClick={() => void runCommand('quick-open')}
                    title="Go to file"
                    type="button"
                >
                    <Icon name="search" size={14} />
                    Go to file
                    <kbd className="font-mono text-[11px] text-muted">⌘P</kbd>
                </button>
            </header>
            <div className="flex min-h-0 flex-1">
                <nav
                    aria-label="Sidebar views"
                    className="flex w-[46px] shrink-0 flex-col items-center gap-1 border-r border-line bg-panel py-2"
                >
                    {rail.map(([id, icon, label]) => (
                        <button
                            aria-label={label}
                            aria-pressed={sideOpen && side === id}
                            className={railButton(sideOpen && side === id)}
                            key={id}
                            onClick={() =>
                                useCode.setState({ side: id, sideOpen: !(sideOpen && side === id) })
                            }
                            title={label}
                            type="button"
                        >
                            <Icon name={icon} size={18} />
                            {id === 'changes' && changeCount ? (
                                <span className="absolute top-px right-px h-[15px] min-w-[15px] rounded-full bg-accent px-1 font-mono text-[9.5px] leading-[15px] font-semibold text-on-accent">
                                    {changeCount > 99 ? '99+' : changeCount}
                                </span>
                            ) : null}
                        </button>
                    ))}
                    <span className="flex-1" />
                    <button
                        aria-label="Toggle panel (⌃`)"
                        aria-pressed={panelOpen}
                        className={railButton(panelOpen)}
                        onClick={() => void runCommand('toggle-panel')}
                        title="Terminal and Problems (⌃`)"
                        type="button"
                    >
                        <Icon name="terminal" size={18} />
                    </button>
                    <button
                        aria-label="Settings"
                        className={railButton(false)}
                        onClick={() => void runCommand('settings')}
                        title="Settings (⌘,)"
                        type="button"
                    >
                        <Icon name="gear" size={18} />
                    </button>
                </nav>
                {/* Kept mounted while closed so it can slide; the inner width stays put so its
                    content is clipped rather than reflowed. */}
                <div
                    aria-hidden={!sideOpen}
                    className={`flex min-h-0 shrink-0 overflow-hidden ${resizing ? '' : 'transition-[width] duration-200 ease-out motion-reduce:transition-none'}`}
                    inert={!sideOpen}
                    style={{ width: sideOpen ? width : 0 }}
                >
                    <div className="flex min-h-0 shrink-0" style={{ width }}>
                        <Sidebar />
                    </div>
                </div>
                {sideOpen ? (
                    <>
                        <div
                            aria-label="Resize sidebar"
                            aria-orientation="vertical"
                            className="relative w-px shrink-0 cursor-col-resize bg-line after:absolute after:-inset-x-[3px] after:inset-y-0 hover:bg-accent"
                            onPointerDown={startResize}
                            role="separator"
                        />
                    </>
                ) : null}
                <main className="flex min-w-0 flex-1 flex-col">
                    <Tabs />
                    <Breadcrumbs />
                    <EditorPane />
                    <BottomPanel />
                </main>
            </div>
            <StatusBar />
            <Palette />
            <SettingsModal />
            <DialogLayer />
            <ToastView />
        </div>
    );
}

function isTextField(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null;

    return Boolean(
        element?.closest('input, textarea, select, .cm-editor, [contenteditable="true"]'),
    );
}
