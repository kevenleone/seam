import type { ReactElement } from 'react';

import { useCode } from '../lib/store';

export function ToastView(): null | ReactElement {
    const toast = useCode((state) => state.toast);

    if (!toast) {
        return null;
    }

    return (
        <div
            className={`fixed bottom-10 left-1/2 z-40 flex max-w-[560px] -translate-x-1/2 items-center gap-3 rounded-lg border bg-panel px-3.5 py-2 shadow-xl ${
                toast.tone === 'error' ? 'border-del-line text-warn' : 'border-control-line text-fg'
            }`}
            role="status"
        >
            <span className="leading-snug">{toast.message}</span>
            {toast.action ? (
                <button
                    className="shrink-0 font-medium text-accent"
                    onClick={() => {
                        toast.action?.run();
                        useCode.setState({ toast: null });
                    }}
                    type="button"
                >
                    {toast.action.label}
                </button>
            ) : null}
        </div>
    );
}
