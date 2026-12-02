import type {
    Completion,
    CompletionContext,
    CompletionResult,
    CompletionSource,
} from '@codemirror/autocomplete';

import { EditorView, keymap } from '@codemirror/view';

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

/** F12 and ⌘-click, both going to the definition of what is under them. */
export function definitionNavigation(goTo: (view: EditorView, pos: number) => void) {
    return [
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

export function hoverCard(info: HoverInfo): HTMLElement {
    const card = document.createElement('div');

    card.className = 'hover-card';

    if (info.signature) {
        const code = document.createElement('code');

        code.textContent = info.signature;
        card.append(code);
    }

    const notes = [info.documentation, ...info.tags].filter(Boolean).join('\n\n');

    if (notes) {
        const text = document.createElement('p');

        text.textContent = notes;
        card.append(text);
    }

    if (info.definition?.path) {
        const where = document.createElement('small');

        where.textContent = `${info.definition.path}:${info.definition.line} · F12 or ⌘-click to go there`;
        card.append(where);
    }

    return card;
}
