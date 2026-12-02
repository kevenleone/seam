import { diff } from '@codemirror/merge';
import {
    EditorSelection,
    type EditorState,
    type Text,
    type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { create } from 'zustand';

import type { HunkRequest } from '../editor/gutter';
import type {
    Definition,
    Problem,
    Reference,
    ServerStatus,
    TextEdit,
} from '../editor/intelligence';
import type { Entry, Eol, FsChanged, GitState, Query, SearchResult } from './types';

import { flashLine } from '../editor/flash';
import { canFormat, format, type PrettierConfig, readPrettierConfig } from '../editor/format';
import { baseFacet, baseFor } from '../editor/gutter';
import { closeServerFile, installServer, type ServerLanguage, trustFolder } from '../editor/lsp';
import { createState, type Indent, reconfigure } from '../editor/setup';
import { closeTypeScriptFile, forgetTypeScriptFiles } from '../editor/typescript';
import { api } from './api';
import { type FileStyle, parseEditorconfig, styleFor } from './editorconfig';
import { getSettings } from './settings';

export interface Dialog {
    actions: DialogAction[];
    input?: string;
    message: string;
    resolve: (choice: null | string, input?: string) => void;
    title: string;
}
export interface DialogAction {
    label: string;
    tone?: 'danger' | 'primary';
    value: string;
}

export interface DocStatus {
    dirty: boolean;
    /** Changed or removed on disk while it had unsaved edits. */
    diskChanged: boolean;
    readOnly: boolean;
}

export type PaletteMode =
    'commands' | 'files' | 'line' | 'new' | 'recent' | 'symbols' | 'workspace';

export type PanelTab = 'problems' | 'references' | 'terminal';
export interface References {
    items: ({ preview: string } & Reference)[];
    symbol: string;
}

export type Side = 'changes' | 'files' | 'search';

export interface Toast {
    action?: { label: string; run: () => void };
    id: number;
    message: string;
    tone?: 'error';
}

interface CodeState {
    active: null | string;
    /** The file shown against the last commit, over the editor. */
    compare: null | string;
    cursor: { column: number; line: number; selected: number };
    dialog: Dialog | null;
    docs: Record<string, DocStatus>;
    entries: Entry[];
    git: GitState | null;
    hunk: HunkRequest | null;
    name: string;
    palette: { initial: string; mode: PaletteMode } | null;
    panelOpen: boolean;
    panelTab: PanelTab;
    /** Markdown files show a rendered preview beside the editor. */
    preview: boolean;
    problems: Record<string, Problem[]>;
    references: null | References;
    root: string;
    search: SearchState;
    /** Each language server's state, by language. */
    servers: Record<string, ServerStatus>;
    settingsOpen: boolean;
    side: Side;
    sideOpen: boolean;
    tabs: string[];
    toast: null | Toast;
    truncated: boolean;
    /** Files that can't be edited here, shown in place of an editor. */
    unopenable: Record<string, 'binary' | 'tooLarge'>;
}

interface FileMeta {
    bom: boolean;
    eol: Eol;
    /** The bytes on disk this buffer was read from or last saved as; null for a file not yet on disk. */
    hash: null | string;
    savedDoc: Text;
}

interface FileUndo {
    redo: () => Promise<void>;
    undo: () => Promise<void>;
}

interface SearchState {
    busy: boolean;
    error: null | string;
    query: Query;
    replace: string;
    result: null | SearchResult;
}

export const useCode = create<CodeState>(() => ({
    active: null,
    compare: null,
    cursor: { column: 1, line: 1, selected: 0 },
    dialog: null,
    docs: {},
    entries: [],
    git: null,
    hunk: null,
    name: '',
    palette: null,
    panelOpen: false,
    panelTab: 'problems',
    preview: false,
    problems: {},
    references: null,
    root: '',
    search: {
        busy: false,
        error: null,
        query: { caseSensitive: false, regex: false, text: '', wholeWord: false },
        replace: '',
        result: null,
    },
    servers: {},
    settingsOpen: false,
    side: 'files',
    sideOpen: true,
    tabs: [],
    toast: null,
    truncated: false,
    unopenable: {},
}));

const set = useCode.setState;
const get = useCode.getState;

const states = new Map<string, EditorState>();
const files = new Map<string, FileMeta>();
const scrolls = new Map<string, number>();
const undoStack: FileUndo[] = [];
const redoStack: FileUndo[] = [];

let view: EditorView | null = null;
let viewPath: null | string = null;
let pendingReveal: { column: number; line: number } | null = null;
let prettierConfig: PrettierConfig = null;
let editorconfig: ReturnType<typeof parseEditorconfig> = [];
let toastId = 0;

// MARK: Editor view

export function attachView(editor: EditorView | null): void {
    view = editor;
    viewPath = null;
}

export function currentView(): EditorView | null {
    return view && viewPath ? view : null;
}

export function focusEditor(): void {
    view?.focus();
}

/** Swaps the mounted editor to `path`, keeping the state it leaves. */
export function showInView(path: null | string): void {
    if (!view) {
        return;
    }

    if (viewPath && viewPath !== path) {
        states.set(viewPath, view.state);
        scrolls.set(viewPath, view.scrollDOM.scrollTop);
    }

    const next = path ? states.get(path) : undefined;

    if (!path || !next) {
        viewPath = null;

        return;
    }

    const target = pendingReveal;

    pendingReveal = null;

    if (viewPath !== path) {
        const switching = viewPath !== null;

        view.setState(next);
        viewPath = path;

        if (switching) {
            view.dom.classList.remove('cm-swap');
            void view.dom.offsetWidth;
            view.dom.classList.add('cm-swap');
        }

        const top = scrolls.get(path) ?? 0;

        // Restoring the old scroll would undo a jump to a line, so the jump replaces it.
        requestAnimationFrame(() =>
            target ? reveal(target.line, target.column) : view?.scrollDOM.scrollTo({ top }),
        );
    } else if (target) {
        reveal(target.line, target.column);
    }

    updateCursor(view.state);
}

export function stateOf(path: string): EditorState | undefined {
    return view && viewPath === path ? view.state : states.get(path);
}

/**
 * Applies a rename's or a fix's edits as unsaved changes, opening the files it touches as tabs.
 * Saving them goes through the usual check that the file on disk is still the one read.
 */
async function applyEdits(edits: TextEdit[], label: string): Promise<boolean> {
    const byPath = new Map<string, TextEdit[]>();

    for (const edit of edits) {
        byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), edit]);
    }

    for (const path of byPath.keys()) {
        if (!(await loadBuffer(path).catch(() => false)) || get().docs[path]?.readOnly) {
            showToast(`${label} needs to change ${path}, which can’t be edited here.`, 'error');

            return false;
        }
    }

    let count = 0;

    for (const [path, list] of byPath) {
        const doc = stateOf(path)!.doc;
        const changes = list
            .map((edit) => ({
                from: offsetIn(doc, edit.start),
                insert: edit.newText,
                to: offsetIn(doc, edit.end),
            }))
            .sort((first, second) => first.from - second.from || first.to - second.to)
            .filter(
                (change, index, all) =>
                    index === 0 ||
                    change.from !== all[index - 1].from ||
                    change.to !== all[index - 1].to,
            );

        count += changes.length;
        dispatchTo(path, { changes, userEvent: 'input.refactor' });
    }

    const { tabs } = get();
    const opened = [...byPath.keys()].filter((path) => !tabs.includes(path));

    if (opened.length) {
        set({ tabs: [...tabs, ...opened] });
        saveSession();
    }

    if (byPath.size > 1 || !byPath.has(viewPath ?? '')) {
        showToast(
            `${label}: ${count} change${count === 1 ? '' : 's'} in ${byPath.size} file${byPath.size === 1 ? '' : 's'}, not saved yet. Each file’s ⌘Z undoes it there.`,
        );
    }

    return true;
}

function dispatchTo(path: string, spec: TransactionSpec): void {
    if (view && viewPath === path) {
        view.dispatch(spec);

        return;
    }

    const state = states.get(path);

    if (state) {
        const transaction = state.update(spec);

        states.set(path, transaction.state);

        if (transaction.docChanged) {
            onChange(path, transaction.state);
        }
    }
}

/** Scrolls `anchor` to the middle with a short glide; a long way is mostly jumped first. */
function glideTo(editor: EditorView, anchor: number): void {
    const scroller = editor.scrollDOM;
    const block = editor.lineBlockAt(anchor);
    const offset = editor.documentTop - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const goal = Math.max(0, offset + block.top + block.height / 2 - scroller.clientHeight / 2);
    const distance = goal - scroller.scrollTop;
    const path = viewPath;

    if (Math.abs(distance) < 2) {
        return;
    }

    if (Math.abs(distance) > scroller.clientHeight * 1.5) {
        scroller.scrollTop = goal - Math.sign(distance) * scroller.clientHeight * 0.75;
    }

    scroller.scrollTo({ behavior: 'smooth', top: goal });

    // Heights of lines never drawn are estimates, so the glide can stop short of the line.
    window.setTimeout(() => {
        if (view === editor && viewPath === path) {
            editor.dispatch({ effects: EditorView.scrollIntoView(anchor, { y: 'nearest' }) });
        }
    }, 450);
}

// MARK: Buffers

function offsetIn(doc: Text, position: { character: number; line: number }): number {
    const line = doc.line(Math.min(doc.lines, Math.max(1, position.line + 1)));

    return Math.min(line.to, line.from + position.character);
}

const docWatchers = new Set<(path: string) => void>();

/** Calls `watcher` with the path of each file whose text changes; returns the unsubscribe. */
export function watchDocs(watcher: (path: string) => void): () => void {
    docWatchers.add(watcher);

    return () => docWatchers.delete(watcher);
}

function onChange(path: string, state: EditorState): void {
    const meta = files.get(path);

    docWatchers.forEach((watcher) => watcher(path));

    if (path === viewPath) {
        updateCursor(state);
    }

    if (!meta) {
        return;
    }

    setDoc(path, { dirty: !state.doc.eq(meta.savedDoc) });
    scheduleDraft(path);
}

function onDefinition(definition: Definition): void {
    if (!definition.path) {
        showToast('That is defined outside this folder, in a library or the toolchain.');

        return;
    }

    void openFile(definition.path, { column: definition.column, line: definition.line });
}

function onProblems(path: string, found: Problem[]): void {
    const { problems } = get();

    if (!found.length && !problems[path]) {
        return;
    }

    const { [path]: _previous, ...rest } = problems;

    set({ problems: found.length ? { ...rest, [path]: found } : rest });
}

function onServer(language: string, status: null | ServerStatus): void {
    const { [language]: previous, ...rest } = get().servers;

    if (status?.state === 'untrusted' && previous?.state !== 'untrusted') {
        showToast(
            `Turn on ${status.name} for hover details, go to definition, completions and problems? It builds this folder’s project, which runs the project’s own build scripts.`,
            undefined,
            { label: 'Turn on', run: () => void trustFolder() },
        );
    } else if (status?.state === 'missing' && previous?.state !== 'missing') {
        showToast(status.detail ?? `${status.name} isn’t installed.`, undefined, {
            label: 'Install',
            run: () => void installServer(language as ServerLanguage),
        });
    }

    set({ servers: status ? { ...rest, [language]: status } : rest });
}

function reveal(line: number, column: number): void {
    if (!view) {
        return;
    }

    const editor = view;
    const { doc } = editor.state;
    const target = doc.line(Math.max(1, Math.min(line, doc.lines)));
    const anchor = Math.min(target.from + Math.max(0, column - 1), target.to);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

    editor.dispatch({
        effects: [
            flashLine.of(target.from),
            ...(still ? [EditorView.scrollIntoView(anchor, { y: 'center' })] : []),
        ],
        selection: EditorSelection.cursor(anchor),
    });
    editor.focus();
    updateCursor(editor.state);

    if (!still) {
        glideTo(editor, anchor);
    }
}

function setDoc(path: string, patch: Partial<DocStatus>): void {
    const current = get().docs[path] ?? { dirty: false, diskChanged: false, readOnly: false };
    const next = { ...current, ...patch };

    if (
        next.dirty === current.dirty &&
        next.diskChanged === current.diskChanged &&
        next.readOnly === current.readOnly &&
        get().docs[path]
    ) {
        return;
    }

    set({ docs: { ...get().docs, [path]: next } });
}

async function showReferences(symbol: string, found: Reference[]): Promise<void> {
    const paths = [...new Set(found.map((item) => item.path))];
    const unopened = paths.filter((path) => !stateOf(path));
    const texts = unopened.length ? await api.readTexts(unopened) : [];
    const linesOf = new Map<string, string[]>();

    unopened.forEach((path, index) => linesOf.set(path, (texts[index] ?? '').split('\n')));

    const preview = (item: Reference): string => {
        const doc = stateOf(item.path)?.doc;

        if (doc) {
            return item.line <= doc.lines ? doc.line(item.line).text : '';
        }

        return linesOf.get(item.path)?.[item.line - 1]?.replace(/\r$/, '') ?? '';
    };

    const items = found
        .map((item) => ({ ...item, preview: preview(item) }))
        .sort(
            (first, second) =>
                first.path.localeCompare(second.path) ||
                first.line - second.line ||
                first.column - second.column,
        );

    set({ panelOpen: true, panelTab: 'references', references: { items, symbol } });
}

function updateCursor(state: EditorState): void {
    const range = state.selection.main;
    const line = state.doc.lineAt(range.head);

    set({
        cursor: {
            column: range.head - line.from + 1,
            line: line.number,
            selected: state.selection.ranges.reduce(
                (total, part) => total + part.to - part.from,
                0,
            ),
        },
    });
}

const hooks = {
    onChange,
    onDefinition,
    onEdits: applyEdits,
    onHunk: (request: HunkRequest) => set({ hunk: request }),
    onNotice: (message: string) => showToast(message),
    onProblems,
    onReferences: (symbol: string, found: Reference[]) => void showReferences(symbol, found),
    onSelection: (path: string, state: EditorState) => {
        if (path === viewPath) {
            updateCursor(state);
        }
    },
    onServer,
};

export function activate(path: string): void {
    set({ active: path, hunk: null });
    saveSession();
}

export async function closeTab(path: string): Promise<void> {
    if (get().docs[path]?.dirty) {
        const choice = await ask({
            actions: [
                { label: 'Cancel', value: 'cancel' },
                { label: 'Don’t Save', tone: 'danger', value: 'discard' },
                { label: 'Save', tone: 'primary', value: 'save' },
            ],
            message: 'Your changes will be lost if you don’t save them.',
            title: `Save changes to ${baseName(path)}?`,
        });

        if (choice === 'save') {
            if (!(await save(path))) {
                return;
            }
        } else if (choice !== 'discard') {
            return;
        }
    }

    forget(path);
}

export function cycleTab(step: number): void {
    const { active, tabs } = get();

    if (!tabs.length) {
        return;
    }

    const index = active ? tabs.indexOf(active) : 0;

    activate(tabs[(index + step + tabs.length) % tabs.length]);
}

export async function formatDocument(): Promise<void> {
    const { active } = get();

    if (active) {
        await formatBuffer(active, false);
    }
}

export function indentFor(path: string, text?: string): Indent {
    const style: FileStyle = styleFor(editorconfig, path);
    const settings = getSettings();
    const detected = text === undefined ? null : detectIndent(text);
    const tabs = style.tabs ?? detected?.tabs ?? false;

    return {
        size: style.indentSize ?? (tabs ? settings.tabSize : (detected?.size ?? settings.tabSize)),
        tabs,
    };
}

export async function openFile(
    path: string,
    position?: { column?: number; line: number },
): Promise<void> {
    try {
        await loadBuffer(path);
    } catch (error) {
        showToast(String(error), 'error');

        return;
    }

    const { tabs } = get();

    pendingReveal = position ? { column: position.column ?? 1, line: position.line } : null;
    set({ active: path, hunk: null, tabs: tabs.includes(path) ? tabs : [...tabs, path] });
    saveSession();

    if (viewPath === path && pendingReveal) {
        reveal(pendingReveal.line, pendingReveal.column);
        pendingReveal = null;
    }
}

export async function save(path: null | string = get().active, force = false): Promise<boolean> {
    const meta = path ? files.get(path) : undefined;

    if (!path || !meta || get().docs[path]?.readOnly) {
        return false;
    }

    finalTouches(path);

    if (getSettings().formatOnSave && canFormat(path)) {
        await formatBuffer(path, true);
    }

    const state = stateOf(path)!;
    const text = state.doc.toString();
    let saved;

    try {
        saved = await api.writeFile(path, text, force ? null : meta.hash, meta.eol, meta.bom);
    } catch (error) {
        showToast(String(error), 'error');

        return false;
    }

    if (saved.kind === 'conflict') {
        const choice = await ask({
            actions: [
                { label: 'Cancel', value: 'cancel' },
                { label: 'Reload from Disk', tone: 'danger', value: 'reload' },
                { label: 'Overwrite', tone: 'primary', value: 'overwrite' },
            ],
            message: saved.hash
                ? 'Another program changed this file since you opened it. Overwrite its changes with yours, or drop yours and load what is on disk?'
                : 'This file was deleted or moved since you opened it. Overwrite to write it back.',
            title: `${baseName(path)} changed on disk`,
        });

        if (choice === 'overwrite') {
            return save(path, true);
        }

        if (choice === 'reload') {
            await reloadFromDisk(path);
        }

        return false;
    }

    meta.hash = saved.hash;
    meta.savedDoc = state.doc;
    clearDraft(path);
    setDoc(path, { dirty: !stateOf(path)!.doc.eq(state.doc), diskChanged: false });
    scheduleGitRefresh();

    return true;
}

export async function saveAll(): Promise<void> {
    for (const path of get().tabs) {
        if (get().docs[path]?.dirty) {
            await save(path);
        }
    }
}

// MARK: Saving

function detectIndent(text: string): Indent | null {
    let tabbed = 0;
    let spaced = 0;
    const widths = new Map<number, number>();
    let previous = 0;

    for (const line of text.split('\n', 2000)) {
        if (line.startsWith('\t')) {
            tabbed++;
            continue;
        }

        const width = /^ */.exec(line)![0].length;

        if (width === line.length) {
            continue;
        }

        if (width > 0) {
            spaced++;
        }

        const step = Math.abs(width - previous);

        if (step >= 2 && step <= 8) {
            widths.set(step, (widths.get(step) ?? 0) + 1);
        }

        previous = width;
    }

    if (tabbed === 0 && spaced === 0) {
        return null;
    }

    if (tabbed > spaced) {
        return { size: getSettings().tabSize, tabs: true };
    }

    const [size] = [...widths.entries()].sort((first, second) => second[1] - first[1])[0] ?? [
        getSettings().tabSize,
    ];

    return { size, tabs: false };
}

function finalTouches(path: string): void {
    const state = stateOf(path);

    if (!state) {
        return;
    }

    const style = styleFor(editorconfig, path);
    const trim = style.trimTrailingWhitespace ?? getSettings().trimTrailingWhitespace;
    const changes: { from: number; insert?: string; to: number }[] = [];
    const { doc } = state;

    if (trim) {
        for (let number = 1; number <= doc.lines; number++) {
            const line = doc.line(number);
            const match = /[ \t]+$/.exec(line.text);

            if (match) {
                changes.push({ from: line.to - match[0].length, to: line.to });
            }
        }
    }

    if (style.finalNewline && doc.length > 0 && !doc.sliceString(doc.length - 1).endsWith('\n')) {
        changes.push({ from: doc.length, insert: '\n', to: doc.length });
    }

    if (changes.length) {
        dispatchTo(path, { changes, userEvent: 'format' });
    }
}

function forget(path: string): void {
    const { active, tabs } = get();
    const index = tabs.indexOf(path);
    const remaining = tabs.filter((tab) => tab !== path);
    const nextActive =
        active === path ? (remaining[Math.min(index, remaining.length - 1)] ?? null) : active;

    if (viewPath === path) {
        viewPath = null;
    }

    states.delete(path);
    files.delete(path);
    scrolls.delete(path);
    clearDraft(path);
    closeTypeScriptFile(path);
    closeServerFile(path);
    onProblems(path, []);

    const { [path]: _doc, ...docs } = get().docs;
    const { [path]: _unopenable, ...unopenable } = get().unopenable;

    set({ active: nextActive, docs, tabs: remaining, unopenable });
    saveSession();
}

async function formatBuffer(path: string, quiet: boolean): Promise<void> {
    const state = stateOf(path);

    if (!state) {
        return;
    }

    const before = state.doc.toString();
    const outcome = await format(path, before, prettierConfig, indentFor(path));

    if (outcome.kind === 'error') {
        showToast(`${outcome.error} Saved without formatting.`, 'error');

        return;
    }

    if (outcome.kind === 'none') {
        if (!quiet) {
            showToast(`No formatter is set up for ${baseName(path)} in this folder.`);
        }

        return;
    }

    const after = outcome.text;

    // An edit that landed while the formatter ran wins over the formatted text.
    if (stateOf(path)?.doc.toString() !== before || after === before) {
        return;
    }

    const changes = diff(before, after).map((change) => ({
        from: change.fromA,
        insert: after.slice(change.fromB, change.toB),
        to: change.toA,
    }));

    dispatchTo(path, { changes, userEvent: 'format' });
}

const loading = new Map<string, Promise<boolean>>();

// One read per file at a time: two overlapping reads of a file that changes in between would
// leave the editor showing one version while saving against the other's hash.
function loadBuffer(path: string): Promise<boolean> {
    if (states.has(path)) {
        return Promise.resolve(true);
    }

    let pending = loading.get(path);

    if (!pending) {
        pending = readBuffer(path).finally(() => loading.delete(path));
        loading.set(path, pending);
    }

    return pending;
}

async function readBuffer(path: string): Promise<boolean> {
    const content = await api.readFile(path);

    if (content.kind !== 'text') {
        set({ unopenable: { ...get().unopenable, [path]: content.kind } });

        return false;
    }

    const base = get().git ? await api.headText(path) : null;
    const draft = readDraft(path);
    const text = draft && draft.hash === content.hash ? draft.text : content.text;
    const state = createState(
        path,
        text,
        baseFor(base),
        getSettings(),
        indentFor(path, content.text),
        hooks,
        content.readOnly,
    );

    states.set(path, state);
    files.set(path, {
        bom: content.bom,
        eol: content.eol,
        hash: content.hash,
        savedDoc: text === content.text ? state.doc : baseFor(content.text)!,
    });
    setDoc(path, { dirty: text !== content.text, diskChanged: false, readOnly: content.readOnly });

    if (draft && draft.hash !== content.hash) {
        showToast(
            `${baseName(path)} changed on disk since your unsaved edits; they were set aside.`,
        );
        clearDraft(path);
    } else if (draft) {
        showToast(`Restored unsaved changes to ${baseName(path)}.`);
    }

    return true;
}

async function reloadFromDisk(path: string): Promise<void> {
    const meta = files.get(path);
    const content = await api.readFile(path).catch(() => null);

    if (!meta || content?.kind !== 'text') {
        return;
    }

    replaceDoc(path, content.text);
    meta.hash = content.hash;
    meta.eol = content.eol;
    meta.bom = content.bom;
    meta.savedDoc = stateOf(path)!.doc;
    clearDraft(path);
    setDoc(path, { dirty: false, diskChanged: false, readOnly: content.readOnly });
}

function replaceDoc(path: string, text: string): void {
    const before = stateOf(path)?.doc.toString();

    if (before === undefined || before === text) {
        return;
    }

    const changes = diff(before, text).map((change) => ({
        from: change.fromA,
        insert: text.slice(change.fromB, change.toB),
        to: change.toA,
    }));

    dispatchTo(path, { changes, userEvent: 'reload' });
}

// MARK: Drafts and session

const draftKey = (): string => `seam-code.drafts:${get().root}`;
const sessionKey = (): string => `seam-code.session:${get().root}`;
const draftTimers = new Map<string, number>();

export async function initFolder(): Promise<void> {
    const info = await api.folderInfo();

    set({ name: info.name, root: info.root });
    document.title = info.name;

    const [listing, git, prettier, editorconfigText] = await Promise.all([
        api.listFiles(),
        api.gitState(),
        readPrettierConfig(readText),
        readText('.editorconfig'),
    ]);

    prettierConfig = prettier;
    editorconfig = editorconfigText ? parseEditorconfig(editorconfigText) : [];
    set({ entries: listing.entries, git, truncated: listing.truncated });
    await restoreSession();
    await api.watchFolder();
}

/** Files of this folder opened most recently, newest first. */
export function recentFiles(): string[] {
    try {
        const session = JSON.parse(localStorage.getItem(sessionKey()) ?? 'null') as {
            recent?: string[];
        } | null;

        return Array.isArray(session?.recent) ? session.recent : [];
    } catch {
        return [];
    }
}

function clearDraft(path: string): void {
    window.clearTimeout(draftTimers.get(path));

    const drafts = readDrafts();

    if (path in drafts) {
        delete drafts[path];
        writeDrafts(drafts);
    }
}

function readDraft(path: string): { hash: null | string; text: string } | undefined {
    return readDrafts()[path];
}

function readDrafts(): Record<string, { hash: null | string; text: string }> {
    try {
        return JSON.parse(localStorage.getItem(draftKey()) ?? '{}');
    } catch {
        return {};
    }
}

async function readText(path: string): Promise<null | string> {
    try {
        const content = await api.readFile(path);

        return content.kind === 'text' ? content.text : null;
    } catch {
        return null;
    }
}

async function restoreSession(): Promise<void> {
    let session: { active: null | string; tabs: string[] } = { active: null, tabs: [] };

    try {
        session = JSON.parse(localStorage.getItem(sessionKey()) ?? 'null') ?? session;
    } catch {
        // Start with no tabs.
    }

    const drafted = Object.keys(readDrafts());
    const paths = [...new Set([...session.tabs, ...drafted])];
    const opened: string[] = [];

    for (const path of paths) {
        if (await loadBuffer(path).catch(() => false)) {
            opened.push(path);
        }
    }

    const active =
        session.active && opened.includes(session.active) ? session.active : (opened[0] ?? null);

    set({ active, tabs: opened });
}

function saveSession(): void {
    const { active, tabs } = get();
    const recent = active
        ? [active, ...recentFiles().filter((path) => path !== active)].slice(0, 8)
        : recentFiles();

    try {
        localStorage.setItem(sessionKey(), JSON.stringify({ active, recent, tabs }));
    } catch {
        // Only the open tabs are lost.
    }
}

// MARK: Folder

function scheduleDraft(path: string): void {
    window.clearTimeout(draftTimers.get(path));
    draftTimers.set(
        path,
        window.setTimeout(() => {
            const meta = files.get(path);
            const state = stateOf(path);
            const drafts = readDrafts();

            if (!meta || !state || !get().docs[path]?.dirty) {
                delete drafts[path];
            } else {
                drafts[path] = { hash: meta.hash, text: state.doc.toString() };
            }

            writeDrafts(drafts);
        }, 800),
    );
}

function writeDrafts(drafts: Record<string, { hash: null | string; text: string }>): void {
    try {
        localStorage.setItem(draftKey(), JSON.stringify(drafts));
    } catch {
        // Storage is full; the buffer is still open and can be saved.
    }
}

let listingTimer = 0;
let gitTimer = 0;

export function applySettings(): void {
    const settings = getSettings();

    for (const path of states.keys()) {
        dispatchTo(path, {
            effects: reconfigure.options(settings, indentFor(path, stateOf(path)?.doc.toString())),
        });
    }

    if (view && viewPath && !states.has(viewPath)) {
        view.dispatch({ effects: reconfigure.options(settings, indentFor(viewPath)) });
    }
}

export async function createFile(path: string, dir = false): Promise<void> {
    try {
        await api.createPath(path, '', dir);
    } catch (error) {
        showToast(String(error), 'error');

        return;
    }

    pushUndo({
        redo: async () => {
            await api.createPath(path, '', dir);
            scheduleListing();
        },
        undo: async () => {
            if (files.has(path)) {
                forget(path);
            }

            await api.trashPath(path);
            scheduleListing();
            showToast(`Moved ${baseName(path)} to the Trash.`);
        },
    });
    scheduleListing();

    if (!dir) {
        await openFile(path);
    }
}

export async function onFsChanged(change: FsChanged): Promise<void> {
    if (change.overflow || change.paths.length) {
        scheduleListing();
    }

    scheduleGitRefresh(change.git);
    forgetTypeScriptFiles(change.paths);

    const special = change.paths.filter(
        (path) =>
            path === '.editorconfig' ||
            path === '.prettierrc' ||
            path === 'package.json' ||
            path === '.prettierrc.json',
    );

    if (special.length) {
        prettierConfig = await readPrettierConfig(readText);

        const text = await readText('.editorconfig');

        editorconfig = text ? parseEditorconfig(text) : [];
    }

    const open = change.overflow ? get().tabs : change.paths.filter((path) => files.has(path));

    for (const path of open) {
        const meta = files.get(path)!;
        const content = await api.readFile(path).catch(() => null);

        if (content?.kind === 'text' && content.hash === meta.hash) {
            continue;
        }

        if (get().docs[path]?.dirty || content?.kind !== 'text') {
            setDoc(path, { diskChanged: true });
            continue;
        }

        replaceDoc(path, content.text);
        meta.hash = content.hash;
        meta.eol = content.eol;
        meta.bom = content.bom;
        meta.savedDoc = stateOf(path)!.doc;
        setDoc(path, { dirty: false, diskChanged: false });
    }
}

export async function redoFileAction(): Promise<void> {
    const entry = redoStack.pop();

    if (!entry) {
        return;
    }

    await entry.redo();
    undoStack.push(entry);
}

export async function renamePath(from: string, to: string): Promise<void> {
    if (from === to) {
        return;
    }

    const moved = (path: string, source: string, target: string): null | string =>
        path === source
            ? target
            : path.startsWith(`${source}/`)
              ? target + path.slice(source.length)
              : null;

    try {
        await api.renamePath(from, to);
    } catch (error) {
        showToast(String(error), 'error');

        return;
    }

    retarget(from, to, moved);
    pushUndo({
        redo: async () => {
            await api.renamePath(from, to);
            retarget(from, to, moved);
        },
        undo: async () => {
            await api.renamePath(to, from);
            retarget(to, from, moved);
        },
    });
    showToast(`Renamed to ${to}.`, undefined, { label: 'Undo', run: () => void undoFileAction() });
}

// MARK: File actions

export function scheduleGitRefresh(bases = false): void {
    window.clearTimeout(gitTimer);
    gitTimer = window.setTimeout(async () => {
        const git = await api.gitState().catch(() => null);

        set({ git });

        if (bases || !git) {
            await refreshBases();
        }
    }, 300);
}

export function setSearch(patch: Partial<SearchState>): void {
    set({ search: { ...get().search, ...patch } });
}

export async function trashPath(path: string): Promise<void> {
    const affected = get().tabs.filter((tab) => tab === path || tab.startsWith(`${path}/`));
    const dirty = affected.filter((tab) => get().docs[tab]?.dirty);

    if (dirty.length) {
        const choice = await ask({
            actions: [
                { label: 'Cancel', value: 'cancel' },
                { label: 'Move to Trash', tone: 'danger', value: 'trash' },
            ],
            message: `${dirty.map(baseName).join(', ')} ${dirty.length === 1 ? 'has' : 'have'} unsaved changes, which will be lost.`,
            title: `Move ${baseName(path)} to the Trash?`,
        });

        if (choice !== 'trash') {
            return;
        }
    }

    try {
        await api.trashPath(path);
    } catch (error) {
        showToast(String(error), 'error');

        return;
    }

    affected.forEach(forget);
    scheduleListing();
    showToast(`Moved ${baseName(path)} to the Trash. Finder’s Put Back restores it.`);
}

export async function undoFileAction(): Promise<void> {
    const entry = undoStack.pop();

    if (!entry) {
        return;
    }

    await entry.undo();
    redoStack.push(entry);
}

function pushUndo(entry: FileUndo): void {
    undoStack.push(entry);
    redoStack.length = 0;
}

async function refreshBases(): Promise<void> {
    const inGit = Boolean(get().git);

    for (const path of get().tabs) {
        const state = stateOf(path);

        if (!state) {
            continue;
        }

        const text = inGit ? await api.headText(path).catch(() => null) : null;

        dispatchTo(path, { effects: reconfigure.base(baseFor(text)) });
    }
}

// Open buffers follow their file, keeping unsaved edits and undo history.
function retarget(
    from: string,
    to: string,
    moved: (path: string, source: string, target: string) => null | string,
): void {
    const { active, docs, tabs } = get();
    const renames = new Map<string, string>();

    for (const path of tabs) {
        const target = moved(path, from, to);

        if (target) {
            renames.set(path, target);
        }
    }

    for (const [source, target] of renames) {
        const state = stateOf(source)!;
        const meta = files.get(source)!;
        const fresh = createState(
            target,
            state.doc.toString(),
            state.facet(baseFacet),
            getSettings(),
            indentFor(target),
            hooks,
            docs[source]?.readOnly ?? false,
        );

        states.delete(source);
        files.delete(source);
        states.set(target, fresh);
        files.set(target, meta);
        clearDraft(source);

        if (viewPath === source) {
            viewPath = null;
        }
    }

    const nextDocs: Record<string, DocStatus> = {};

    for (const [path, status] of Object.entries(docs)) {
        nextDocs[renames.get(path) ?? path] = status;
    }

    set({
        active: active ? (renames.get(active) ?? active) : null,
        docs: nextDocs,
        tabs: tabs.map((path) => renames.get(path) ?? path),
    });
    saveSession();
    scheduleListing();
    scheduleGitRefresh(true);
}

// MARK: Search

function scheduleListing(): void {
    window.clearTimeout(listingTimer);
    listingTimer = window.setTimeout(async () => {
        const listing = await api.listFiles().catch(() => null);

        if (listing) {
            set({ entries: listing.entries, truncated: listing.truncated });
        }
    }, 250);
}

let searchRun = 0;

export function ask(dialog: Omit<Dialog, 'resolve'>): Promise<null | string> {
    return new Promise((resolve) => {
        set({ dialog: { ...dialog, resolve: (choice) => resolve(choice) } });
    });
}

export function askText(
    dialog: Omit<Dialog, 'resolve'>,
): Promise<{ choice: string; input: string } | null> {
    return new Promise((resolve) => {
        set({
            dialog: {
                ...dialog,
                resolve: (choice, input) => resolve(choice ? { choice, input: input ?? '' } : null),
            },
        });
    });
}

export function baseName(path: string): string {
    return path.split('/').pop() ?? path;
}

// MARK: Dialogs and toasts

export function closeChanges(): void {
    set({ compare: null });
}

export function closeDialog(choice: null | string, input?: string): void {
    const { dialog } = get();

    set({ dialog: null });
    dialog?.resolve(choice, input);
}

export function dirtyPaths(): string[] {
    return Object.entries(get().docs)
        .filter(([, status]) => status.dirty)
        .map(([path]) => path);
}

export function fileMeta(path: string): FileMeta | undefined {
    return files.get(path);
}

/** Shows `path` beside its last committed version, opening it first if needed. */
export function openChanges(path: string): void {
    void openFile(path).then(() => {
        if (get().active === path) {
            set({ compare: path });
        }
    });
}

/** Replaces every match in the result's files as unsaved edits, which ⌘Z undoes per file. */
export async function replaceAll(): Promise<void> {
    const { query, replace, result } = get().search;

    if (!result?.files.length) {
        return;
    }

    let pattern: RegExp;

    try {
        pattern = searchPattern(query);
    } catch {
        return;
    }

    let count = 0;

    for (const file of result.files) {
        if (!(await loadBuffer(file.path).catch(() => false))) {
            continue;
        }

        const state = stateOf(file.path)!;
        const changes: { from: number; insert: string; to: number }[] = [];

        for (const match of state.doc.toString().matchAll(pattern)) {
            if (!match[0]) {
                continue;
            }

            const insert = query.regex
                ? match[0].replace(
                      new RegExp(pattern.source, pattern.flags.replace('g', '')),
                      replace,
                  )
                : replace;

            changes.push({ from: match.index, insert, to: match.index + match[0].length });
        }

        if (changes.length) {
            dispatchTo(file.path, { changes, userEvent: 'input.replace' });
            count += changes.length;

            if (!get().tabs.includes(file.path)) {
                set({ tabs: [...get().tabs, file.path] });
            }
        }
    }

    saveSession();
    showToast(
        `Replaced ${count} match${count === 1 ? '' : 'es'}. The files are unsaved; ⌥⌘S saves them all.`,
    );
    await runSearch();
}

export async function runSearch(): Promise<void> {
    const { query } = get().search;
    const run = ++searchRun;

    if (!query.text) {
        setSearch({ busy: false, error: null, result: null });

        return;
    }

    setSearch({ busy: true, error: null });

    try {
        const result = await api.searchFiles(query);

        if (run === searchRun) {
            setSearch({ busy: false, result });
        }
    } catch (error) {
        if (run === searchRun) {
            setSearch({ busy: false, error: String(error), result: null });
        }
    }
}

export function showToast(message: string, tone?: 'error', action?: Toast['action']): void {
    const id = ++toastId;

    set({ toast: { action, id, message, tone } });
    window.setTimeout(
        () => {
            if (get().toast?.id === id) {
                set({ toast: null });
            }
        },
        tone === 'error' ? 8000 : 4500,
    );
}

function searchPattern(query: Query): RegExp {
    let source = query.regex ? query.text : query.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    if (query.wholeWord) {
        source = `\\b(?:${source})\\b`;
    }

    return new RegExp(source, query.caseSensitive ? 'gu' : 'giu');
}
