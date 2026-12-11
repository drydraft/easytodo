import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { api } from '../api';
import { applyTheme } from '../main';
import {
  BrandMark,
  IconArrowRight,
  IconArrowUp,
  IconBook,
  IconCheck,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconDatabase,
  IconDownload,
  IconLogOut,
  IconMinimize,
  IconPlug,
  IconRefresh,
  IconSliders,
  IconTerminal,
} from '../components/Icons';
import type {
  AppSettings,
  DataInfo,
  DetectedClient,
  UpdateInfo,
  UpdateProgress,
} from '../types';

type NavKey = 'clients' | 'general' | 'data';
type ClientsTab = 'scan' | 'manual';
type ManualGuideTarget = 't3code' | 'generic' | 'skill';

const VERIFY_PROMPT = '帮我查一下 EasyTodo 里还有哪些未完成待办';
const MONO_DARK_ICONS = new Set(['cursor', 'openai', 'kimi', 'opencode', 'cline']);
const FRAMED_DARK_ICONS = new Set(['t3code']);

function compactPath(full: string | undefined): string {
  if (!full) return '本地 SQLite 目录';
  const normalized = full.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 3) return full;
  return `…/${parts.slice(-2).join('/')}`;
}

export function WizardView() {
  const [nav, setNav] = useState<NavKey>('clients');
  const [clientsTab, setClientsTab] = useState<ClientsTab>('scan');
  const [guideTarget, setGuideTarget] = useState<ManualGuideTarget>('t3code');
  const [clients, setClients] = useState<DetectedClient[]>([]);
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});
  const [settings, setSettings] = useState<AppSettings>({
    hotkey: 'Alt+Shift+T',
    theme: 'system',
    muted: false,
    taskbarStripEnabled: true,
    taskbarStripWidth: 188,
    autoStart: true,
    autoCheckUpdates: true,
    onboardingCompleted: true,
  });
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );
  const [dataInfo, setDataInfo] = useState<DataInfo | null>(null);
  const [manualJson, setManualJson] = useState('');
  const [skillContent, setSkillContent] = useState('');
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [restartNotice, setRestartNotice] = useState<string | null>(null);
  const [footerMsg, setFooterMsg] = useState('MCP 本地服务就绪');
  const [footerIsError, setFooterIsError] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [showMissingClients, setShowMissingClients] = useState(false);

  const selectAllRef = useRef<HTMLInputElement>(null);

  const setStatus = useCallback((msg: string, isErr = false) => {
    setFooterMsg(msg);
    setFooterIsError(isErr);
  }, []);

  // Track live system color-scheme preference for tri-state theme clarity
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const scan = useCallback(
    async (preserveSelection = false) => {
      setStatus('正在扫描本机 AI 工具…');
      try {
        const list = await api.scanAiClients();
        setClients(list);
        setCheckedMap((prev) => {
          const next: Record<string, boolean> = {};
          for (const c of list) {
            const canBatchSelect = c.installed && c.status !== 'manual' && !c.connected;
            next[c.id] = canBatchSelect && (!preserveSelection || !(c.id in prev) || prev[c.id]);
          }
          return next;
        });
        setStatus('MCP 本地服务就绪');
      } catch (e) {
        setStatus(`扫描失败：${String(e)}`, true);
      }
    },
    [setStatus],
  );

  const handleCheckUpdate = useCallback(async () => {
    if (checkingUpdate || installingUpdate) return;
    setCheckingUpdate(true);
    setStatus('正在检查更新…');
    try {
      const info = await api.checkForUpdates();
      setUpdateInfo(info);
      if (info.hasUpdate) {
        setStatus(`发现新版本 v${info.latestVersion}`);
      } else if (info.noReleaseYet) {
        setStatus('当前已是最新预览版');
      } else {
        setStatus(`当前已是最新版本 v${info.currentVersion}`);
      }
    } catch (e) {
      setStatus(`检查更新失败：${String(e)}`, true);
    } finally {
      setCheckingUpdate(false);
    }
  }, [checkingUpdate, installingUpdate, setStatus]);

  const handleInstallUpdate = useCallback(async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setStatus('正在下载安装包…');
    try {
      await api.installUpdateNow();
      setStatus('安装程序已启动，即将自动重启升级');
    } catch (e) {
      setInstallingUpdate(false);
      setUpdateProgress(null);
      setStatus(String(e), true);
    }
  }, [installingUpdate, setStatus]);

  useEffect(() => {
    scan(false);
    api.getSettings().then(setSettings).catch(() => {});
    api.getDataInfo().then(setDataInfo).catch(() => {});
    api.getManualMcpJson().then(setManualJson).catch(() => {});
    api.getSkillContent().then(setSkillContent).catch(() => {});
    api
      .getCachedUpdate()
      .then((cached) => {
        if (cached) setUpdateInfo(cached);
      })
      .catch(() => {});

    const unlisteners = [
      listen<AppSettings>('settings-changed', (ev) => {
        setSettings(ev.payload);
      }),
      listen<UpdateInfo>('update-available', (ev) => {
        setUpdateInfo(ev.payload);
        setStatus(`发现新版本 v${ev.payload.latestVersion}`);
      }),
      listen<UpdateProgress>('update-progress', (ev) => {
        setUpdateProgress(ev.payload);
        setStatus(
          ev.payload.stage === 'installing'
            ? '校验通过，正在启动安装…'
            : `下载更新中 ${ev.payload.percent}%`,
        );
      }),
      listen('trigger-update-check', () => {
        handleCheckUpdate();
      }),
    ];

    return () => {
      unlisteners.forEach((p) => p.then((u) => u()));
    };
  }, [scan, handleCheckUpdate, setStatus]);

  // Keyboard shortcuts: F5 rescan, Esc cancel hotkey recording, Hotkey capture
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (recordingHotkey) {
        e.preventDefault();
        if (e.key === 'Escape') {
          setRecordingHotkey(false);
          return;
        }
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
        const parts: string[] = [];
        if (e.ctrlKey) parts.push('Ctrl');
        if (e.altKey) parts.push('Alt');
        if (e.shiftKey) parts.push('Shift');
        const mainKey = e.key.length === 1 ? e.key.toUpperCase() : e.key;
        parts.push(mainKey);
        if (parts.length < 2) return;
        const nextHotkey = parts.join('+');
        setRecordingHotkey(false);
        const next = { ...settings, hotkey: nextHotkey };
        api
          .updateSettings(next)
          .then((saved) => {
            setSettings(saved);
            setStatus(`快捷键已更新为 ${saved.hotkey}`);
          })
          .catch((err) => setStatus(String(err), true));
        return;
      }

      if (e.key === 'F5' && nav === 'clients') {
        e.preventDefault();
        scan(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [recordingHotkey, settings, scan, nav, setStatus]);

  const installedClients = useMemo(() => clients.filter((c) => c.installed), [clients]);
  const missingClients = useMemo(() => clients.filter((c) => !c.installed), [clients]);
  const autoClients = useMemo(
    () => installedClients.filter((c) => c.status !== 'manual'),
    [installedClients],
  );
  const manualInstalledClients = useMemo(
    () => installedClients.filter((c) => c.status === 'manual'),
    [installedClients],
  );
  const connectedClients = useMemo(
    () => autoClients.filter((c) => c.connected),
    [autoClients],
  );
  const pendingAutoClients = useMemo(
    () => autoClients.filter((c) => !c.connected),
    [autoClients],
  );
  const selectableIds = useMemo(() => pendingAutoClients.map((c) => c.id), [pendingAutoClients]);
  const checkedCount = useMemo(
    () => selectableIds.filter((id) => checkedMap[id]).length,
    [selectableIds, checkedMap],
  );
  const pendingChecked = useMemo(
    () => pendingAutoClients.filter((c) => checkedMap[c.id]),
    [pendingAutoClients, checkedMap],
  );
  const hasConnectedT3Harness = useMemo(
    () => connectedClients.some((c) => ['claude', 'codex', 'antigravity'].includes(c.id)),
    [connectedClients],
  );

  // Sync native indeterminate state on Select-All checkbox
  useEffect(() => {
    const el = selectAllRef.current;
    if (!el) return;
    el.indeterminate = checkedCount > 0 && checkedCount < selectableIds.length;
  }, [checkedCount, selectableIds.length]);

  const patchSettings = async (patch: Partial<AppSettings>, msg?: string) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    if (patch.theme) {
      applyTheme(patch.theme);
    }
    try {
      const saved = await api.updateSettings(next);
      setSettings(saved);
      if (msg) setStatus(msg);
    } catch (e) {
      setStatus(String(e), true);
    }
  };

  const handleToggleSelectAll = (checked: boolean) => {
    setCheckedMap((prev) => {
      const next = { ...prev };
      for (const id of selectableIds) next[id] = checked;
      return next;
    });
  };

  const handleBatchApply = async () => {
    if (pendingChecked.length === 0 || busy) return;
    setBusy(true);
    try {
      const results = await api.registerAiClientsBatch(pendingChecked.map((c) => c.id));
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      await scan(true);
      if (okCount > 0) {
        setRestartNotice(`已写入 ${okCount} 个工具配置并自动备份，重启对应客户端或新开会话后生效`);
      }
      setStatus(
        failCount > 0
          ? `已接入 ${okCount} 项，${failCount} 项失败`
          : `已完成 ${okCount} 项接入并备份原配置`,
        failCount > 0,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSingleRegister = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.registerAiClient(id);
      await scan(true);
      setRestartNotice(`${res.message}（已备份原配置），重启该客户端或新开会话后生效`);
      setStatus(res.message);
    } catch (e) {
      setStatus(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleSingleUnregister = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.unregisterAiClient(id);
      await scan(true);
      setStatus(res.message);
    } catch (e) {
      setStatus(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string, key: string, okMsg: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setStatus(okMsg);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      setStatus('复制失败，请手动选中复制', true);
    }
  };

  const openGuide = (target: ManualGuideTarget) => {
    setGuideTarget(target);
    setClientsTab('manual');
  };

  const handleExportSkill = async () => {
    const dest = await saveDialog({
      defaultPath: 'SKILL.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!dest) return;
    try {
      await api.exportSkill(dest);
      setStatus('已导出配套 SKILL.md');
    } catch (e) {
      setStatus(String(e), true);
    }
  };

  const handleExportTodos = async (format: 'markdown' | 'json') => {
    const today = new Date().toISOString().slice(0, 10);
    const ext = format === 'json' ? 'json' : 'md';
    const dest = await saveDialog({
      defaultPath: `EasyTodo-${today}.${ext}`,
      filters: [
        format === 'json'
          ? { name: 'JSON', extensions: ['json'] }
          : { name: 'Markdown', extensions: ['md'] },
      ],
    });
    if (!dest) return;
    try {
      await api.exportTodos(format, dest);
      setStatus(`已导出 EasyTodo-${today}.${ext}`);
    } catch (e) {
      setStatus(String(e), true);
    }
  };

  const handleMigrateDataDir = async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    if (!selected || typeof selected !== 'string') return;
    try {
      const info = await api.migrateDataDirectory(selected);
      setDataInfo(info);
      setStatus('数据目录迁移完成');
    } catch (e) {
      setStatus(`迁移失败：${String(e)}`, true);
    }
  };

  const pageTitle =
    nav === 'clients' ? 'AI 工具接入' : nav === 'general' ? '偏好设置' : '数据与备份';

  const renderClientRow = (c: DetectedClient) => {
    const isManual = c.installed && c.status === 'manual';
    return (
      <div
        key={c.id}
        className={`client-row ${c.installed ? '' : 'not-installed'}`}
        title={c.tooltip}
      >
        {!c.installed ? (
          <span className="client-slot-dash" aria-hidden="true">
            ·
          </span>
        ) : isManual ? (
          <span className="client-slot-guide" title="客户端内添加">
            <IconBook size={13} />
          </span>
        ) : c.connected ? (
          <span className="client-done-mark" title="已接入">
            <IconCheck size={13} />
          </span>
        ) : (
          <label className="cb-slot" aria-label={`选择 ${c.name}`}>
            <input
              className="cb-input"
              type="checkbox"
              checked={Boolean(checkedMap[c.id])}
              onChange={(e) => setCheckedMap((m) => ({ ...m, [c.id]: e.target.checked }))}
            />
          </label>
        )}

        <div className="client-info">
          <img
            className="client-logo"
            data-mono-dark={MONO_DARK_ICONS.has(c.iconKey) ? 'true' : undefined}
            data-framed-dark={FRAMED_DARK_ICONS.has(c.iconKey) ? 'true' : undefined}
            src={`/assets/third-party/${c.iconKey}.svg`}
            alt=""
          />
          <span className="client-name">{c.name}</span>
        </div>

        <div>
          {!c.installed ? (
            <span className="status-cell muted">未检测到</span>
          ) : isManual ? (
            <span className="status-cell idle">客户端内添加</span>
          ) : c.status === 'connected' ? (
            <span className="status-cell ok">
              <IconCheck size={13} />
              已接入
            </span>
          ) : c.status === 'update_needed' ? (
            <span className="status-cell warn">
              <span className="status-dot warn" />
              {c.statusDetail || '待更新'}
            </span>
          ) : c.status === 'error' ? (
            <span className="status-cell err" title={c.statusDetail || ''}>
              <span className="status-dot err" />
              配置异常
            </span>
          ) : (
            <span className="status-cell idle">
              <span className="status-dot" />
              未接入
            </span>
          )}
        </div>

        <div className="client-row-action">
          {!c.installed ? (
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => openGuide('generic')}
            >
              手动配
            </button>
          ) : isManual ? (
            <button
              className="btn btn-sm"
              type="button"
              onClick={() => openGuide(c.id === 't3code' ? 't3code' : 'generic')}
            >
              去配置
              <IconArrowRight size={11} />
            </button>
          ) : c.status === 'connected' ? (
            <button
              className="btn btn-ghost btn-sm danger"
              type="button"
              disabled={busy}
              onClick={() => handleSingleUnregister(c.id)}
            >
              取消
            </button>
          ) : (
            <button
              className="btn btn-sm"
              type="button"
              disabled={busy}
              onClick={() => handleSingleRegister(c.id)}
            >
              {c.status === 'update_needed' ? '更新' : '接入'}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="prefs-shell" role="dialog" aria-label="EasyTodo 设置中心">
      <aside className="prefs-rail">
        <div className="prefs-brand" data-tauri-drag-region>
          <span className="rail-ico-slot">
            <BrandMark size={18} />
          </span>
          <span className="prefs-brand-name">EasyTodo</span>
          <span className="prefs-ver">{dataInfo?.appVersion || '0.1.0'}</span>
        </div>

        <nav className="prefs-nav" aria-label="设置导航">
          <div className="prefs-nav-label">工作区</div>
          <button
            className={`prefs-nav-item ${nav === 'clients' ? 'active' : ''}`}
            type="button"
            onClick={() => {
              setNav('clients');
              setRecordingHotkey(false);
            }}
          >
            <span className="rail-ico-slot">
              <IconPlug size={14} className="nav-ico" />
            </span>
            <span>AI 接入</span>
            {autoClients.length > 0 && (
              <span className="prefs-nav-badge">
                {connectedClients.length}/{autoClients.length}
              </span>
            )}
          </button>
          <button
            className={`prefs-nav-item ${nav === 'general' ? 'active' : ''}`}
            type="button"
            onClick={() => {
              setNav('general');
              setRecordingHotkey(false);
            }}
          >
            <span className="rail-ico-slot">
              <IconSliders size={14} className="nav-ico" />
            </span>
            <span>偏好设置</span>
          </button>
          <button
            className={`prefs-nav-item ${nav === 'data' ? 'active' : ''}`}
            type="button"
            onClick={() => {
              setNav('data');
              setRecordingHotkey(false);
            }}
          >
            <span className="rail-ico-slot">
              <IconDatabase size={14} className="nav-ico" />
            </span>
            <span>数据与备份</span>
          </button>
        </nav>

        <div className="prefs-rail-foot">
          {updateInfo?.hasUpdate ? (
            <button
              className="rail-foot-btn is-update"
              type="button"
              disabled={installingUpdate}
              title={updateInfo.releaseNotes || ''}
              onClick={handleInstallUpdate}
            >
              <span className="rail-ico-slot">
                <IconArrowUp size={13} />
              </span>
              <span>
                {installingUpdate
                  ? updateProgress && updateProgress.percent > 0
                    ? `下载 ${updateProgress.percent}%`
                    : '正在更新…'
                  : `更新 v${updateInfo.latestVersion}`}
              </span>
            </button>
          ) : (
            <button
              className="rail-foot-btn"
              type="button"
              disabled={checkingUpdate}
              onClick={handleCheckUpdate}
            >
              <span className="rail-ico-slot">
                <IconDownload size={13} />
              </span>
              <span>{checkingUpdate ? '检查中…' : '检查更新'}</span>
            </button>
          )}
          <button
            className="rail-foot-btn danger"
            type="button"
            onClick={() => api.quitApp()}
          >
            <span className="rail-ico-slot">
              <IconLogOut size={13} />
            </span>
            <span>退出应用</span>
          </button>
        </div>
      </aside>

      <main className="prefs-main">
        <header className="prefs-topbar" data-tauri-drag-region>
          <div className="prefs-topbar-left">
            <span className="prefs-page-title">{pageTitle}</span>
            {nav === 'clients' && (
              <div className="seg-ctrl" role="tablist" aria-label="接入方式">
                <button
                  className={`seg-btn ${clientsTab === 'scan' ? 'active' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={clientsTab === 'scan'}
                  onClick={() => setClientsTab('scan')}
                >
                  自动接入
                </button>
                <button
                  className={`seg-btn ${clientsTab === 'manual' ? 'active' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={clientsTab === 'manual'}
                  onClick={() => setClientsTab('manual')}
                >
                  手动引导
                </button>
              </div>
            )}
          </div>

          <div className="prefs-win-ctrls">
            <button
              className="win-ctrl"
              type="button"
              title="最小化"
              aria-label="最小化"
              onClick={() => getCurrentWindow().minimize()}
            >
              <IconMinimize size={13} />
            </button>
            <button
              className="win-ctrl close"
              type="button"
              title="关闭窗口"
              aria-label="关闭窗口"
              onClick={() => api.closeWizard()}
            >
              <IconClose size={13} />
            </button>
          </div>
        </header>

        <div className="prefs-content linear-scroll">
          {nav === 'clients' && clientsTab === 'scan' && (
            <>
              <div className="clients-toolbar">
                <div className="clients-summary">
                  <span
                    className={`status-dot ${connectedClients.length > 0 ? 'brand' : 'warn'}`}
                  />
                  {connectedClients.length > 0 ? (
                    <span>
                      已接入 <strong>{connectedClients.length}</strong> / {autoClients.length} 个可一键接入工具
                    </span>
                  ) : autoClients.length > 0 ? (
                    <span>
                      可一键接入 <strong>{autoClients.length}</strong> 个工具
                      {manualInstalledClients.length > 0
                        ? `，另有 ${manualInstalledClients.length} 个支持引导配置`
                        : ''}
                    </span>
                  ) : (
                    <span>未检测到可自动配置的工具，可使用「手动引导」</span>
                  )}
                </div>
                <div className="clients-actions">
                  <button
                    className="btn btn-ghost"
                    type="button"
                    disabled={busy}
                    title="重新扫描 (F5)"
                    onClick={() => scan(true)}
                  >
                    <IconRefresh size={13} />
                    刷新
                  </button>
                  <button
                    className="btn btn-brand"
                    type="button"
                    disabled={pendingChecked.length === 0 || busy}
                    onClick={handleBatchApply}
                  >
                    {pendingChecked.length > 0
                      ? `一键接入 (${pendingChecked.length})`
                      : '已全部接入'}
                  </button>
                </div>
              </div>

              {restartNotice && (
                <div className="post-connect-banner">
                  <span className="post-connect-msg">
                    <IconCheck size={13} />
                    <span>{restartNotice}</span>
                  </span>
                  <button
                    className="icon-btn"
                    type="button"
                    style={{ inlineSize: 20, blockSize: 20 }}
                    aria-label="关闭提示"
                    onClick={() => setRestartNotice(null)}
                  >
                    <IconClose size={11} />
                  </button>
                </div>
              )}

              <div className="client-table-head">
                <label className="cb-slot" aria-label="全选待接入工具">
                  <input
                    key={selectableIds.length > 0 ? 'has-selectable' : 'empty'}
                    ref={selectAllRef}
                    className="cb-input"
                    type="checkbox"
                    disabled={selectableIds.length === 0}
                    checked={
                      selectableIds.length > 0 && checkedCount === selectableIds.length
                    }
                    onChange={(e) => handleToggleSelectAll(e.target.checked)}
                  />
                </label>
                <span>工具</span>
                <span>状态</span>
                <span className="col-right">操作</span>
              </div>

              {installedClients.length === 0 ? (
                <div className="empty-state">未检测到本机 AI 客户端，可切换至「手动引导」</div>
              ) : (
                installedClients.map(renderClientRow)
              )}

              {missingClients.length > 0 && (
                <>
                  <button
                    className={`client-group-divider client-group-toggle ${showMissingClients ? 'is-open' : ''}`}
                    type="button"
                    aria-expanded={showMissingClients}
                    onClick={() => setShowMissingClients((v) => !v)}
                  >
                    <IconChevronRight size={11} className="group-chev" />
                    <span>未检测到 ({missingClients.length})</span>
                    <span className="client-group-hint">
                      {showMissingClients ? '收起' : '展开查看全部已支持工具'}
                    </span>
                  </button>
                  {showMissingClients && missingClients.map(renderClientRow)}
                </>
              )}
            </>
          )}

          {nav === 'clients' && clientsTab === 'manual' && (
            <div className="guide-wrap">
              <div className="guide-switcher" role="tablist" aria-label="选择手动接入方式">
                <button
                  className={`guide-pill ${guideTarget === 't3code' ? 'active' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={guideTarget === 't3code'}
                  onClick={() => setGuideTarget('t3code')}
                >
                  <img
                    src="/assets/third-party/t3code.svg"
                    alt=""
                    data-framed-dark="true"
                  />
                  <span>T3 Code</span>
                </button>
                <button
                  className={`guide-pill ${guideTarget === 'generic' ? 'active' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={guideTarget === 'generic'}
                  onClick={() => setGuideTarget('generic')}
                >
                  <IconTerminal size={13} />
                  <span>通用 MCP（JSON）</span>
                </button>
                <button
                  className={`guide-pill ${guideTarget === 'skill' ? 'active' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={guideTarget === 'skill'}
                  onClick={() => setGuideTarget('skill')}
                >
                  <IconBook size={13} />
                  <span>配套 Skill</span>
                </button>
              </div>

              {guideTarget === 't3code' && (
                <>
                  {hasConnectedT3Harness && (
                    <div className="guide-shortcut-tip">
                      快捷方式：你已自动接入 Codex / Claude Code，可在 T3 Code 的{' '}
                      <strong>Settings → Tools → Found in your agents</strong> 中直接点{' '}
                      <strong>Add</strong> 一键导入，无需手动填表。
                    </div>
                  )}

                  <div className="guide-steps">
                    <div className="guide-step">
                      <span className="step-num">1</span>
                      <div className="step-body">
                        <div className="step-title">打开 T3 Code 工具配置入口</div>
                        <div className="step-path">
                          <span className="step-kbd">Settings</span>
                          <span>→</span>
                          <span className="step-kbd">Tools</span>
                          <span>→</span>
                          <span className="step-kbd">Add MCP Server</span>
                        </div>
                      </div>
                    </div>

                    <div className="guide-step">
                      <span className="step-num">2</span>
                      <div className="step-body">
                        <div className="step-title">按下方对照表逐项复制填入并保存</div>
                        <div className="kv-card">
                          <div className="kv-row">
                            <span className="kv-key">Name</span>
                            <span className="kv-val">easytodo</span>
                            <button
                              className="btn btn-sm"
                              type="button"
                              onClick={() => copyText('easytodo', 'name', '已复制名称 easytodo')}
                            >
                              {copiedKey === 'name' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                              {copiedKey === 'name' ? '已复制' : '复制'}
                            </button>
                          </div>
                          <div className="kv-row">
                            <span className="kv-key">Transport</span>
                            <span className="kv-tag">stdio</span>
                            <span className="step-desc">下拉选择</span>
                          </div>
                          <div className="kv-row">
                            <span className="kv-key">Command</span>
                            <span className="kv-val" title={dataInfo?.mcpExePath || ''}>
                              {dataInfo?.mcpExePath || '读取中…'}
                            </span>
                            <button
                              className="btn btn-brand btn-sm"
                              type="button"
                              disabled={!dataInfo}
                              onClick={() =>
                                dataInfo &&
                                copyText(dataInfo.mcpExePath, 'cmd', '已复制 MCP 命令路径')
                              }
                            >
                              {copiedKey === 'cmd' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                              {copiedKey === 'cmd' ? '已复制' : '复制路径'}
                            </button>
                          </div>
                          <div className="kv-row">
                            <span className="kv-key">Args</span>
                            <span className="kv-val muted">保持留空即可</span>
                            <span />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="guide-step">
                      <span className="step-num">3</span>
                      <div className="step-body">
                        <div className="step-title">新开 T3 Code 会话并发送测试句验证</div>
                        <div className="prompt-bar">
                          <span className="prompt-text">“{VERIFY_PROMPT}”</span>
                          <button
                            className="btn btn-sm"
                            type="button"
                            onClick={() => copyText(VERIFY_PROMPT, 'verify', '已复制验证话术')}
                          >
                            {copiedKey === 'verify' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                            {copiedKey === 'verify' ? '已复制' : '复制话术'}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {guideTarget === 'generic' && (
                <div className="guide-steps">
                  <div className="guide-step">
                    <span className="step-num">1</span>
                    <div className="step-body">
                      <div className="step-title">打开目标 AI 客户端的 MCP 配置</div>
                      <div className="step-desc">
                        适用于 Cherry Studio、Cline、Roo Code、自定义路径 Cursor / Windsurf 等任意支持标准 stdio MCP 的工具。
                      </div>
                    </div>
                  </div>

                  <div className="guide-step">
                    <span className="step-num">2</span>
                    <div className="step-body">
                      <div className="step-title">复制下方标准 JSON 配置并合并保存</div>
                      <div className="code-card">
                        <div className="code-card-head">
                          <span>mcpServers.easytodo（stdio）</span>
                          <button
                            className="btn btn-brand btn-sm"
                            type="button"
                            onClick={() => copyText(manualJson, 'json', '已复制标准 MCP JSON')}
                          >
                            {copiedKey === 'json' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                            {copiedKey === 'json' ? '已复制' : '复制 JSON'}
                          </button>
                        </div>
                        <pre>{manualJson}</pre>
                      </div>
                    </div>
                  </div>

                  <div className="guide-step">
                    <span className="step-num">3</span>
                    <div className="step-body">
                      <div className="step-title">重启客户端或新开对话测试连接</div>
                      <div className="prompt-bar">
                        <span className="prompt-text">“{VERIFY_PROMPT}”</span>
                        <button
                          className="btn btn-sm"
                          type="button"
                          onClick={() => copyText(VERIFY_PROMPT, 'verify2', '已复制验证话术')}
                        >
                          {copiedKey === 'verify2' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                          {copiedKey === 'verify2' ? '已复制' : '复制话术'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {guideTarget === 'skill' && (
                <div className="skill-card">
                  <div>
                    <div className="setting-label">EasyTodo 配套行为规范（可选增强）</div>
                    <div className="step-desc" style={{ marginTop: 4 }}>
                      仅配置 MCP 即可正常读写待办；额外安装 Skill 后，AI 会严格遵守以下协作习惯：
                    </div>
                  </div>
                  <div className="skill-bullets">
                    <div className="skill-bullet">
                      <IconCheck size={13} className="skill-bullet-ico" />
                      <span>甩入飞书/微信聊天截图时，自动提炼精简待办并防重复建单</span>
                    </div>
                    <div className="skill-bullet">
                      <IconCheck size={13} className="skill-bullet-ico" />
                      <span>在项目内做完实际改动后，自动划掉对应待办并写入一句话原因</span>
                    </div>
                    <div className="skill-bullet">
                      <IconCheck size={13} className="skill-bullet-ico" />
                      <span>纯闲聊或问答时不盲目调用工具，避免消耗额外上下文 Token</span>
                    </div>
                  </div>
                  <div className="skill-actions">
                    <button
                      className="btn btn-brand"
                      type="button"
                      onClick={handleExportSkill}
                    >
                      <IconDownload size={13} />
                      导出 SKILL.md
                    </button>
                    <button
                      className="btn"
                      type="button"
                      disabled={!skillContent}
                      onClick={() =>
                        copyText(skillContent, 'skill', '已复制 Skill 原文，可直接粘贴为自定义指令')
                      }
                    >
                      {copiedKey === 'skill' ? <IconCheck size={12} /> : <IconCopy size={12} />}
                      {copiedKey === 'skill' ? '已复制原文' : '复制指令原文'}
                    </button>
                  </div>
                  <div className="step-desc">
                    注：通过「自动接入」配置的 Claude Code、Codex CLI、Antigravity、Cursor、Windsurf 已自动写入并同步此 Skill，无需手动导出。
                  </div>
                </div>
              )}
            </div>
          )}

          {nav === 'general' && (
            <>
              <div className="setting-group-head">常规</div>
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">全局呼出快捷键</div>
                  <div className="setting-desc">
                    {recordingHotkey ? '按下新组合键，按 Esc 取消录制' : '任意窗口快速呼出并聚焦输入'}
                  </div>
                </div>
                <div className="setting-actions">
                  {settings.hotkey !== 'Alt+Shift+T' && !recordingHotkey && (
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() => patchSettings({ hotkey: 'Alt+Shift+T' }, '已恢复默认快捷键 Alt+Shift+T')}
                    >
                      重置
                    </button>
                  )}
                  <button
                    className={`hotkey-btn ${recordingHotkey ? 'recording' : ''}`}
                    type="button"
                    onClick={() => setRecordingHotkey((v) => !v)}
                  >
                    {recordingHotkey ? '等待按键…' : settings.hotkey}
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">外观主题</div>
                  <div className="setting-desc">
                    {settings.theme === 'system'
                      ? `跟随系统（当前${systemDark ? '深色' : '浅色'}）`
                      : settings.theme === 'dark'
                        ? '已固定为深色外观'
                        : '已固定为浅色外观'}
                  </div>
                </div>
                <div className="seg-ctrl" role="radiogroup" aria-label="外观主题">
                  {(
                    [
                      ['system', '系统'],
                      ['light', '浅色'],
                      ['dark', '深色'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      className={`seg-btn ${settings.theme === val ? 'active' : ''}`}
                      type="button"
                      role="radio"
                      aria-checked={settings.theme === val}
                      onClick={() => patchSettings({ theme: val })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">开机自动启动</div>
                  <div className="setting-desc">静默常驻系统托盘</div>
                </div>
                <input
                  className="linear-switch"
                  type="checkbox"
                  role="switch"
                  checked={settings.autoStart}
                  aria-label="开机自动启动"
                  onChange={(e) => patchSettings({ autoStart: e.target.checked })}
                />
              </div>

              <div className="setting-group-head">交互与提醒</div>
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">任务栏待办条</div>
                  <div className="setting-desc">托盘左侧常显，拖拽左边缘调宽、悬停滚播长文本</div>
                </div>
                <div className="setting-actions">
                  {settings.taskbarStripEnabled && settings.taskbarStripWidth !== 188 && (
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() =>
                        patchSettings({ taskbarStripWidth: 188 }, '已恢复待办条默认宽度 (188px)')
                      }
                    >
                      恢复默认宽度
                    </button>
                  )}
                  <input
                    className="linear-switch"
                    type="checkbox"
                    role="switch"
                    checked={settings.taskbarStripEnabled}
                    aria-label="任务栏待办条"
                    onChange={(e) => patchSettings({ taskbarStripEnabled: e.target.checked })}
                  />
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">AI 自动变更轻提示</div>
                  <div className="setting-desc">面板收起时右下角弹出 3 秒反馈</div>
                </div>
                <input
                  className="linear-switch"
                  type="checkbox"
                  role="switch"
                  checked={!settings.muted}
                  aria-label="AI 自动变更轻提示"
                  onChange={(e) => patchSettings({ muted: !e.target.checked })}
                />
              </div>

              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">自动检查更新</div>
                  <div className="setting-desc">启动时检测 GitHub 新版本</div>
                </div>
                <input
                  className="linear-switch"
                  type="checkbox"
                  role="switch"
                  checked={settings.autoCheckUpdates}
                  aria-label="自动检查更新"
                  onChange={(e) => patchSettings({ autoCheckUpdates: e.target.checked })}
                />
              </div>
            </>
          )}

          {nav === 'data' && (
            <>
              <div className="setting-group-head">本地存储</div>
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">数据目录</div>
                  <div className="setting-desc" title={dataInfo?.dbPath || ''}>
                    {compactPath(dataInfo?.dataDir)}
                  </div>
                </div>
                <div className="setting-actions">
                  <button
                    className="btn"
                    type="button"
                    onClick={() => api.openDataDir().catch(() => {})}
                  >
                    打开
                  </button>
                  <button className="btn" type="button" onClick={handleMigrateDataDir}>
                    迁移
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">外部配置备份</div>
                  <div className="setting-desc" title={dataInfo?.backupsDir || ''}>
                    写入 AI 工具配置前自动留存历史备份
                  </div>
                </div>
                <button
                  className="btn"
                  type="button"
                  onClick={() => api.openBackupsDir().catch(() => {})}
                >
                  打开目录
                </button>
              </div>

              <div className="setting-group-head">导出</div>
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">导出全部待办</div>
                  <div className="setting-desc">含未完成条目与 AI 完结原因</div>
                </div>
                <div className="setting-actions">
                  <button
                    className="btn"
                    type="button"
                    onClick={() => handleExportTodos('markdown')}
                  >
                    Markdown
                  </button>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => handleExportTodos('json')}
                  >
                    JSON
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        <footer className="prefs-footer">
          <span className="prefs-footer-status">
            <span className={`status-dot ${footerIsError ? 'err' : 'brand'}`} />
            <span>{footerMsg}</span>
          </span>
        </footer>
      </main>
    </div>
  );
}
