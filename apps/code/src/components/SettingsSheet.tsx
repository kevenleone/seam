import { type ReactElement, useEffect, useState } from 'react';

import type { CliStatus } from '../lib/types';

import { ACCENTS, type Mode, themesFor } from '../../../../src/lib/themes';
import { api } from '../lib/api';
import { type Settings, updateSettings, useSettings } from '../lib/settings';
import { applySettings, showToast, useCode } from '../lib/store';
import { Icon } from './Icon';

export function SettingsSheet(): null | ReactElement {
    const open = useCode((state) => state.settingsOpen);
    const settings = useSettings();
    const [cli, setCli] = useState<CliStatus | null>(null);

    useEffect(() => {
        if (open) {
            void api.cliStatus().then(setCli);
        }
    }, [open]);

    if (!open) {
        return null;
    }

    const change = (patch: Partial<Settings>): void => {
        updateSettings(patch);
        applySettings();
    };

    const close = (): void => useCode.setState({ settingsOpen: false });

    return (
        <div
            className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-12"
            onKeyDown={(event) => event.key === 'Escape' && close()}
            onMouseDown={(event) => event.target === event.currentTarget && close()}
        >
            <section
                aria-label="Settings"
                className="flex max-h-[calc(100vh-96px)] w-[680px] flex-col overflow-hidden rounded-xl border border-control-line bg-panel shadow-2xl"
                role="dialog"
            >
                <header className="flex items-center border-b border-line px-5 py-3">
                    <h2 className="m-0 text-[14px] font-semibold text-fg">Settings</h2>
                    <span className="flex-1" />
                    <button
                        aria-label="Close"
                        autoFocus
                        className="grid size-7 place-items-center rounded text-muted hover:bg-hover"
                        onClick={close}
                        type="button"
                    >
                        <Icon name="x" size={14} />
                    </button>
                </header>
                <div className="overflow-y-auto px-5 pb-5">
                    <h3 className="mt-5 mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                        Appearance
                    </h3>
                    <Row title="Theme">
                        <Select
                            label="Theme"
                            onChange={(theme) => change({ theme })}
                            options={[
                                ['dark', 'Dark'],
                                ['light', 'Light'],
                                ['auto', 'Match the system'],
                            ]}
                            value={settings.theme}
                        />
                    </Row>
                    <Row description="Selection, cursor and highlights." title="Accent">
                        <div className="flex gap-1.5">
                            {ACCENTS.map((accent) => (
                                <button
                                    aria-label={accent.name}
                                    aria-pressed={settings.accent === accent.id}
                                    className={`size-5 rounded-full ${settings.accent === accent.id ? 'ring-2 ring-fg ring-offset-2 ring-offset-panel' : ''}`}
                                    key={accent.id}
                                    onClick={() => change({ accent: accent.id })}
                                    style={{ background: accent.dark }}
                                    title={accent.name}
                                    type="button"
                                />
                            ))}
                        </div>
                    </Row>
                    <div className="mt-3 text-fg">Dark themes</div>
                    <ThemeGrid mode="dark" settings={settings} />
                    <div className="text-fg">Light themes</div>
                    <ThemeGrid mode="light" settings={settings} />

                    <h3 className="mt-5 mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                        Editor
                    </h3>
                    <Row title="Font size">
                        <Select
                            label="Font size"
                            onChange={(fontSize) => change({ fontSize })}
                            options={[11, 12, 13, 14, 15, 16, 18].map((size) => [
                                size,
                                `${size} px`,
                            ])}
                            value={settings.fontSize}
                        />
                    </Row>
                    <Row
                        description="Used when neither .editorconfig nor the file itself says."
                        title="Tab size"
                    >
                        <Select
                            label="Tab size"
                            onChange={(tabSize) => change({ tabSize })}
                            options={[2, 4, 8].map((size) => [size, String(size)])}
                            value={settings.tabSize}
                        />
                    </Row>
                    <Row title="Word wrap">
                        <Switch
                            checked={settings.wordWrap}
                            label="Word wrap"
                            onChange={(wordWrap) => change({ wordWrap })}
                        />
                    </Row>
                    <Row
                        description="Prettier for TypeScript, JavaScript, JSON, CSS, YAML and Markdown when the folder uses it; rustfmt and gofmt; ruff or black when the project configures them."
                        title="Format on save"
                    >
                        <Switch
                            checked={settings.formatOnSave}
                            label="Format on save"
                            onChange={(formatOnSave) => change({ formatOnSave })}
                        />
                    </Row>
                    <Row
                        description=".editorconfig overrides this per file."
                        title="Trim trailing whitespace"
                    >
                        <Switch
                            checked={settings.trimTrailingWhitespace}
                            label="Trim trailing whitespace"
                            onChange={(trimTrailingWhitespace) =>
                                change({ trimTrailingWhitespace })
                            }
                        />
                    </Row>

                    <h3 className="mt-5 mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                        Command line
                    </h3>
                    <Row
                        description="Open any folder from a terminal with “seam-code .”."
                        title={`“${cli?.name ?? 'seam-code'}” command`}
                    >
                        <Switch
                            checked={cli?.installed ?? false}
                            label="Install the command"
                            onChange={(installed) =>
                                void api
                                    .setCliInstalled(installed)
                                    .then(setCli)
                                    .catch((error: unknown) => showToast(String(error), 'error'))
                            }
                        />
                    </Row>
                </div>
            </section>
        </div>
    );
}

function Row({
    children,
    description,
    title,
}: {
    children: ReactElement;
    description?: string;
    title: string;
}): ReactElement {
    return (
        <div className="flex items-center gap-6 border-b border-line py-3 last:border-b-0">
            <div className="min-w-0 flex-1">
                <div className="text-fg">{title}</div>
                {description ? (
                    <div className="mt-0.5 text-[12px] leading-snug text-muted">{description}</div>
                ) : null}
            </div>
            {children}
        </div>
    );
}

function Select<T extends number | string>({
    label,
    onChange,
    options,
    value,
}: {
    label: string;
    onChange: (value: T) => void;
    options: [T, string][];
    value: T;
}): ReactElement {
    return (
        <select
            aria-label={label}
            className="rounded-md border border-control-line bg-control px-2 py-1 text-fg outline-none focus:border-accent"
            onChange={(event) =>
                onChange(options.find(([option]) => String(option) === event.target.value)![0])
            }
            value={String(value)}
        >
            {options.map(([option, name]) => (
                <option key={String(option)} value={String(option)}>
                    {name}
                </option>
            ))}
        </select>
    );
}

function Switch({
    checked,
    label,
    onChange,
}: {
    checked: boolean;
    label: string;
    onChange: (value: boolean) => void;
}): ReactElement {
    return (
        <button
            aria-checked={checked}
            aria-label={label}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-control-line'}`}
            onClick={() => onChange(!checked)}
            role="switch"
            type="button"
        >
            <span
                className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left] ${checked ? 'left-[18px]' : 'left-0.5'}`}
            />
        </button>
    );
}

function ThemeGrid({ mode, settings }: { mode: Mode; settings: Settings }): ReactElement {
    const chosen = mode === 'dark' ? settings.darkTheme : settings.lightTheme;

    return (
        <div className="grid grid-cols-3 gap-2 py-3">
            {themesFor(mode).map((theme) => (
                <button
                    aria-pressed={theme.id === chosen}
                    className={`overflow-hidden rounded-lg border text-left ${theme.id === chosen ? 'border-accent ring-1 ring-accent' : 'border-control-line hover:border-dim'}`}
                    key={theme.id}
                    onClick={() =>
                        updateSettings(
                            mode === 'dark'
                                ? { darkTheme: theme.id, theme: 'dark' }
                                : { lightTheme: theme.id, theme: 'light' },
                        )
                    }
                    type="button"
                >
                    <div
                        className="px-2.5 py-2 font-mono text-[11px] leading-relaxed"
                        style={{
                            background: theme.tokens['--app'],
                            color: theme.tokens['--fg-body'],
                        }}
                    >
                        <span style={{ color: theme.tokens['--syn-keyword'] }}>fn</span>{' '}
                        <span style={{ color: theme.tokens['--syn-function'] }}>main</span>() {'{'}
                        <br />
                        &nbsp;&nbsp;
                        <span style={{ color: theme.tokens['--syn-string'] }}>
                            &quot;seam&quot;
                        </span>
                        <span style={{ color: theme.tokens['--syn-comment'] }}> // ok</span>
                        <br />
                        <span
                            className="inline-block h-1 w-8 rounded-full"
                            style={{ background: theme.tokens['--add'] }}
                        />{' '}
                        <span
                            className="inline-block h-1 w-6 rounded-full"
                            style={{ background: theme.tokens['--del'] }}
                        />
                    </div>
                    <div className="border-t border-line bg-panel px-2.5 py-1.5 text-[12px] text-fg">
                        {theme.name}
                    </div>
                </button>
            ))}
        </div>
    );
}
