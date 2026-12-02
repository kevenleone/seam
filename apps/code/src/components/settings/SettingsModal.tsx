import { getCurrentWindow } from '@tauri-apps/api/window';
import { type ReactElement, useCallback, useState } from 'react';

import {
    type PaneDefinition,
    SettingsFrame,
} from '../../../../../src/components/settings/SettingsFrame';
import { useAppVersion } from '../../../../../src/lib/version';
import { restoreDefaults } from '../../lib/settings';
import { useCode } from '../../lib/store';
import { CodeMark } from '../Icon';
import { AboutPane, AppearancePane, GeneralPane, ShortcutsPane } from './panes';

type Pane = 'about' | 'appearance' | 'general' | 'shortcuts';

const PANES: PaneDefinition<Pane>[] = [
    {
        Body: GeneralPane,
        icon: 'gear',
        id: 'general',
        label: 'General',
        terms: 'tab size indent spaces word wrap format on save prettier rustfmt gofmt ruff black trim trailing whitespace editorconfig command line terminal cli shell path install recent folders clear',
    },
    {
        Body: AppearancePane,
        icon: 'palette',
        id: 'appearance',
        label: 'Appearance',
        terms: 'colour color mode light dark auto theme style accent code font size text',
    },
    {
        Body: ShortcutsPane,
        icon: 'keyboard',
        id: 'shortcuts',
        label: 'Keyboard Shortcuts',
        terms: 'keys hotkeys go to file symbol line save format search palette sidebar panel problems recent',
    },
    {
        Body: AboutPane,
        icon: 'info',
        id: 'about',
        label: 'About',
        terms: 'version build licence license telemetry account ai',
    },
];

/** Settings as a sheet over a folder window, or (`standalone`) filling a window of their own. */
export function SettingsModal({ standalone }: { standalone?: boolean }): null | ReactElement {
    const open = useCode((state) => state.settingsOpen);
    const [pane, setPane] = useState<Pane>('general');
    const version = useAppVersion();
    const closeSheet = useCallback(() => useCode.setState({ settingsOpen: false }), []);
    const closeWindow = useCallback(() => void getCurrentWindow().close(), []);

    if (!standalone && !open) {
        return null;
    }

    return (
        <SettingsFrame
            close={standalone ? closeWindow : closeSheet}
            footer={
                <>
                    <CodeMark size={13} /> Seam Code {version}
                </>
            }
            label="Seam Code settings"
            onPane={setPane}
            pane={pane}
            panes={PANES}
            restore={restoreDefaults}
            standalone={standalone}
        />
    );
}
