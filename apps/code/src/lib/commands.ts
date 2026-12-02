import type { EditorView } from '@codemirror/view';

import { openSearchPanel } from '@codemirror/search';
import { getCurrentWindow } from '@tauri-apps/api/window';

import { isMarkdown } from '../components/MarkdownPreview';
import { findReferences, quickFix, renameSymbol } from '../editor/refactor';
import { api } from './api';
import {
    DEFAULT_SETTINGS,
    effectiveMode,
    getSettings,
    MAX_FONT_SIZE,
    MIN_FONT_SIZE,
    updateSettings,
} from './settings';
import {
    applySettings,
    askText,
    closeTab,
    createFile,
    currentView,
    cycleTab,
    focusEditor,
    formatDocument,
    openChanges,
    redoFileAction,
    save,
    saveAll,
    showToast,
    type Side,
    undoFileAction,
    useCode,
} from './store';

export interface Command {
    id: string;
    keys?: string;
    title: string;
}

export const COMMANDS: Command[] = [
    { id: 'quick-open', keys: '⌘P', title: 'Go to File…' },
    { id: 'go-to-symbol', keys: '⇧⌘O', title: 'Go to Symbol in File…' },
    { id: 'workspace-symbols', keys: '⌘T', title: 'Go to Symbol in Workspace…' },
    { id: 'open-changes', title: 'Open Changes (Compare with HEAD)' },
    { id: 'toggle-inlay-hints', title: 'Toggle Inlay Hints' },
    { id: 'go-to-line', keys: '⌃G', title: 'Go to Line…' },
    { id: 'find-references', keys: '⇧F12', title: 'Find All References' },
    { id: 'rename-symbol', keys: 'F2', title: 'Rename Symbol…' },
    { id: 'quick-fix', keys: '⌘.', title: 'Quick Fix and Refactor…' },
    { id: 'show-references', title: 'Show References' },
    { id: 'new-file', keys: '⌘N', title: 'New File…' },
    { id: 'new-folder', title: 'New Folder…' },
    { id: 'save', keys: '⌘S', title: 'Save' },
    { id: 'save-all', keys: '⌥⌘S', title: 'Save All' },
    { id: 'format', keys: '⇧⌥F', title: 'Format Document' },
    { id: 'close-editor', keys: '⌘W', title: 'Close Editor' },
    { id: 'next-tab', keys: '⌃⇥', title: 'Next Editor' },
    { id: 'previous-tab', keys: '⌃⇧⇥', title: 'Previous Editor' },
    { id: 'find', keys: '⌘F', title: 'Find and Replace in File' },
    { id: 'find-in-files', keys: '⇧⌘F', title: 'Find in Files' },
    { id: 'show-files', keys: '⇧⌘E', title: 'Show Files' },
    { id: 'show-changes', keys: '⇧⌘G', title: 'Show Changes' },
    { id: 'toggle-sidebar', keys: '⌘B', title: 'Toggle Sidebar' },
    { id: 'toggle-preview', keys: '⇧⌘V', title: 'Toggle Markdown Preview' },
    { id: 'toggle-panel', keys: '⌃`', title: 'Toggle Terminal and Problems' },
    { id: 'show-problems', keys: '⇧⌘M', title: 'Show Problems' },
    { id: 'toggle-wrap', keys: '⌥Z', title: 'Toggle Word Wrap' },
    { id: 'zoom-in', keys: '⌘+', title: 'Bigger Code Text' },
    { id: 'zoom-out', keys: '⌘−', title: 'Smaller Code Text' },
    { id: 'zoom-reset', keys: '⌘0', title: 'Reset Code Text Size' },
    { id: 'toggle-blame', title: 'Toggle Inline Blame' },
    { id: 'toggle-format-on-save', title: 'Toggle Format on Save' },
    { id: 'toggle-theme', title: 'Toggle Light and Dark' },
    { id: 'settings', keys: '⌘,', title: 'Settings…' },
    { id: 'open-folder', keys: '⌘O', title: 'Open Folder…' },
    { id: 'open-recent', keys: '⌃R', title: 'Open Recent…' },
    { id: 'open-in-seam', title: 'Open in Seam' },
    { id: 'undo-file', title: 'Undo Last File Action' },
    { id: 'redo-file', title: 'Redo Last File Action' },
];

export async function runCommand(id: string): Promise<void> {
    const state = useCode.getState();

    switch (id) {
        case 'close-editor':
            if (state.active) {
                await closeTab(state.active);
            }

            return;
        case 'close-window':
            await getCurrentWindow().close();

            return;
        case 'commands':
            useCode.setState({ palette: { initial: '', mode: 'commands' } });

            return;

        case 'find': {
            const view = currentView();

            if (view) {
                openSearchPanel(view);
            }

            return;
        }

        case 'find-in-files':
            useCode.setState({ side: 'search', sideOpen: true });
            requestAnimationFrame(() =>
                document.querySelector<HTMLInputElement>('#search-input')?.select(),
            );

            return;
        case 'find-references':
            onView(findReferences);

            return;
        case 'format':
            await formatDocument();

            return;
        case 'go-to-line':
            useCode.setState({ palette: { initial: '', mode: 'line' } });

            return;
        case 'go-to-symbol':
            useCode.setState({ palette: { initial: '', mode: 'symbols' } });

            return;
        case 'new-file':
            await newPath(false);

            return;
        case 'new-folder':
            await newPath(true);

            return;
        case 'next-tab':
            cycleTab(1);

            return;
        case 'open-changes':
            if (state.active) {
                openChanges(state.active);
            } else {
                showToast('Open a file to compare it with the last commit.');
            }

            return;
        case 'open-folder':
            await api.openFolderDialog();

            return;
        case 'open-in-seam':
            try {
                await api.openInSeam();
            } catch (error) {
                showToast(String(error), 'error');
            }

            return;
        case 'open-recent':
            useCode.setState({ palette: { initial: '', mode: 'recent' } });

            return;
        case 'previous-tab':
            cycleTab(-1);

            return;
        case 'quick-fix':
            onView(quickFix);

            return;
        case 'quick-open':
            useCode.setState({ palette: { initial: '', mode: 'files' } });

            return;
        case 'redo-file':
            await redoFileAction();

            return;
        case 'rename-symbol':
            onView(renameSymbol);

            return;
        case 'save':
            await save();

            return;
        case 'save-all':
            await saveAll();

            return;
        case 'settings':
            useCode.setState({ settingsOpen: true });

            return;
        case 'show-changes':
            showSide('changes');

            return;
        case 'show-files':
            showSide('files');

            return;
        case 'show-problems':
            useCode.setState({ panelOpen: true, panelTab: 'problems' });

            return;
        case 'show-references':
            useCode.setState({ panelOpen: true, panelTab: 'references' });

            return;
        case 'show-search':
            showSide('search');

            return;
        case 'toggle-blame':
            updateSettings({ inlineBlame: !getSettings().inlineBlame });
            applySettings();

            return;
        case 'toggle-format-on-save':
            updateSettings({ formatOnSave: !getSettings().formatOnSave });
            showToast(`Format on save is ${getSettings().formatOnSave ? 'on' : 'off'}.`);

            return;
        case 'toggle-inlay-hints':
            updateSettings({ inlayHints: !getSettings().inlayHints });
            applySettings();

            return;
        case 'toggle-panel':
            useCode.setState({ panelOpen: !state.panelOpen });

            return;
        case 'toggle-preview':
            if (state.active && isMarkdown(state.active)) {
                useCode.setState({ preview: !state.preview });
            } else {
                showToast('Open a Markdown file to preview it.');
            }

            return;
        case 'toggle-sidebar':
            useCode.setState({ sideOpen: !state.sideOpen });

            return;
        case 'toggle-theme':
            updateSettings({ theme: effectiveMode() === 'dark' ? 'light' : 'dark' });

            return;
        case 'toggle-wrap':
            updateSettings({ wordWrap: !getSettings().wordWrap });
            applySettings();

            return;
        case 'undo-file':
            await undoFileAction();

            return;
        case 'workspace-symbols':
            useCode.setState({ palette: { initial: '', mode: 'workspace' } });

            return;
        case 'zoom-in':
        case 'zoom-out':
        case 'zoom-reset':
            zoom(id);

            return;
        default:
            focusEditor();
    }
}

async function newPath(dir: boolean): Promise<void> {
    const { active } = useCode.getState();
    const folder = active?.includes('/') ? `${active.slice(0, active.lastIndexOf('/'))}/` : '';
    const answer = await askText({
        actions: [
            { label: 'Cancel', value: 'cancel' },
            { label: 'Create', tone: 'primary', value: 'create' },
        ],
        input: folder,
        message: 'A path inside this folder; missing folders are created.',
        title: dir ? 'New Folder' : 'New File',
    });
    const path = answer?.choice === 'create' ? answer.input.trim().replace(/^\/+|\/+$/g, '') : '';

    if (path) {
        await createFile(path, dir);
    }
}

function onView(run: (view: EditorView) => boolean): void {
    const view = currentView();

    if (!view || !run(view)) {
        showToast('Open a TypeScript, JavaScript, Python, Rust or Go file first.');
    }
}

function showSide(side: Side): void {
    const state = useCode.getState();

    useCode.setState({ side, sideOpen: !(state.sideOpen && state.side === side) });
}

/** Changes only the editor's text size, a point at a time; the rest of the window stays put. */
function zoom(id: 'zoom-in' | 'zoom-out' | 'zoom-reset'): void {
    const current = getSettings().fontSize;
    const next =
        id === 'zoom-reset'
            ? DEFAULT_SETTINGS.fontSize
            : Math.min(
                  MAX_FONT_SIZE,
                  Math.max(MIN_FONT_SIZE, Math.round(current) + (id === 'zoom-in' ? 1 : -1)),
              );

    if (next !== current) {
        updateSettings({ fontSize: next });
        applySettings();
    }

    showToast(`Code text ${next} pt`);
}
