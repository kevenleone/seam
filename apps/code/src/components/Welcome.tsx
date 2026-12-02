import type { ReactElement } from 'react';

import { api } from '../lib/api';
import { updateSettings, useSettings } from '../lib/settings';
import { Icon } from './Icon';

export function Welcome(): ReactElement {
    const settings = useSettings();

    return (
        <div className="flex h-full flex-col bg-app text-fg">
            <div className="h-10 shrink-0" data-tauri-drag-region />
            <div className="mx-auto flex w-full max-w-[520px] flex-1 flex-col gap-6 px-8 pb-10">
                <div>
                    <h1 className="m-0 text-[22px] font-semibold">Seam Code</h1>
                    <p className="mt-1 mb-0 text-muted">
                        An editor for everyday work. Commit in Seam.
                    </p>
                </div>
                <button
                    className="flex items-center justify-center gap-2 self-start rounded-md bg-accent px-3.5 py-2 font-medium text-on-accent"
                    onClick={() => void api.openFolderDialog()}
                    type="button"
                >
                    <Icon name="folder" size={14} />
                    Open Folder…
                </button>
                <section className="min-h-0 flex-1">
                    <h2 className="mt-0 mb-2 text-[11px] font-semibold tracking-wide text-muted uppercase">
                        Recent
                    </h2>
                    {settings.recentFolders.length ? (
                        <ul className="m-0 list-none p-0">
                            {settings.recentFolders.map((path) => (
                                <li
                                    className="group flex items-center rounded-md hover:bg-hover"
                                    key={path}
                                >
                                    <button
                                        className="flex min-w-0 flex-1 flex-col px-2.5 py-1.5 text-left"
                                        onClick={() => void api.openRecent(path)}
                                        title={path}
                                        type="button"
                                    >
                                        <span className="truncate text-fg">
                                            {path.split('/').pop()}
                                        </span>
                                        <span className="truncate text-[12px] text-muted">
                                            {path}
                                        </span>
                                    </button>
                                    <button
                                        aria-label={`Remove ${path} from Recent`}
                                        className="mr-1.5 grid size-6 place-items-center rounded text-muted opacity-0 group-hover:opacity-100 hover:text-fg"
                                        onClick={() =>
                                            updateSettings({
                                                recentFolders: settings.recentFolders.filter(
                                                    (folder) => folder !== path,
                                                ),
                                            })
                                        }
                                        type="button"
                                    >
                                        <Icon name="x" size={12} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="m-0 text-muted">
                            Folders you open show up here. From a terminal, “seam-code .” opens the
                            current folder.
                        </p>
                    )}
                </section>
            </div>
        </div>
    );
}
