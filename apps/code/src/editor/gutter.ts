import type { Chunk as ChunkType } from '@codemirror/merge';

import { Chunk } from '@codemirror/merge';
import {
    Compartment,
    type EditorState,
    Facet,
    RangeSetBuilder,
    StateField,
    Text,
} from '@codemirror/state';
import { type EditorView, gutter, GutterMarker } from '@codemirror/view';

export type { ChunkType as Chunk };

export interface HunkRequest {
    chunk: ChunkType;
    lineFrom: number;
    view: EditorView;
}

/** The text the change gutter compares against: the file in HEAD, or null outside git. */
export const baseFacet = Facet.define<null | Text, null | Text>({
    combine: (values) => values[0] ?? null,
});

export const baseCompartment = new Compartment();

export const hunkHandler = Facet.define<
    (request: HunkRequest) => void,
    ((request: HunkRequest) => void) | null
>({
    combine: (values) => values[0] ?? null,
});

export const chunksField = StateField.define<readonly ChunkType[]>({
    create: (state) => build(state),
    update(chunks, transaction) {
        const baseChanged =
            transaction.startState.facet(baseFacet) !== transaction.state.facet(baseFacet);

        return transaction.docChanged || baseChanged ? build(transaction.state) : chunks;
    },
});

class ChangeMark extends GutterMarker {
    constructor(readonly kind: 'add' | 'del' | 'mod') {
        super();
    }

    eq(other: ChangeMark): boolean {
        return other.kind === this.kind;
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span');

        span.className = `change-mark ${this.kind}`;

        return span;
    }
}

export function baseFor(text: null | string): null | Text {
    return text === null ? null : Text.of(text.split('\n'));
}

function build(state: EditorState): readonly ChunkType[] {
    const base = state.facet(baseFacet);

    return base ? Chunk.build(base, state.doc) : [];
}

const MARKS = {
    add: new ChangeMark('add'),
    del: new ChangeMark('del'),
    mod: new ChangeMark('mod'),
};

export function chunkAtLine(state: EditorState, lineFrom: number): ChunkType | undefined {
    const { doc } = state;
    const line = doc.lineAt(lineFrom);

    return state.field(chunksField).find((chunk) => {
        const start = doc.lineAt(Math.min(chunk.fromB, doc.length));

        if (chunk.fromB === chunk.toB || chunk.fromB > doc.length) {
            return start.from === line.from;
        }

        const end = doc.lineAt(Math.min(chunk.endB, doc.length));

        return line.from >= start.from && line.from <= end.from;
    });
}

export function hunkLines(
    state: EditorState,
    chunk: ChunkType,
): { added: string[]; removed: string[] } {
    const base = state.facet(baseFacet) ?? Text.empty;
    const { doc } = state;
    const removed =
        chunk.fromA === chunk.toA
            ? []
            : base.sliceString(chunk.fromA, Math.min(chunk.endA, base.length)).split('\n');
    const added =
        chunk.fromB === chunk.toB || chunk.fromB > doc.length
            ? []
            : doc.sliceString(chunk.fromB, Math.min(chunk.endB, doc.length)).split('\n');

    return { added, removed };
}

/** Puts a hunk back the way HEAD has it, as one undoable edit. */
export function revertChunk(view: EditorView, chunk: ChunkType): void {
    const base = view.state.facet(baseFacet);

    if (!base) {
        return;
    }

    const { doc } = view.state;
    let insert = base.sliceString(chunk.fromA, Math.max(chunk.fromA, chunk.toA - 1));

    if (chunk.fromA !== chunk.toA && chunk.toB <= doc.length) {
        insert += view.state.lineBreak;
    }

    view.dispatch({
        changes: { from: chunk.fromB, insert, to: Math.min(doc.length, chunk.toB) },
        userEvent: 'revert',
    });
}

function markers(view: EditorView) {
    const builder = new RangeSetBuilder<GutterMarker>();
    const { doc } = view.state;
    let last = -1;

    for (const chunk of view.state.field(chunksField)) {
        if (chunk.fromB === chunk.toB || chunk.fromB > doc.length) {
            const line = doc.lineAt(Math.min(chunk.fromB, doc.length));

            if (line.from > last) {
                builder.add(line.from, line.from, MARKS.del);
            }

            last = line.from;
            continue;
        }

        const mark = chunk.fromA === chunk.toA ? MARKS.add : MARKS.mod;
        const first = doc.lineAt(chunk.fromB).number;
        const end = doc.lineAt(Math.min(chunk.endB, doc.length)).number;

        for (let number = first; number <= end; number++) {
            const line = doc.line(number);

            if (line.from > last) {
                builder.add(line.from, line.from, mark);
            }

            last = line.from;
        }
    }

    return builder.finish();
}

export const changeGutter = [
    chunksField,
    gutter({
        class: 'cm-changeGutter',
        domEventHandlers: {
            mousedown(view, line) {
                const chunk = chunkAtLine(view.state, line.from);
                const handler = view.state.facet(hunkHandler);

                if (!chunk || !handler) {
                    return false;
                }

                handler({ chunk, lineFrom: line.from, view });

                return true;
            },
        },
        markers,
    }),
];
