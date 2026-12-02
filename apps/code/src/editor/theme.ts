import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

export const editorTheme = EditorView.theme({
    '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--hover) 55%, transparent)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--fg-soft)' },
    '.cm-changedLine': { backgroundColor: 'var(--add-bg) !important' },
    '.cm-changedText': { background: 'var(--add-line) !important' },
    '.cm-changeGutter': { width: '4px' },
    '.cm-changeGutter .cm-gutterElement': { cursor: 'pointer', padding: '0' },
    '.cm-chunkButtons': { insetInlineEnd: '10px', position: 'absolute', top: '2px', zIndex: '2' },
    '.cm-completionDetail': { color: 'var(--muted)', fontStyle: 'normal', marginLeft: '1.2em' },
    '.cm-completionMatchedText': {
        color: 'var(--accent)',
        fontWeight: '600',
        textDecoration: 'none',
    },
    '.cm-content': { caretColor: 'var(--accent)', padding: '6px 0 40vh' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    '.cm-deletedChunk': {
        backgroundColor: 'var(--del-bg)',
        paddingLeft: '6px',
        position: 'relative',
    },
    '.cm-deletedChunk .cm-deletedText, .cm-deletedChunk del': {
        background: 'var(--del-line)',
        textDecoration: 'none',
    },
    '.cm-foldGutter .cm-gutterElement': {
        color: 'var(--dim)',
        cursor: 'pointer',
        padding: '0 4px',
    },
    '.cm-foldPlaceholder': {
        backgroundColor: 'var(--control)',
        border: '1px solid var(--control-line)',
        borderRadius: '4px',
        color: 'var(--muted)',
        padding: '0 6px',
    },
    '.cm-gutters': { backgroundColor: 'var(--app)', border: 'none', color: 'var(--dim)' },
    '.cm-insertedLine': { backgroundColor: 'var(--add-bg) !important' },
    '.cm-lineNumbers .cm-gutterElement': {
        fontSize: '0.92em',
        minWidth: '40px',
        padding: '0 6px 0 14px',
    },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
        backgroundColor: 'transparent',
        borderRadius: '2px',
        outline: '1px solid var(--dim)',
    },
    '.cm-panel.cm-search': {
        fontFamily: 'var(--font-sans)',
        fontSize: '12.5px',
        padding: '8px 12px',
    },
    '.cm-panel.cm-search button, .cm-panel.cm-gotoLine button': {
        background: 'var(--control)',
        backgroundImage: 'none',
        border: '1px solid var(--control-line)',
        borderRadius: '6px',
        color: 'var(--fg)',
        font: '12.5px var(--font-sans)',
        padding: '3px 9px',
    },
    '.cm-panel.cm-search input, .cm-panel.cm-gotoLine input': {
        background: 'var(--control)',
        border: '1px solid var(--control-line)',
        borderRadius: '6px',
        color: 'var(--fg)',
        font: '13px var(--font-mono)',
        padding: '4px 8px',
    },
    '.cm-panel.cm-search label': { color: 'var(--muted)' },
    '.cm-panel button[name=close]': { color: 'var(--muted)', fontSize: '18px' },
    '.cm-panels': {
        backgroundColor: 'var(--panel)',
        borderColor: 'var(--line)',
        color: 'var(--fg)',
    },
    '.cm-panels-top': { borderBottom: '1px solid var(--line)' },
    '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        fontVariantLigatures: 'none',
        lineHeight: '1.6',
    },
    '.cm-searchMatch': { backgroundColor: 'var(--warn-bg)', outline: '1px solid var(--del-line)' },
    '.cm-searchMatch-selected': { backgroundColor: 'var(--del-line)' },
    '.cm-selectionMatch': {
        backgroundColor: 'var(--accent-bg)',
        outline: '1px solid var(--accent-line)',
    },
    '.cm-tooltip': {
        backgroundColor: 'var(--panel)',
        border: '1px solid var(--control-line)',
        borderRadius: '8px',
        boxShadow: '0 12px 32px var(--shadow)',
        color: 'var(--fg)',
        overflow: 'hidden',
    },
    '.cm-tooltip-autocomplete > ul': {
        fontFamily: 'var(--font-mono)',
        fontSize: '12.5px',
        maxHeight: '16em',
    },
    '.cm-tooltip-autocomplete > ul > li': {
        lineHeight: '1.5',
        padding: '3px 10px 3px 6px !important',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        background: 'var(--accent-bg)',
        color: 'var(--fg)',
    },
    '&': { backgroundColor: 'var(--app)', color: 'var(--fg-body)', height: '100%' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
        { backgroundColor: 'var(--accent-line) !important' },
});

export const highlight = syntaxHighlighting(
    HighlightStyle.define([
        {
            color: 'var(--syn-keyword)',
            tag: [
                tags.keyword,
                tags.modifier,
                tags.operatorKeyword,
                tags.controlKeyword,
                tags.definitionKeyword,
                tags.moduleKeyword,
                tags.self,
            ],
        },
        {
            color: 'var(--syn-string)',
            tag: [tags.string, tags.special(tags.string), tags.regexp, tags.character],
        },
        { color: 'var(--syn-number)', tag: [tags.number, tags.bool, tags.null, tags.atom] },
        {
            color: 'var(--syn-comment)',
            fontStyle: 'italic',
            tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
        },
        {
            color: 'var(--syn-function)',
            tag: [
                tags.function(tags.variableName),
                tags.function(tags.propertyName),
                tags.function(tags.definition(tags.variableName)),
                tags.macroName,
            ],
        },
        { color: 'var(--syn-type)', tag: [tags.typeName, tags.className, tags.namespace] },
        {
            color: 'var(--syn-attr)',
            tag: [tags.propertyName, tags.attributeName, tags.labelName, tags.meta],
        },
        { color: 'var(--fg)', fontWeight: '700', tag: tags.heading },
        { color: 'var(--accent)', tag: [tags.link, tags.url], textDecoration: 'underline' },
        { fontStyle: 'italic', tag: tags.emphasis },
        { fontWeight: '700', tag: tags.strong },
        { color: 'var(--syn-string)', tag: tags.monospace },
        { color: 'var(--fg-soft)', tag: [tags.punctuation, tags.separator, tags.bracket] },
        { color: 'var(--del)', tag: tags.invalid },
    ]),
);
