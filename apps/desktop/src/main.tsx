import React, { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { listen } from '@tauri-apps/api/event';
import { api } from './api';
import type { AppSettings } from './types';
import { PopoverView } from './views/PopoverView';
import { TaskbarStripView } from './views/TaskbarStripView';
import { ToastView } from './views/ToastView';
import { WizardView } from './views/WizardView';
import './styles.css';

function applyTheme(theme: string) {
  const mode = theme === 'light' || theme === 'dark' ? theme : 'system';
  document.documentElement.setAttribute('data-theme', mode);
}

function App() {
  const params = new URLSearchParams(window.location.search);
  const winType = params.get('window') || 'popover';

  useEffect(() => {
    api.getSettings().then((s) => applyTheme(s.theme)).catch(() => applyTheme('system'));
    const unlistenPromise = listen<AppSettings>('settings-changed', (ev) => {
      applyTheme(ev.payload.theme);
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, []);

  switch (winType) {
    case 'taskbar':
      return <TaskbarStripView />;
    case 'toast':
      return <ToastView />;
    case 'wizard':
      return <WizardView />;
    default:
      return <PopoverView />;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
