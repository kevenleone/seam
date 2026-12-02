import { invoke } from '@tauri-apps/api/core';

import type {
    Blame,
    CliStatus,
    Content,
    Eol,
    FolderInfo,
    Formatted,
    GitState,
    Listing,
    LspStarted,
    Query,
    Saved,
    SearchResult,
} from './types';

export const api = {
    blameLine: (path: string, line: number, text: string): Promise<Blame | null> =>
        invoke('blame_line', { line, path, text }),
    cliStatus: (): Promise<CliStatus> => invoke('cli_status'),
    createPath: (path: string, text: string, dir: boolean): Promise<void> =>
        invoke('create_path', { dir, path, text }),
    folderInfo: (): Promise<FolderInfo> => invoke('folder_info'),
    formatFile: (path: string, text: string): Promise<Formatted> =>
        invoke('format_file', { path, text }),
    gitState: (): Promise<GitState | null> => invoke('git_state'),
    headText: (path: string): Promise<null | string> => invoke('head_text', { path }),
    listFiles: (): Promise<Listing> => invoke('list_files'),
    lspInstall: (language: string): Promise<void> => invoke('lsp_install', { language }),
    lspSend: (language: string, message: unknown): Promise<void> =>
        invoke('lsp_send', { language, message }),
    lspStart: (language: string): Promise<LspStarted> => invoke('lsp_start', { language }),
    openFolderDialog: (): Promise<void> => invoke('open_folder_dialog'),
    openInSeam: (): Promise<void> => invoke('open_in_seam'),
    openLink: (url: string): Promise<void> => invoke('open_link', { url }),
    openRecent: (path: string): Promise<void> => invoke('open_recent', { path }),
    openSettingsWindow: (): Promise<void> => invoke('open_settings_window'),
    readFile: (path: string): Promise<Content> => invoke('read_file', { path }),
    readTexts: (paths: string[]): Promise<(null | string)[]> => invoke('read_texts', { paths }),
    renamePath: (from: string, to: string): Promise<void> => invoke('rename_path', { from, to }),
    revealFolder: (path: string): Promise<void> => invoke('reveal_folder', { path }),
    searchFiles: (query: Query): Promise<SearchResult> => invoke('search_files', { query }),
    setCliInstalled: (installed: boolean): Promise<CliStatus> =>
        invoke('set_cli_installed', { installed }),
    trashPath: (path: string): Promise<void> => invoke('trash_path', { path }),
    watchFolder: (): Promise<void> => invoke('watch_folder'),
    writeFile: (
        path: string,
        text: string,
        expected: null | string,
        eol: Eol,
        bom: boolean,
    ): Promise<Saved> => invoke('write_file', { bom, eol, expected, path, text }),
};
