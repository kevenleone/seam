import { type ReactElement, useEffect, useRef, useState } from 'react';

import { closeDialog, useCode } from '../lib/store';

export function DialogLayer(): null | ReactElement {
    const dialog = useCode((state) => state.dialog);
    const [input, setInput] = useState('');
    const field = useRef<HTMLInputElement>(null);
    const primary = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!dialog) {
            return;
        }

        setInput(dialog.input ?? '');
        requestAnimationFrame(() => {
            if (field.current) {
                const value = field.current.value;
                const dot = value.lastIndexOf('.');
                const slash = value.lastIndexOf('/') + 1;

                field.current.focus();
                field.current.setSelectionRange(slash, dot > slash ? dot : value.length);
            } else {
                primary.current?.focus();
            }
        });
    }, [dialog]);

    if (!dialog) {
        return null;
    }

    const primaryAction =
        dialog.actions.find((action) => action.tone === 'primary') ?? dialog.actions.at(-1);

    return (
        <div
            className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-[18vh]"
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    closeDialog(null);
                }
            }}
            onMouseDown={(event) => event.target === event.currentTarget && closeDialog(null)}
        >
            <form
                aria-label={dialog.title}
                className="w-[440px] rounded-xl border border-control-line bg-panel p-5 shadow-2xl"
                onSubmit={(event) => {
                    event.preventDefault();
                    closeDialog(primaryAction?.value ?? null, input);
                }}
                role="dialog"
            >
                <h2 className="m-0 text-[14px] font-semibold text-fg">{dialog.title}</h2>
                {dialog.message ? (
                    <p className="mt-2 mb-0 leading-relaxed text-soft">{dialog.message}</p>
                ) : null}
                {dialog.input !== undefined ? (
                    <input
                        className="mt-3 w-full rounded-md border border-control-line bg-control px-2.5 py-1.5 font-mono text-[13px] text-fg outline-none focus:border-accent"
                        onChange={(event) => setInput(event.target.value)}
                        ref={field}
                        spellCheck={false}
                        value={input}
                    />
                ) : null}
                <div className="mt-5 flex justify-end gap-2">
                    {dialog.actions.map((action) => (
                        <button
                            className={
                                action.tone === 'primary'
                                    ? 'rounded-md bg-accent px-3 py-1.5 font-medium text-on-accent'
                                    : action.tone === 'danger'
                                      ? 'rounded-md border border-control-line bg-control px-3 py-1.5 text-del'
                                      : 'rounded-md border border-control-line bg-control px-3 py-1.5 text-fg'
                            }
                            key={action.value}
                            onClick={() => closeDialog(action.value, input)}
                            ref={action === primaryAction ? primary : undefined}
                            type={action === primaryAction ? 'submit' : 'button'}
                        >
                            {action.label}
                        </button>
                    ))}
                </div>
            </form>
        </div>
    );
}
