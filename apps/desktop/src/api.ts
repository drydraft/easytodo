import { invoke } from '@tauri-apps/api/core';
import type {
  AppSettings,
  ClientOperationResult,
  DataInfo,
  DetectedClient,
  IpcEvent,
  Todo,
  TodoSnapshot,
  UpdateInfo,
} from './types';

export const api = {
  getSnapshot: () => invoke<TodoSnapshot>('get_snapshot'),
  addTodo: (args: {
    title: string;
    project?: string | null;
    note?: string | null;
    pinned?: boolean;
  }) => invoke<Todo>('add_todo', args),
  updateTodo: (args: {
    id: string;
    title?: string;
    project?: string;
    note?: string;
    pinned?: boolean;
  }) => invoke<Todo>('update_todo', args),
  reorderTodos: (args: {
    orderedIds: string[];
    pinnedId?: string | null;
    pinnedValue?: boolean | null;
  }) =>
    invoke<void>('reorder_todos', {
      orderedIds: args.orderedIds,
      pinnedId: args.pinnedId ?? null,
      pinnedValue: args.pinnedValue ?? null,
    }),
  completeTodo: (id: string, reason?: string) =>
    invoke<Todo>('complete_todo', { id, reason: reason ?? null }),
  reopenTodo: (id: string) => invoke<Todo>('reopen_todo', { id }),
  deleteTodo: (id: string) => invoke<boolean>('delete_todo', { id }),
  clearUnread: () => invoke<number>('clear_unread'),
  clearHistory: () => invoke<number>('clear_history'),

  activateTaskbarStrip: (
    targetKey: string | null,
    targetId: string | null,
    isDone: boolean,
  ) =>
    invoke<void>('activate_taskbar_strip', {
      targetKey,
      targetId,
      isDone,
    }),
  previewTaskbarStripWidth: (width: number) =>
    invoke<number>('preview_taskbar_strip_width', { width }),
  commitTaskbarStripWidth: (width: number) =>
    invoke<number>('commit_taskbar_strip_width', { width }),
  focusTodoFromToast: (targetId: string, isDone: boolean) =>
    invoke<void>('focus_todo_from_toast', { targetId, isDone }),
  syncActiveFocusKey: (key: string | null) =>
    invoke<void>('sync_active_focus_key', { key }),
  updatePopoverHitRect: (rect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    pointerLocked: boolean;
  }) => invoke<void>('update_popover_hit_rect', rect),
  hidePopover: () => invoke<void>('hide_popover'),
  hideToast: () => invoke<void>('hide_toast'),
  takePendingToast: () => invoke<IpcEvent | null>('take_pending_toast'),
  showTaskbarContextMenu: () => invoke<void>('show_taskbar_context_menu'),
  getTaskbarTheme: () => invoke<boolean>('get_taskbar_theme'),
  getTaskbarFloating: () => invoke<boolean>('get_taskbar_floating'),
  openWizard: () => invoke<void>('open_wizard'),
  closeWizard: () => invoke<void>('close_wizard'),
  quitApp: () => invoke<void>('quit_app'),

  getSettings: () => invoke<AppSettings>('get_settings'),
  updateSettings: (settings: AppSettings) =>
    invoke<AppSettings>('update_settings', { settings }),
  getDataInfo: () => invoke<DataInfo>('get_data_info'),
  openDataDir: () => invoke<void>('open_data_dir'),
  openBackupsDir: () => invoke<void>('open_backups_dir'),
  migrateDataDirectory: (newDir: string) =>
    invoke<DataInfo>('migrate_data_directory', { newDir }),
  exportTodos: (format: 'markdown' | 'json', destPath: string) =>
    invoke<string>('export_todos', { format, destPath }),
  exportSkill: (destPath: string) =>
    invoke<string>('export_skill', { destPath }),
  getSkillContent: () => invoke<string>('get_skill_content'),

  scanAiClients: () => invoke<DetectedClient[]>('scan_ai_clients'),
  registerAiClient: (clientId: string) =>
    invoke<ClientOperationResult>('register_ai_client', { clientId }),
  registerAiClientsBatch: (clientIds: string[]) =>
    invoke<ClientOperationResult[]>('register_ai_clients_batch', { clientIds }),
  unregisterAiClient: (clientId: string) =>
    invoke<ClientOperationResult>('unregister_ai_client', { clientId }),
  openClientConfigDir: (clientId: string) =>
    invoke<void>('open_client_config_dir', { clientId }),
  getManualMcpJson: () => invoke<string>('get_manual_mcp_json'),

  getCachedUpdate: () => invoke<UpdateInfo | null>('get_cached_update'),
  checkForUpdates: () => invoke<UpdateInfo>('check_for_updates'),
  installUpdateNow: () => invoke<void>('install_update_now'),
};

export function formatLocalTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatLocalDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return '昨天';
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function announceScreenReader(msg: string, liveEl?: HTMLElement | null): void {
  const doc = document as Document & { ariaNotify?: (text: string) => void };
  if (typeof doc.ariaNotify === 'function') {
    try {
      doc.ariaNotify(msg);
      return;
    } catch {
      // fall through to live region
    }
  }
  if (liveEl) {
    liveEl.textContent = '';
    requestAnimationFrame(() => {
      liveEl.textContent = msg;
    });
  }
}
