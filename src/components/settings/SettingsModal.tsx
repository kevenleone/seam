import { getCurrentWindow } from '@tauri-apps/api/window';
import { useCallback } from 'react';

import type { SettingsPane } from '../../lib/settingsModal';

import { restoreDefaults } from '../../lib/settings';
import { useSettingsModal } from '../../lib/settingsModal';
import { useAppName, useAppVersion } from '../../lib/version';
import { SeamMark } from '../Icon';
import { AboutPane, AiPane, AppearancePane, GeneralPane, ShortcutsPane } from './panes';
import { type PaneDefinition, SettingsFrame } from './SettingsFrame';

const PANES: PaneDefinition<SettingsPane>[] = [
    {
        Body: GeneralPane,
        icon: 'gear',
        id: 'general',
        label: 'General',
        terms: 'git executable path pull fast-forward rebase merge diff layout unified split whitespace syntax highlighting colours code languages worktree window replace close menu bar tray recent repositories terminal command line cli shell path install notification notify sound alert finished',
    },
    {
        Body: AppearancePane,
        icon: 'palette',
        id: 'appearance',
        label: 'Appearance',
        terms: 'colour color mode light dark auto theme style accent code size font status bar motion animation',
    },
    {
        Body: AiPane,
        icon: 'sparkle',
        id: 'ai',
        label: 'AI',
        terms: 'ai review model agent claude code codex opencode anthropic openai gemini google ollama lm studio openrouter endpoint api key test connection picky language bugs security tests breaking performance style',
    },
    {
        Body: ShortcutsPane,
        icon: 'keyboard',
        id: 'shortcuts',
        label: 'Keyboard Shortcuts',
        terms: 'keys hotkeys commit stage undo sidebar panel expand review visual recap',
    },
    {
        Body: AboutPane,
        icon: 'info',
        id: 'about',
        label: 'About',
        terms: 'version build licence license source github release notes issue telemetry account',
    },
];

/** Settings as a sheet over a repository window, or (`standalone`) filling a window of their own. */
export function SettingsModal({ standalone }: { standalone?: boolean }) {
    const modal = useSettingsModal();
    const name = useAppName();
    const version = useAppVersion();
    const closeWindow = useCallback(() => void getCurrentWindow().close(), []);

    if (!standalone && !modal.open) {
        return null;
    }

    return (
        <SettingsFrame
            close={standalone ? closeWindow : modal.close}
            footer={
                <>
                    <SeamMark size={13} /> {name} {version}
                </>
            }
            label="Seam settings"
            onPane={modal.show}
            pane={modal.pane}
            panes={PANES}
            restore={restoreDefaults}
            standalone={standalone}
        />
    );
}
