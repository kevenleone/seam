import { type EditorState, StateEffect, StateField } from '@codemirror/state';
import {
    Decoration,
    type DecorationSet,
    EditorView,
    ViewPlugin,
    type ViewUpdate,
    WidgetType,
} from '@codemirror/view';

import type { Blame } from '../lib/types';

import { api } from '../lib/api';
import { pathFacet } from './path';

interface Shown {
    decorations: DecorationSet;
    line: number;
}

const UNITS: [number, Intl.RelativeTimeFormatUnit][] = [
    [60 * 60 * 24 * 365, 'year'],
    [60 * 60 * 24 * 30, 'month'],
    [60 * 60 * 24 * 7, 'week'],
    [60 * 60 * 24, 'day'],
    [60 * 60, 'hour'],
    [60, 'minute'],
];

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

class BlameWidget extends WidgetType {
    constructor(readonly text: string) {
        super();
    }

    eq(other: BlameWidget): boolean {
        return other.text === this.text;
    }

    ignoreEvent(): boolean {
        return true;
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span');

        span.className = 'cm-blame';
        span.textContent = this.text;

        return span;
    }
}

const setBlame = StateEffect.define<null | Shown>();

const blameField = StateField.define<null | Shown>({
    create: () => null,
    provide: (field) =>
        EditorView.decorations.from(field, (shown) => shown?.decorations ?? Decoration.none),
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(setBlame)) {
                return effect.value;
            }
        }

        if (!value || transaction.docChanged) {
            return null;
        }

        return transaction.selection && currentLine(transaction.state) !== value.line
            ? null
            : value;
    },
});

/** Who last changed the cursor's line and when, faint at its end, once the cursor rests. */
const blamePlugin = ViewPlugin.fromClass(
    class {
        asked = 0;
        timer = 0;

        constructor(readonly view: EditorView) {
            this.schedule();
        }

        async ask(): Promise<void> {
            const { state } = this.view;
            const line = currentLine(state);
            const shown = state.field(blameField, false);

            if (line === null || shown?.line === line || !state.doc.line(line).text.trim()) {
                return;
            }

            const id = ++this.asked;
            const found = await api
                .blameLine(state.facet(pathFacet), line, state.doc.toString())
                .catch(() => null);

            if (id !== this.asked || this.view.state.doc !== state.doc || !found) {
                return;
            }

            if (currentLine(this.view.state) !== line) {
                return;
            }

            const end = state.doc.line(line).to;

            this.view.dispatch({
                effects: setBlame.of({
                    decorations: Decoration.set([
                        Decoration.widget({
                            side: 1,
                            widget: new BlameWidget(describe(found)),
                        }).range(end),
                    ]),
                    line,
                }),
            });
        }

        destroy(): void {
            window.clearTimeout(this.timer);
        }

        schedule(): void {
            window.clearTimeout(this.timer);
            this.timer = window.setTimeout(() => void this.ask(), 500);
        }

        update(update: ViewUpdate): void {
            if (update.docChanged || update.selectionSet) {
                this.schedule();
            }
        }
    },
);

export const inlineBlame = [blameField, blamePlugin];

/** The line of a single, empty cursor; null with a selection or several cursors. */
function currentLine(state: EditorState): null | number {
    const { main, ranges } = state.selection;

    return ranges.length === 1 && main.empty ? state.doc.lineAt(main.head).number : null;
}

function describe(blame: Blame): string {
    if (blame.uncommitted) {
        return 'Not committed yet';
    }

    const seconds = blame.time - Date.now() / 1000;
    const [size, unit] = UNITS.find(([length]) => Math.abs(seconds) >= length) ?? [1, 'second'];
    const when = unit === 'second' ? 'just now' : relative.format(Math.round(seconds / size), unit);

    return `${blame.author}, ${when} · ${blame.summary}`;
}
