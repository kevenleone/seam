export interface Blame {
    author: string;
    commit: string;
    summary: string;
    /** Seconds since the epoch. */
    time: number;
    uncommitted: boolean;
}

export interface Change {
    from: null | string;
    path: string;
    status: ChangeStatus;
}

export type ChangeStatus = 'A' | 'C' | 'D' | 'M' | 'R' | 'U';

export interface CliStatus {
    installed: boolean;
    name: string;
}

export type Content =
    | { bom: boolean; eol: Eol; hash: string; kind: 'text'; readOnly: boolean; text: string }
    | { kind: 'binary' }
    | { kind: 'tooLarge'; size: number };

export interface Entry {
    dir: boolean;
    path: string;
}

export type Eol = 'crlf' | 'lf';

export interface FileMatches {
    lines: LineMatch[];
    path: string;
}

export interface FolderInfo {
    name: string;
    root: string;
}

export type Formatted =
    | { kind: 'failed'; message: string }
    | { kind: 'missing'; tool: string }
    | { kind: 'text'; text: string }
    | { kind: 'unsupported' };

export interface FsChanged {
    git: boolean;
    overflow: boolean;
    paths: string[];
}

export interface GitState {
    ahead: number;
    behind: number;
    branch: null | string;
    changes: Change[];
}

export interface LineMatch {
    line: number;
    ranges: [number, number][];
    text: string;
}

export interface Listing {
    entries: Entry[];
    truncated: boolean;
}

export type LspStarted = { kind: 'missing'; names: string[] } | { kind: 'running'; name: string };

export interface Query {
    caseSensitive: boolean;
    regex: boolean;
    text: string;
    wholeWord: boolean;
}

export type Saved = { hash: null | string; kind: 'conflict' } | { hash: string; kind: 'saved' };

export interface SearchResult {
    files: FileMatches[];
    truncated: boolean;
}
