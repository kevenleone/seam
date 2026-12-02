import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';

/** Briefly tints the line starting at a position, so the eye finds where a jump landed. */
export const flashLine = StateEffect.define<number>();

const FLASH = Decoration.line({ class: 'cm-flash-line' });

export const flashField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    provide: (field) => EditorView.decorations.from(field),
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(flashLine)) {
                return Decoration.set([FLASH.range(effect.value)]);
            }
        }

        return transaction.docChanged ? Decoration.none : value;
    },
});
