import { useSyncExternalStore } from 'react';

import type { Mode } from '../../../../src/lib/themes';

import { accentById, applyTokens, DEFAULT_THEME, themeById } from '../../../../src/lib/themes';

export interface Settings {
    accent: string;
    darkTheme: string;
    fontSize: number;
    formatOnSave: boolean;
    /** Inferred types and parameter names, drawn in the code. */
    inlayHints: boolean;
    /** Who last changed the cursor's line, at its end. */
    inlineBlame: boolean;
    lightTheme: string;
    recentFolders: string[];
    tabSize: number;
    theme: Theme;
    trimTrailingWhitespace: boolean;
    /** Folders whose language servers may run; they build the project to understand it. */
    trustedFolders: string[];
    wordWrap: boolean;
}

export type Theme = 'auto' | 'dark' | 'light';

export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 24;

export const DEFAULT_SETTINGS: Settings = {
    accent: 'lavender',
    darkTheme: DEFAULT_THEME.dark,
    fontSize: 13,
    formatOnSave: true,
    inlayHints: true,
    inlineBlame: true,
    lightTheme: DEFAULT_THEME.light,
    recentFolders: [],
    tabSize: 4,
    theme: 'dark',
    trimTrailingWhitespace: false,
    trustedFolders: [],
    wordWrap: false,
};

const KEY = 'seam-code.settings';
const PAINT_KEY = 'seam.paint';
const listeners = new Set<() => void>();

function read(): Settings {
    try {
        return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    } catch {
        return DEFAULT_SETTINGS;
    }
}

let current = read();

export function getSettings(): Settings {
    return current;
}

export function updateSettings(patch: Partial<Settings>): void {
    current = { ...current, ...patch };

    try {
        localStorage.setItem(KEY, JSON.stringify(current));
    } catch {
        // Settings still apply for this session.
    }

    applyTheme();
    listeners.forEach((listener) => listener());
}

window.addEventListener('storage', (event) => {
    if (event.key !== KEY) {
        return;
    }

    current = read();
    applyTheme();
    listeners.forEach((listener) => listener());
});

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (current.theme === 'auto') {
        applyTheme();
        listeners.forEach((listener) => listener());
    }
});

export function applyTheme(): void {
    const mode = effectiveMode();
    const theme = themeById(mode === 'dark' ? current.darkTheme : current.lightTheme, mode);
    const root = document.documentElement;
    const tokens = applyTokens(root, theme, accentById(current.accent));

    root.dataset.theme = mode;

    try {
        localStorage.setItem(PAINT_KEY, JSON.stringify({ mode, tokens }));
    } catch {
        // theme.js falls back to the stylesheet's Seam colours.
    }
}

export function effectiveMode(theme: Theme = current.theme): Mode {
    if (theme !== 'auto') {
        return theme;
    }

    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function rememberFolder(root: string): void {
    const recentFolders = [root, ...current.recentFolders.filter((path) => path !== root)].slice(
        0,
        12,
    );

    updateSettings({ recentFolders });
}

export function restoreDefaults(): void {
    updateSettings({
        ...DEFAULT_SETTINGS,
        recentFolders: current.recentFolders,
        trustedFolders: current.trustedFolders,
    });
}

export function useSettings(): Settings {
    return useSyncExternalStore(subscribeSettings, () => current);
}

function subscribeSettings(listener: () => void): () => void {
    listeners.add(listener);

    return () => listeners.delete(listener);
}
