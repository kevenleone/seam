import { StateEffect, StateField } from '@codemirror/state';
import {
    Decoration,
    type DecorationSet,
    EditorView,
    ViewPlugin,
    type ViewUpdate,
    WidgetType,
} from '@codemirror/view';

import type { InlayHint } from './intelligence';

import { providerFacet } from './refactor';

class HintWidget extends WidgetType {
    constructor(readonly hint: InlayHint) {
        super();
    }

    eq(other: HintWidget): boolean {
        return (
            other.hint.label === this.hint.label &&
            other.hint.paddingLeft === this.hint.paddingLeft &&
            other.hint.paddingRight === this.hint.paddingRight
        );
    }

    ignoreEvent(): boolean {
        return true;
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span');

        span.className = `cm-inlay-hint${this.hint.paddingLeft ? ' cm-inlay-left' : ''}${this.hint.paddingRight ? ' cm-inlay-right' : ''}`;
        span.append(
            Object.assign(document.createElement('span'), { textContent: this.hint.label }),
        );

        return span;
    }
}

const setHints = StateEffect.define<DecorationSet>();

const hintField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    provide: (field) => EditorView.decorations.from(field),
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(setHints)) {
                return effect.value;
            }
        }

        return value.map(transaction.changes);
    },
});

/** Types and parameter names the language infers, drawn faintly in the visible lines. */
const hintPlugin = ViewPlugin.fromClass(
    class {
        asked = 0;
        timer = 0;

        constructor(readonly view: EditorView) {
            this.schedule(0);
        }

        async ask(): Promise<void> {
            const provider = this.view.state.facet(providerFacet);

            if (!provider) {
                return;
            }

            const { doc } = this.view.state;
            const { from, to } = this.view.viewport;
            const id = ++this.asked;
            const hints = await provider.inlayHints(this.view, from, to).catch(() => null);

            if (id !== this.asked || !hints || this.view.state.doc !== doc) {
                return;
            }

            const ranges = hints
                .filter((hint) => hint.pos >= 0 && hint.pos <= doc.length && hint.label.trim())
                .sort((first, second) => first.pos - second.pos)
                .map((hint) =>
                    Decoration.widget({
                        side: hint.kind === 'parameter' ? -1 : 1,
                        widget: new HintWidget(hint),
                    }).range(hint.pos),
                );

            this.view.dispatch({ effects: setHints.of(Decoration.set(ranges, true)) });
        }

        destroy(): void {
            window.clearTimeout(this.timer);
        }

        schedule(delay: number): void {
            window.clearTimeout(this.timer);
            this.timer = window.setTimeout(() => void this.ask(), delay);
        }

        update(update: ViewUpdate): void {
            if (update.docChanged) {
                this.schedule(600);
            } else if (update.viewportChanged) {
                this.schedule(200);
            }
        }
    },
);

export const inlayHints = [hintField, hintPlugin];
