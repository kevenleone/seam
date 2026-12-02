import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { Icon, type IconName } from '../Icon';

export interface PaneDefinition<TPane extends string> {
    Body: () => React.JSX.Element;
    icon: IconName;
    id: TPane;
    label: string;
    /** What the pane holds, so searching for a setting by name finds its pane. */
    terms: string;
}

/** Settings as a sheet over a window, or (`standalone`) filling a window of their own. */
export function SettingsFrame<TPane extends string>({
    close,
    footer,
    label,
    onPane,
    pane,
    panes,
    restore,
    standalone,
}: {
    close: () => void;
    footer: ReactNode;
    label: string;
    onPane: (pane: TPane) => void;
    pane: TPane;
    panes: PaneDefinition<TPane>[];
    restore: () => void;
    standalone?: boolean;
}) {
    const [filter, setFilter] = useState('');
    const sheet = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                close();
            }
        };

        window.addEventListener('keydown', onKey, true);
        sheet.current?.focus();

        return () => window.removeEventListener('keydown', onKey, true);
    }, [close]);

    const visible = useMemo(() => {
        const query = filter.trim().toLowerCase();

        return query
            ? panes.filter(
                  (definition) =>
                      definition.label.toLowerCase().includes(query) ||
                      definition.terms.includes(query),
              )
            : panes;
    }, [filter, panes]);

    const active = panes.find((definition) => definition.id === pane) ?? panes[0];

    return (
        <div
            className={
                standalone ? 'flex h-full' : 'fixed inset-0 z-50 flex items-center justify-center'
            }
        >
            {!standalone && (
                <div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" onClick={close} />
            )}
            <div
                aria-label={label}
                aria-modal={standalone ? undefined : 'true'}
                className={
                    standalone
                        ? 'flex h-full w-full overflow-hidden bg-app outline-none'
                        : 'relative flex h-[min(700px,calc(100%-64px))] w-[min(1000px,calc(100%-64px))] overflow-hidden rounded-2xl border border-control-line bg-app shadow-[0_40px_90px_-24px_var(--shadow)] outline-none'
                }
                ref={sheet}
                role={standalone ? undefined : 'dialog'}
                tabIndex={-1}
            >
                <nav
                    aria-label="Settings sections"
                    className={`flex w-[232px] flex-none flex-col border-r border-line bg-panel px-2.5 pb-2.5 ${standalone ? 'pt-[52px]' : 'pt-3.5'}`}
                    data-tauri-drag-region={standalone || undefined}
                >
                    <label className="mb-3 flex items-center gap-2 rounded-lg bg-control px-2.5 py-1.5 text-muted">
                        <Icon name="search" size={13} />
                        <input
                            className="min-w-0 flex-1 border-none bg-transparent text-fg outline-none"
                            onChange={(event) => setFilter(event.target.value)}
                            placeholder="Search settings"
                            value={filter}
                        />
                    </label>
                    <div className="flex flex-col gap-px overflow-auto">
                        {visible.map((definition) => {
                            const on = definition.id === active.id;

                            return (
                                <button
                                    aria-current={on ? 'page' : undefined}
                                    className={`flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left ${on ? 'bg-accent-bg font-semibold text-fg' : 'text-soft hover:bg-hover'}`}
                                    key={definition.id}
                                    onClick={() => onPane(definition.id)}
                                    type="button"
                                >
                                    <span
                                        className={`flex h-6 w-6 flex-none items-center justify-center rounded-md ${on ? 'bg-accent text-on-accent' : 'bg-control text-soft'}`}
                                    >
                                        <Icon name={definition.icon} size={14} />
                                    </span>
                                    {definition.label}
                                </button>
                            );
                        })}
                        {visible.length === 0 && (
                            <span className="px-2 py-2 text-muted">No matching settings.</span>
                        )}
                    </div>
                    <span className="flex-1" />
                    <div className="flex flex-col gap-1.5 border-t border-line px-2.5 pt-2.5">
                        <button
                            className="text-left text-[12px] text-muted hover:text-fg"
                            onClick={restore}
                            type="button"
                        >
                            Restore defaults
                        </button>
                        <span className="flex items-center gap-2 text-[12px] text-dim">
                            {footer}
                        </span>
                    </div>
                </nav>
                <section className="flex min-w-0 flex-1 flex-col">
                    <header
                        className="flex h-[52px] flex-none items-center border-b border-line pr-4 pl-6"
                        data-tauri-drag-region={standalone || undefined}
                    >
                        <h2 className="m-0 text-[15px] font-semibold">{active.label}</h2>
                        <button
                            aria-label="Close settings"
                            className="ml-auto rounded-lg p-1.5 text-muted hover:bg-hover hover:text-fg"
                            onClick={close}
                            type="button"
                        >
                            <Icon name="x" size={16} />
                        </button>
                    </header>
                    <div className="flex-1 overflow-auto px-6 pt-6 pb-8">
                        <active.Body />
                    </div>
                </section>
            </div>
        </div>
    );
}
