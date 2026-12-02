import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import type { CliStatus } from '../lib/types';

import { Button } from '../../../../src/components/ui';
import { useAppVersion } from '../../../../src/lib/version';
import { api } from '../lib/api';
import { updateSettings, useSettings } from '../lib/settings';
import { showToast } from '../lib/store';
import { CodeMark, Icon } from './Icon';
import { ToastView } from './ToastView';

const FEATURES = [
    [
        'Find anything fast',
        'Jump to a file with ⌘P, search the whole project with ⇧⌘F, and come back to a folder with ⌃R.',
    ],
    [
        'Saves you can trust',
        'Formats on save with the project’s own tools, never overwrites a file changed on disk, and keeps unsaved edits through a crash.',
    ],
    [
        'Write here, commit in Seam',
        'See changed lines as you type, revert a hunk, and hand the folder to Seam to stage and commit.',
    ],
];

const home = (path: string): string => path.replace(/^\/Users\/[^/]+/, '~');

export function Welcome(): ReactElement {
    const version = useAppVersion();
    const { recentFolders } = useSettings();
    const [dropping, setDropping] = useState(false);
    const [cli, setCli] = useState<CliStatus | null>(null);
    const list = useRef<HTMLUListElement>(null);

    useEffect(() => {
        void api.cliStatus().then(setCli);

        const window = getCurrentWebviewWindow();
        const offs = [
            window.listen<string>('menu', (event) => {
                if (event.payload === 'settings') {
                    void api.openSettingsWindow();
                } else if (event.payload === 'open-recent') {
                    list.current?.querySelector('button')?.focus();
                }
            }),
            window.onDragDropEvent((event) => {
                if (event.payload.type === 'enter' || event.payload.type === 'over') {
                    setDropping(true);
                } else if (event.payload.type === 'leave') {
                    setDropping(false);
                } else {
                    setDropping(false);
                    event.payload.paths.forEach((path) => void api.openRecent(path));
                }
            }),
        ];

        return () => offs.forEach((off) => void off.then((stop) => stop()));
    }, []);

    const installCli = async (): Promise<void> => {
        try {
            setCli(await api.setCliInstalled(true));
        } catch (error) {
            if (error) {
                showToast(String(error), 'error');
            }
        }
    };

    const forget = (path: string): void =>
        updateSettings({ recentFolders: recentFolders.filter((folder) => folder !== path) });

    return (
        <div className="flex h-full bg-app text-fg">
            <div
                className="flex w-[430px] shrink-0 flex-col gap-6 px-9 pt-14 pb-7"
                data-tauri-drag-region
            >
                <div className="flex items-center gap-4" data-tauri-drag-region>
                    <CodeMark size={64} />
                    <div className="flex flex-col">
                        <span className="text-[30px] font-semibold tracking-tight">Seam Code</span>
                        <span className="text-muted">Version {version}</span>
                    </div>
                </div>
                <ul className="m-0 flex list-none flex-col gap-4 p-0">
                    {FEATURES.map(([title, text]) => (
                        <li className="flex flex-col gap-0.5" key={title}>
                            <span className="font-semibold">{title}</span>
                            <span className="leading-normal text-soft">{text}</span>
                        </li>
                    ))}
                </ul>
                <span className="flex-1" />
                <button
                    className="flex items-center gap-1.5 self-start text-[12px] text-muted hover:text-fg"
                    onClick={() => void api.openSettingsWindow()}
                    type="button"
                >
                    <Icon name="gear" size={12} /> Settings
                    <span className="font-mono text-[11px] text-dim">⌘,</span>
                </button>
            </div>
            <div
                className={`flex min-w-0 flex-1 flex-col gap-2.5 overflow-hidden border-l border-line p-6 pt-12 ${dropping ? 'bg-accent-bg' : 'bg-panel'}`}
            >
                <Button
                    className="justify-start"
                    onClick={() => void api.openFolderDialog()}
                    size="lg"
                >
                    <Icon name="folder" /> Open Folder… <span className="flex-1" />
                    <span className="font-mono text-[11px] text-muted">⌘O</span>
                </Button>
                {cli && !cli.installed ? (
                    <Button className="justify-start" onClick={() => void installCli()} size="lg">
                        <Icon name="terminal" /> Install the {cli.name} command…
                    </Button>
                ) : null}
                <span className="mt-3 text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">
                    Recent
                </span>
                {recentFolders.length === 0 ? (
                    <span className="leading-normal text-muted">
                        Folders you open appear here. Drop a folder on this window, or run “
                        {cli?.name ?? 'seam-code'} .” in a terminal.
                    </span>
                ) : (
                    <ul
                        className="m-0 flex min-h-0 min-w-0 list-none flex-col gap-0.5 overflow-auto p-0"
                        ref={list}
                    >
                        {recentFolders.map((path) => (
                            <li
                                className="group flex min-w-0 items-center rounded-md focus-within:bg-hover hover:bg-hover"
                                key={path}
                            >
                                <button
                                    className="flex min-w-0 flex-1 flex-col px-2.5 py-1.5 text-left outline-none"
                                    onClick={() => void api.openRecent(path)}
                                    title={path}
                                    type="button"
                                >
                                    <span className="truncate font-medium">
                                        {path.split('/').pop()}
                                    </span>
                                    <span className="truncate text-[12px] text-muted">
                                        {home(path.split('/').slice(0, -1).join('/'))}
                                    </span>
                                </button>
                                <button
                                    aria-label="Show in Finder"
                                    className="hidden px-1.5 text-muted group-hover:block hover:text-fg"
                                    onClick={() => void api.revealFolder(path)}
                                    title="Show in Finder"
                                    type="button"
                                >
                                    <Icon name="external" size={12} />
                                </button>
                                <button
                                    aria-label="Remove from list"
                                    className="hidden px-2 text-muted group-hover:block hover:text-fg"
                                    onClick={() => forget(path)}
                                    title="Remove from list"
                                    type="button"
                                >
                                    <Icon name="x" size={12} />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            <ToastView />
        </div>
    );
}
