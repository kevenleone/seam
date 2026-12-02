import { type ReactElement, useEffect, useState } from 'react';

import type { CliStatus } from '../../lib/types';

import {
    Row,
    SectionLabel,
    Segmented,
    Toggle,
} from '../../../../../src/components/settings/controls';
import { ThemePreview } from '../../../../../src/components/settings/ThemePreview';
import { ACCENTS, type Mode, themesFor } from '../../../../../src/lib/themes';
import { useAppVersion } from '../../../../../src/lib/version';
import { api } from '../../lib/api';
import { COMMANDS } from '../../lib/commands';
import {
    effectiveMode,
    MAX_FONT_SIZE,
    MIN_FONT_SIZE,
    type Theme,
    updateSettings,
    useSettings,
} from '../../lib/settings';
import { showToast } from '../../lib/store';
import { CodeMark } from '../Icon';

const MODES: { id: Theme; label: string; swatch: string }[] = [
    { id: 'light', label: 'Light', swatch: '#f4f3ef' },
    { id: 'dark', label: 'Dark', swatch: '#1d1f26' },
    { id: 'auto', label: 'Auto', swatch: 'linear-gradient(135deg, #f4f3ef 50%, #1d1f26 50%)' },
];

export function AboutPane(): ReactElement {
    const version = useAppVersion();
    const rows: [string, string][] = [
        ['Version', version],
        ['Account', 'None. Seam Code never asks for one'],
        ['Telemetry', 'None'],
        ['AI', 'None. Seam Code has no AI; Seam keeps its reviews'],
        ['Built with', 'Tauri 2 · Rust · React 19 · CodeMirror 6'],
        ['Licence', 'AGPL-3.0'],
    ];

    return (
        <div className="flex flex-col items-center gap-3 pt-6 text-center">
            <CodeMark size={64} />
            <div>
                <div className="text-[17px] font-semibold">Seam Code</div>
                <div className="text-muted">Version {version}</div>
            </div>
            <p className="m-0 max-w-md leading-normal text-soft">
                An editor for everyday work. It edits the folder you open and nothing else, runs
                your own formatters, and hands staging and commits to Seam.
            </p>
            <div className="mt-4 w-full text-left">
                {rows.map(([title, value], index) => (
                    <div
                        className={`flex gap-4 py-2.5 ${index < rows.length - 1 ? 'border-b border-line' : ''}`}
                        key={title}
                    >
                        <span className="w-32 flex-none text-muted">{title}</span>
                        <span className="selectable">{value}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}

export function AppearancePane(): ReactElement {
    const settings = useSettings();
    const mode: Mode = effectiveMode(settings.theme);
    const chosen = mode === 'dark' ? settings.darkTheme : settings.lightTheme;
    const accentName = ACCENTS.find((accent) => accent.id === settings.accent)?.name ?? '';

    return (
        <>
            <SectionLabel first>Color mode</SectionLabel>
            <div className="flex gap-2.5">
                {MODES.map((option) => {
                    const active = settings.theme === option.id;

                    return (
                        <button
                            aria-pressed={active}
                            className={`flex flex-1 flex-col gap-2 rounded-xl border-[1.5px] p-2.5 ${active ? 'border-accent bg-accent-bg' : 'border-line hover:border-control-line'}`}
                            key={option.id}
                            onClick={() => updateSettings({ theme: option.id })}
                            type="button"
                        >
                            <span
                                className="h-[52px] rounded-lg border border-line"
                                style={{ background: option.swatch }}
                            />
                            <span className={active ? 'font-semibold' : 'text-soft'}>
                                {option.label}
                            </span>
                        </button>
                    );
                })}
            </div>

            <SectionLabel>Theme style</SectionLabel>
            <p className="m-0 mb-2.5 text-[12.5px] text-muted">
                Seam’s themes, shared with Seam. Light and dark keep separate picks; additions stay
                blue and deletions orange in every theme.
            </p>
            <div className="grid grid-cols-4 gap-2.5">
                {themesFor(mode).map((theme) => {
                    const active = chosen === theme.id;

                    return (
                        <button
                            aria-pressed={active}
                            className={`flex flex-col gap-1.5 rounded-xl border-[1.5px] p-1.5 ${active ? 'border-accent bg-accent-bg' : 'border-line hover:border-control-line'}`}
                            key={theme.id}
                            onClick={() =>
                                updateSettings(
                                    mode === 'dark'
                                        ? { darkTheme: theme.id }
                                        : { lightTheme: theme.id },
                                )
                            }
                            type="button"
                        >
                            <ThemePreview accent={settings.accent} theme={theme} />
                            <span
                                className={`truncate text-[12px] ${active ? 'font-semibold' : 'text-soft'}`}
                            >
                                {theme.name}
                            </span>
                        </button>
                    );
                })}
            </div>

            <SectionLabel>Accent</SectionLabel>
            <div className="flex items-center gap-2.5">
                {ACCENTS.map((accent) => {
                    const active = settings.accent === accent.id;
                    const color = mode === 'dark' ? accent.dark : accent.light;

                    return (
                        <button
                            aria-label={accent.name}
                            aria-pressed={active}
                            className="flex h-7 w-7 items-center justify-center rounded-full border-[1.5px]"
                            key={accent.id}
                            onClick={() => updateSettings({ accent: accent.id })}
                            style={{ borderColor: active ? color : 'transparent' }}
                            title={accent.name}
                            type="button"
                        >
                            <span className="h-5 w-5 rounded-full" style={{ background: color }} />
                        </button>
                    );
                })}
                <span className="ml-1 text-muted">{accentName}</span>
            </div>

            <SectionLabel>Text</SectionLabel>
            <Row last title="Code size">
                <span className="text-[11px] text-muted">A</span>
                <input
                    aria-label="Code size"
                    className="w-[140px] accent-[var(--accent)]"
                    max={MAX_FONT_SIZE}
                    min={MIN_FONT_SIZE}
                    onChange={(event) => updateSettings({ fontSize: Number(event.target.value) })}
                    step={0.5}
                    type="range"
                    value={settings.fontSize}
                />
                <span className="text-[16px] text-muted">A</span>
            </Row>
        </>
    );
}

export function GeneralPane(): ReactElement {
    const settings = useSettings();
    const [cli, setCli] = useState<CliStatus | null>(null);

    useEffect(() => {
        void api.cliStatus().then(setCli);
    }, []);

    const install = (installed: boolean): void =>
        void api
            .setCliInstalled(installed)
            .then(setCli)
            .catch((error: unknown) => error && showToast(String(error), 'error'));

    return (
        <>
            <SectionLabel first>Editing</SectionLabel>
            <Row desc="Used when neither .editorconfig nor the file itself says." title="Tab size">
                <Segmented
                    label="Tab size"
                    onChange={(size) => updateSettings({ tabSize: Number(size) })}
                    options={['2', '4', '8'].map((size) => ({ label: size, value: size }))}
                    value={String(settings.tabSize)}
                />
            </Row>
            <Row desc="Long lines wrap at the edge of the editor." title="Word wrap">
                <Toggle
                    label="Word wrap"
                    on={settings.wordWrap}
                    onChange={(wordWrap) => updateSettings({ wordWrap })}
                />
            </Row>
            <Row
                desc="Inferred types, return types and parameter names, drawn faintly in the code."
                title="Inlay hints"
            >
                <Toggle
                    label="Inlay hints"
                    on={settings.inlayHints}
                    onChange={(inlayHints) => updateSettings({ inlayHints })}
                />
            </Row>
            <Row
                desc="Who last changed the line the cursor is on, and when, faint at its end."
                title="Inline blame"
            >
                <Toggle
                    label="Inline blame"
                    on={settings.inlineBlame}
                    onChange={(inlineBlame) => updateSettings({ inlineBlame })}
                />
            </Row>
            <Row
                desc="Prettier for TypeScript, JavaScript, JSON, CSS, YAML and Markdown when the folder uses it; rustfmt and gofmt; ruff or black when the project configures them."
                title="Format on save"
            >
                <Toggle
                    label="Format on save"
                    on={settings.formatOnSave}
                    onChange={(formatOnSave) => updateSettings({ formatOnSave })}
                />
            </Row>
            <Row
                desc=".editorconfig overrides this per file."
                last
                title="Trim trailing whitespace"
            >
                <Toggle
                    label="Trim trailing whitespace"
                    on={settings.trimTrailingWhitespace}
                    onChange={(trimTrailingWhitespace) =>
                        updateSettings({ trimTrailingWhitespace })
                    }
                />
            </Row>

            <SectionLabel>Command line</SectionLabel>
            <Row
                desc={`Open any folder from a terminal with “${cli?.name ?? 'seam-code'} .”.`}
                title={`Install the ${cli?.name ?? 'seam-code'} command`}
            >
                <Toggle
                    label="Install the command"
                    on={cli?.installed ?? false}
                    onChange={install}
                />
            </Row>
            <Row
                desc={`${settings.recentFolders.length} folders on the welcome window and under ⌃R.`}
                last
                title="Recent folders"
            >
                <button
                    className="h-[30px] rounded-[7px] border border-control-line bg-control px-3 text-fg hover:bg-hover disabled:opacity-45"
                    disabled={!settings.recentFolders.length}
                    onClick={() => updateSettings({ recentFolders: [] })}
                    type="button"
                >
                    Clear
                </button>
            </Row>
        </>
    );
}

export function ShortcutsPane(): ReactElement {
    const rows = COMMANDS.filter((command) => command.keys);

    return (
        <>
            <SectionLabel first>Everywhere</SectionLabel>
            {rows.map((command, index) => (
                <div
                    className={`flex items-center gap-4 py-2.5 ${index < rows.length - 1 ? 'border-b border-line' : ''}`}
                    key={command.id}
                >
                    <span className="flex-1">{command.title.replace(/…$/, '')}</span>
                    <kbd className="rounded-md border border-control-line bg-control px-2 py-0.5 font-mono text-[12px] text-soft">
                        {command.keys}
                    </kbd>
                </div>
            ))}
        </>
    );
}
