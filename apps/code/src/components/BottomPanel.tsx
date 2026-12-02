import { type ReactElement, useState } from 'react';

import { baseName, openFile, type PanelTab, useCode } from '../lib/store';
import { Icon } from './Icon';

const HEIGHT_KEY = 'seam-code.panelHeight';

export function BottomPanel(): null | ReactElement {
    const open = useCode((state) => state.panelOpen);
    const tab = useCode((state) => state.panelTab);
    const problems = useCode((state) => state.problems);
    const references = useCode((state) => state.references);
    const [height, setHeight] = useState(() => Number(localStorage.getItem(HEIGHT_KEY)) || 220);

    if (!open) {
        return null;
    }

    const count = Object.values(problems).reduce((total, list) => total + list.length, 0);

    const startResize = (event: React.PointerEvent): void => {
        const startY = event.clientY;
        const startHeight = height;
        let latest = startHeight;

        const move = (moveEvent: PointerEvent): void => {
            latest = Math.max(
                90,
                Math.min(window.innerHeight - 200, startHeight + startY - moveEvent.clientY),
            );
            setHeight(latest);
        };

        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            localStorage.setItem(HEIGHT_KEY, String(latest));
        };

        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const tabButton = (id: PanelTab, label: string, badge?: number): ReactElement => (
        <button
            aria-selected={tab === id}
            className={`h-[26px] rounded-md px-2.5 text-[12px] ${tab === id ? 'bg-tab text-fg' : 'text-muted hover:text-fg'}`}
            onClick={() => useCode.setState({ panelTab: id })}
            role="tab"
            type="button"
        >
            {label}
            {badge ? (
                <span className="ml-1.5 font-mono text-[11px] font-medium text-accent">
                    {badge}
                </span>
            ) : null}
        </button>
    );

    return (
        <>
            <div
                aria-label="Resize panel"
                aria-orientation="horizontal"
                className="relative h-px shrink-0 cursor-row-resize bg-line after:absolute after:inset-x-0 after:-inset-y-[3px] hover:bg-accent"
                onPointerDown={startResize}
                role="separator"
            />
            <section
                aria-label="Panel"
                className="flex shrink-0 flex-col bg-app"
                style={{ height }}
            >
                <div
                    className="flex h-[34px] shrink-0 items-center gap-1 pr-2 pl-2.5"
                    role="tablist"
                >
                    {tabButton('terminal', 'Terminal')}
                    {tabButton('problems', 'Problems', count)}
                    {references
                        ? tabButton('references', 'References', references.items.length)
                        : null}
                    <span className="flex-1" />
                    <button
                        aria-label="Hide panel"
                        className="grid size-[26px] place-items-center rounded-md text-muted hover:bg-hover hover:text-fg"
                        onClick={() => useCode.setState({ panelOpen: false })}
                        title="Hide panel (⌃`)"
                        type="button"
                    >
                        <Icon name="x" size={13} />
                    </button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto">
                    {tab === 'terminal' ? (
                        <TerminalSoon />
                    ) : tab === 'references' ? (
                        <ReferenceList />
                    ) : (
                        <ProblemList />
                    )}
                </div>
            </section>
        </>
    );
}

function ProblemList(): ReactElement {
    const problems = useCode((state) => state.problems);
    const entries = Object.entries(problems).sort(([first], [second]) =>
        first.localeCompare(second),
    );

    if (!entries.length) {
        return <p className="m-0 px-4 py-2 text-muted">No problems in the open files.</p>;
    }

    return (
        <ul className="m-0 list-none px-1.5 pb-2">
            {entries.flatMap(([path, list]) =>
                list.map((problem, index) => (
                    <li key={`${path}:${index}`}>
                        <button
                            className="flex w-full items-baseline gap-2 rounded-md px-2.5 py-1 text-left hover:bg-hover"
                            onClick={() =>
                                void openFile(path, { column: problem.column, line: problem.line })
                            }
                            type="button"
                        >
                            <Icon
                                className={`shrink-0 self-center ${problem.severity === 'error' ? 'text-del' : 'text-warn'}`}
                                name={problem.severity === 'error' ? 'x' : 'warning'}
                                size={12}
                            />
                            <span className="text-body">{problem.message.split('\n')[0]}</span>
                            <span className="shrink-0 font-mono text-[11.5px] text-muted">
                                {baseName(path)}:{problem.line}:{problem.column} · {problem.source}
                            </span>
                        </button>
                    </li>
                )),
            )}
        </ul>
    );
}

function ReferenceList(): ReactElement {
    const references = useCode((state) => state.references);

    if (!references) {
        return <p className="m-0 px-4 py-2 text-muted">Press ⇧F12 on a name to list its uses.</p>;
    }

    const files = [...new Set(references.items.map((item) => item.path))];

    return (
        <div className="px-1.5 pb-2">
            <p className="m-0 px-2.5 pt-0.5 pb-1.5 text-[12px] text-muted">
                {references.items.length} reference{references.items.length === 1 ? '' : 's'} to{' '}
                <code className="font-mono text-fg">{references.symbol}</code> in {files.length}{' '}
                file{files.length === 1 ? '' : 's'}
            </p>
            {files.map((path) => (
                <div key={path}>
                    <div className="flex items-center gap-1.5 px-2.5 py-1 text-fg" title={path}>
                        <Icon className="shrink-0 text-dim" name="file" size={13} />
                        <span className="shrink-0">{baseName(path)}</span>
                        <span className="truncate text-[12px] text-muted">
                            {path.split('/').slice(0, -1).join('/')}
                        </span>
                    </div>
                    {references.items
                        .filter((item) => item.path === path)
                        .map((item) => {
                            const text = item.preview;
                            const indent = text.length - text.trimStart().length;
                            const start = item.column - 1;
                            const end = start + item.length;

                            return (
                                <button
                                    className="flex w-full items-baseline gap-3 rounded-md py-0.5 pr-2.5 pl-8 text-left hover:bg-hover"
                                    key={`${item.line}:${item.column}`}
                                    onClick={() =>
                                        void openFile(path, {
                                            column: item.column,
                                            line: item.line,
                                        })
                                    }
                                    type="button"
                                >
                                    <span className="w-8 shrink-0 text-right font-mono text-[11.5px] text-dim">
                                        {item.line}
                                    </span>
                                    <span className="truncate font-mono text-[12px] text-soft">
                                        {text.slice(indent, Math.max(indent, start))}
                                        <mark className="rounded-sm bg-accent-bg text-fg">
                                            {text.slice(start, end)}
                                        </mark>
                                        {text.slice(end)}
                                    </span>
                                </button>
                            );
                        })}
                </div>
            ))}
        </div>
    );
}

function TerminalSoon(): ReactElement {
    return (
        <p className="m-0 px-4 py-2 text-muted">
            The built-in terminal comes next: your login shell, opened in this folder. Until then,
            ⌘-Tab to your terminal app.
        </p>
    );
}
