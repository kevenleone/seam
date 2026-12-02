import { getCurrentWindow } from '@tauri-apps/api/window';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { SettingsModal } from './components/settings/SettingsModal';
import { Welcome } from './components/Welcome';
import { Workbench } from './components/Workbench';
import { applyTheme } from './lib/settings';
import './styles.css';

applyTheme();

// Each window loads index.html with ?view=welcome, ?view=settings or
// ?folder=<path>[&file=<relative path>[&line=<n>&column=<n>]].
const params = new URLSearchParams(location.search);

document.addEventListener('contextmenu', (event) => {
    const target = event.target as HTMLElement;

    if (!target.closest('input, textarea, .cm-content')) {
        event.preventDefault();
    }
});

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        {params.get('folder') ? (
            <Workbench
                file={params.get('file')}
                position={
                    params.get('line')
                        ? {
                              column: Number(params.get('column') ?? 1),
                              line: Number(params.get('line')),
                          }
                        : undefined
                }
            />
        ) : params.get('view') === 'settings' ? (
            <SettingsModal standalone />
        ) : (
            <Welcome />
        )}
    </StrictMode>,
);

// The window was created hidden. Show it once React's first frame is on screen.
requestAnimationFrame(() =>
    requestAnimationFrame(() => {
        const window = getCurrentWindow();

        void window.show().then(() => window.setFocus());
    }),
);
