import { goToNextChunk, goToPreviousChunk, MergeView } from '@codemirror/merge';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import { languageFor } from '../editor/languages';
import { editorTheme, highlight } from '../editor/theme';
import { api } from '../lib/api';
import { baseName, closeChanges, focusEditor, stateOf, useCode } from '../lib/store';
import { Icon } from './Icon';

/** The file as of the last commit beside the editor's text, unsaved edits included. */
export function ChangesView({ path }: { path: string }): ReactElement {
    const host = useRef<HTMLDivElement>(null);
    const merge = useRef<MergeView | null>(null);
    const git = useCode((state) => state.git);
    const [status, setStatus] = useState<'loading' | 'ready' | 'same'>('loading');

    useEffect(() => {
        let live = true;
        const current = stateOf(path)?.doc.toString() ?? '';

        void (git ? api.headText(path) : Promise.resolve(null))
            .catch(() => null)
            .then((head) => {
                if (!live || !host.current) {
                    return;
                }

                const base = head ?? '';

                if (base === current) {
                    setStatus('same');

                    return;
                }

                const language = languageFor(path);
                const extensions: Extension[] = [
                    lineNumbers(),
                    EditorState.readOnly.of(true),
                    EditorView.editable.of(false),
                    editorTheme,
                    highlight,
                    language ? language.extension() : [],
                ];

                merge.current = new MergeView({
                    a: { doc: base, extensions },
                    b: { doc: current, extensions },
                    collapseUnchanged: { margin: 3, minSize: 6 },
                    gutter: true,
                    highlightChanges: true,
                    parent: host.current,
                });
                setStatus('ready');
                requestAnimationFrame(() => {
                    const view = merge.current?.b;

                    if (view) {
                        goToNextChunk({ dispatch: view.dispatch, state: view.state });
                    }
                });
            });

        return () => {
            live = false;
            merge.current?.destroy();
            merge.current = null;
        };
    }, [git, path]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape' && !useCode.getState().palette) {
                event.preventDefault();
                closeChanges();
                requestAnimationFrame(focusEditor);
            }
        };

        window.addEventListener('keydown', onKey);

        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const step = (forward: boolean): void => {
        const view = merge.current?.b;

        if (view) {
            (forward ? goToNextChunk : goToPreviousChunk)({
                dispatch: view.dispatch,
                state: view.state,
            });
        }
    };

    const close = (): void => {
        closeChanges();
        requestAnimationFrame(focusEditor);
    };

    const button =
        'grid size-[26px] place-items-center rounded-md text-muted hover:bg-hover hover:text-fg';

    return (
        <div className="absolute inset-0 z-10 flex flex-col bg-app">
            <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
                <span className="truncate font-medium text-fg">{baseName(path)}</span>
                <span className="truncate text-[12px] text-muted">
                    Last commit <span className="text-del">←</span>{' '}
                    <span className="text-add">→</span> your changes
                </span>
                <span className="flex-1" />
                {status === 'ready' ? (
                    <>
                        <button
                            aria-label="Previous change"
                            className={button}
                            onClick={() => step(false)}
                            title="Previous change"
                            type="button"
                        >
                            <Icon name="up" size={13} />
                        </button>
                        <button
                            aria-label="Next change"
                            className={button}
                            onClick={() => step(true)}
                            title="Next change"
                            type="button"
                        >
                            <Icon name="down" size={13} />
                        </button>
                    </>
                ) : null}
                <button
                    className="h-[26px] rounded-md border border-control-line bg-control px-2.5 text-[12px] text-fg hover:bg-hover"
                    onClick={close}
                    type="button"
                >
                    Edit File
                </button>
                <button
                    aria-label="Close changes"
                    className={button}
                    onClick={close}
                    title="Close (Esc)"
                    type="button"
                >
                    <Icon name="x" size={13} />
                </button>
            </div>
            {status === 'same' ? (
                <p className="m-0 px-4 py-3 text-muted">
                    This file is the same as in the last commit.
                </p>
            ) : null}
            <div className="changes-view min-h-0 flex-1 overflow-auto" ref={host} />
        </div>
    );
}
