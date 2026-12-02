import {
    autocompletion,
    closeBrackets,
    closeBracketsKeymap,
    completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
    bracketMatching,
    foldGutter,
    foldKeymap,
    indentOnInput,
    indentUnit,
} from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension, type Text } from '@codemirror/state';
import {
    crosshairCursor,
    drawSelection,
    dropCursor,
    EditorView,
    highlightActiveLine,
    highlightActiveLineGutter,
    highlightSpecialChars,
    keymap,
    lineNumbers,
    rectangularSelection,
} from '@codemirror/view';

import type { Settings } from '../lib/settings';
import type { IntelligenceHooks } from './intelligence';

import { inlineBlame } from './blame';
import { flashField } from './flash';
import { baseCompartment, baseFacet, changeGutter, hunkHandler, type HunkRequest } from './gutter';
import { inlayHints } from './inlayHints';
import { languageFor } from './languages';
import { languageServerCompletions, languageServerSupport, serverLanguageFor } from './lsp';
import { pathFacet } from './path';
import { editorTheme, highlight } from './theme';
import { isTypeScript, typescriptCompletions, typescriptSupport } from './typescript';

export interface EditorHooks extends IntelligenceHooks {
    onChange: (path: string, state: EditorState) => void;
    onHunk: (request: HunkRequest) => void;
    onSelection: (path: string, state: EditorState) => void;
}

export interface Indent {
    size: number;
    tabs: boolean;
}

const options = new Compartment();
const readOnly = new Compartment();

export function createState(
    path: string,
    text: string,
    base: null | Text,
    settings: Settings,
    indent: Indent,
    hooks: EditorHooks,
    isReadOnly: boolean,
): EditorState {
    const language = languageFor(path);
    const server = serverLanguageFor(path);
    const typescript = isTypeScript(path);
    const completions = typescript
        ? typescriptCompletions(path)
        : server
          ? languageServerCompletions(path, server)
          : null;

    return EditorState.create({
        doc: text,
        extensions: [
            pathFacet.of(path),
            lineNumbers(),
            highlightActiveLineGutter(),
            changeGutter,
            foldGutter({ closedText: '›', openText: '⌄' }),
            highlightSpecialChars(),
            history(),
            drawSelection(),
            dropCursor(),
            EditorState.allowMultipleSelections.of(true),
            indentOnInput(),
            bracketMatching(),
            closeBrackets(),
            autocompletion({
                activateOnTyping: true,
                override: completions ? [completions] : undefined,
            }),
            rectangularSelection(),
            crosshairCursor(),
            highlightActiveLine(),
            flashField,
            highlightSelectionMatches(),
            search({ top: true }),
            keymap.of([
                ...closeBracketsKeymap,
                ...defaultKeymap,
                ...searchKeymap,
                ...historyKeymap,
                ...foldKeymap,
                ...completionKeymap,
                indentWithTab,
            ]),
            editorTheme,
            highlight,
            language ? language.extension() : [],
            typescript
                ? typescriptSupport(path, hooks)
                : server
                  ? languageServerSupport(path, server, hooks)
                  : [],
            baseCompartment.of(baseFacet.of(base)),
            hunkHandler.of(hooks.onHunk),
            options.of(optionExtensions(settings, indent)),
            readOnly.of(EditorState.readOnly.of(isReadOnly)),
            EditorView.updateListener.of((update) => {
                if (update.docChanged) {
                    hooks.onChange(path, update.state);
                } else if (update.selectionSet) {
                    hooks.onSelection(path, update.state);
                }
            }),
        ],
    });
}

function optionExtensions(settings: Settings, indent: Indent): Extension {
    return [
        settings.wordWrap ? EditorView.lineWrapping : [],
        settings.inlineBlame ? inlineBlame : [],
        settings.inlayHints ? inlayHints : [],
        EditorState.tabSize.of(indent.size),
        indentUnit.of(indent.tabs ? '\t' : ' '.repeat(indent.size)),
        EditorView.theme({ '&': { fontSize: `${settings.fontSize}px` } }),
    ];
}

export const reconfigure = {
    base: (base: null | Text) => baseCompartment.reconfigure(baseFacet.of(base)),
    options: (settings: Settings, indent: Indent) =>
        options.reconfigure(optionExtensions(settings, indent)),
};

export { pathFacet };
