import type {
    Completion,
    CompletionContext,
    CompletionResult,
    CompletionSource,
} from '@codemirror/autocomplete';

import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin } from '@codemirror/view';

export interface Definition {
    column: number;
    line: number;
    /** Null when the definition isn't a file in this folder: a bundled library or a toolchain. */
    path: null | string;
}

export interface HoverInfo {
    definition: Definition | null;
    documentation: string;
    from: number;
    signature: string;
    tags: string[];
    to: number;
}

export interface IntelligenceHooks {
    onDefinition: (definition: Definition) => void;
    onProblems: (path: string, problems: Problem[]) => void;
    onServer: (language: string, status: null | ServerStatus) => void;
}

export interface Problem {
    column: number;
    line: number;
    message: string;
    severity: 'error' | 'info' | 'warning';
    source: string;
}

export interface ServerStatus {
    detail?: string;
    name: string;
    state: 'busy' | 'installing' | 'missing' | 'ready' | 'starting' | 'stopped' | 'untrusted';
}

export const COMPLETION_TYPES: Record<string, Completion['type']> = {
    class: 'class',
    constant: 'constant',
    constructor: 'function',
    enum: 'enum',
    enumMember: 'enum',
    field: 'property',
    function: 'function',
    interface: 'interface',
    keyword: 'keyword',
    method: 'method',
    module: 'namespace',
    property: 'property',
    struct: 'class',
    type: 'type',
    variable: 'variable',
};

const setLink = StateEffect.define<{ from: number; to: number } | null>();

const LINK = Decoration.mark({ class: 'cm-definition-link' });

const linkField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    provide: (field) => EditorView.decorations.from(field),
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(setLink)) {
                return effect.value
                    ? Decoration.set([LINK.range(effect.value.from, effect.value.to)])
                    : Decoration.none;
            }
        }

        return transaction.docChanged ? Decoration.none : value;
    },
});

/** Underlines the word under the pointer while ⌘ is held, as a link to its definition. */
const linkHover = ViewPlugin.fromClass(
    class {
        mouse: { x: number; y: number } | null = null;

        constructor(readonly view: EditorView) {}

        show(held: boolean): void {
            const pos = held && this.mouse ? this.view.posAtCoords(this.mouse) : null;
            const word = pos === null ? null : this.view.state.wordAt(pos);
            const key = word ? `${word.from}:${word.to}` : null;

            let shown: null | string = null;

            this.view.state.field(linkField).between(0, this.view.state.doc.length, (from, to) => {
                shown = `${from}:${to}`;
            });

            if (key === shown) {
                return;
            }

            this.view.dispatch({
                effects: setLink.of(word ? { from: word.from, to: word.to } : null),
            });
        }
    },
    {
        eventHandlers: {
            keydown(event) {
                if (event.key === 'Meta') {
                    this.show(true);
                }
            },
            keyup(event) {
                if (event.key === 'Meta') {
                    this.show(false);
                }
            },
            mouseleave() {
                this.mouse = null;
                this.show(false);
            },
            mousemove(event) {
                this.mouse = { x: event.clientX, y: event.clientY };
                this.show(event.metaKey);
            },
        },
    },
);

/** F12 and ⌘-click, both going to the definition of what is under them. */
export function definitionNavigation(goTo: (view: EditorView, pos: number) => void) {
    return [
        linkField,
        linkHover,
        keymap.of([
            {
                key: 'F12',
                run: (view) => {
                    goTo(view, view.state.selection.main.head);

                    return true;
                },
            },
        ]),
        EditorView.domEventHandlers({
            mousedown: (event, view) => {
                if (!event.metaKey || event.button !== 0 || event.shiftKey || event.altKey) {
                    return false;
                }

                const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });

                if (pos === null) {
                    return false;
                }

                event.preventDefault();
                view.dispatch({ effects: setLink.of(null) });
                goTo(view, pos);

                return true;
            },
        }),
    ];
}

/** The language's own completions (keywords, words in the file), for when no server answers. */
export async function fallbackCompletions(
    context: CompletionContext,
): Promise<CompletionResult | null> {
    for (const source of context.state.languageDataAt<CompletionSource>(
        'autocomplete',
        context.pos,
    )) {
        if (typeof source === 'function') {
            const result = await source(context);

            if (result) {
                return result;
            }
        }
    }

    return null;
}
