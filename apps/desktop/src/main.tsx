import React, { Suspense, lazy, useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { listen } from '@tauri-apps/api/event';
import { api } from './api';
import type { AppSettings } from './types';
import { PopoverView } from './views/PopoverView';
import { TaskbarStripView } from './views/TaskbarStripView';
import { ToastView } from './views/ToastView';
import './styles.css';

const WizardView = lazy(() =>
  import('./views/WizardView').then((m) => ({ default: m.WizardView })),
);

export function applyTheme(theme: string) {
  const mode = theme === 'light' || theme === 'dark' ? theme : 'system';
  const metaValue = mode === 'system' ? 'light dark' : mode;
  document.documentElement.setAttribute('data-theme', mode);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = metaValue;
  }
  try {
    if (mode === 'system') {
      localStorage.removeItem('easytodo-color-scheme');
    } else {
      localStorage.setItem('easytodo-color-scheme', mode);
    }
  } catch {
    // storage may be unavailable in restricted contexts
  }
}

function App() {
  const params = new URLSearchParams(window.location.search);
  const winType = params.get('window') || 'popover';

  useEffect(() => {
    api
      .getSettings()
      .then((s) => applyTheme(s.theme))
      .catch(() => applyTheme('system'));

    const unlistenPromise = listen<AppSettings>('settings-changed', (ev) => {
      applyTheme(ev.payload.theme);
    });

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'easytodo-color-scheme') {
        applyTheme(ev.newValue || 'system');
      }
    };
    const onContextMenu = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"], pre, .code-box, .code-card, .kv-val')) {
        return;
      }
      ev.preventDefault();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('contextmenu', onContextMenu);

    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('contextmenu', onContextMenu);
      unlistenPromise.then((u) => u());
    };
  }, []);

  switch (winType) {
    case 'taskbar':
      return <TaskbarStripView />;
    case 'toast':
      return <ToastView />;
    case 'wizard':
      return (
        <Suspense fallback={null}>
          <WizardView />
        </Suspense>
      );
    default:
      return <PopoverView />;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
