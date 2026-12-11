import { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { api } from '../api';
import type {
  AppSettings,
  DataInfo,
  DetectedClient,
  UpdateInfo,
  UpdateProgress,
} from '../types';

type NavKey = 'clients' | 'general' | 'data';
type ClientsTab = 'scan' | 'manual';

export function WizardView() {
  const [nav, setNav] = useState<NavKey>('clients');
  const [clientsTab, setClientsTab] = useState<ClientsTab>('scan');
  const [clients, setClients] = useState<DetectedClient[]>([]);
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});
  const [settings, setSettings] = useState<AppSettings>({
    hotkey: 'Alt+Shift+T',
    theme: 'system',
    muted: false,
    taskbarStripEnabled: true,
    autoStart: true,
    autoCheckUpdates: true,
    onboardingCompleted: true,
  });
  const [dataInfo, setDataInfo] = useState<DataInfo | null>(null);
  const [manualJson, setManualJson] = useState('');
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [footerMsg, setFooterMsg] = useState('MCP 服务就绪');
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [updateSummary, setUpdateSummary] = useState('当前已是最新版本');

  const scan = useCallback(async (preserveSelection = false) => {
    setFooterMsg('正在扫描本机 AI 工具…');
    try {
      const list = await api.scanAiClients();
      setClients(list);
      setCheckedMap((prev) => {
        const next: Record<string, boolean> = {};
        for (const c of list) {
          if (preserveSelection && c.id in prev) {
            next[c.id] = prev[c.id] && c.installed;
          } else {
            next[c.id] = c.installed;
          }
        }
        return next;
      });
      setFooterMsg('MCP 服务就绪');
    } catch (e) {
      setFooterMsg(`扫描失败：${String(e)}`);
    }
  }, []);

  const handleCheckUpdate = useCallback(async () => {
    if (checkingUpdate || installingUpdate) return;
    setCheckingUpdate(true);
    setUpdateSummary('正在检查更新…');
    try {
      const info = await api.checkForUpdates();
      setUpdateInfo(info);
      if (info.hasUpdate) {
        setUpdateSummary(`发现新版本 v${info.latestVersion}`);
        setFooterMsg(`发现新版本 v${info.latestVersion}，可立即更新`);
      } else if (info.noReleaseYet) {
        setUpdateSummary('当前已是最新预览版');
        setFooterMsg('GitHub 暂未发布正式 Release');
      } else {
        setUpdateSummary(`当前已是最新版本 v${info.currentVersion}`);
        setFooterMsg('当前已是最新版本');
      }
    } catch (e) {
      setUpdateSummary('检查更新失败');
      setFooterMsg(String(e));
    } finally {
      setCheckingUpdate(false);
    }
  }, [checkingUpdate, installingUpdate]);

  const handleInstallUpdate = useCallback(async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateSummary('正在下载新版本…');
    setFooterMsg('正在从 GitHub Release 下载安装包…');
    try {
      await api.installUpdateNow();
      setUpdateSummary('正在启动安装程序…');
      setFooterMsg('安装程序已启动，即将自动重启升级');
    } catch (e) {
      setInstallingUpdate(false);
      setUpdateProgress(null);
      setUpdateSummary('更新下载失败');
      setFooterMsg(String(e));
    }
  }, [installingUpdate]);

  useEffect(() => {
    scan(false);
    api.getSettings().then(setSettings).catch(() => {});
    api.getDataInfo().then(setDataInfo).catch(() => {});
    api.getManualMcpJson().then(setManualJson).catch(() => {});
    api
      .getCachedUpdate()
      .then((cached) => {
        if (cached) {
          setUpdateInfo(cached);
          if (cached.hasUpdate) {
            setUpdateSummary(`发现新版本 v${cached.latestVersion}`);
          }
        }
      })
      .catch(() => {});

    const unlisteners = [
      listen<UpdateInfo>('update-available', (ev) => {
        setUpdateInfo(ev.payload);
        setUpdateSummary(`发现新版本 v${ev.payload.latestVersion}`);
      }),
      listen<UpdateProgress>('update-progress', (ev) => {
        setUpdateProgress(ev.payload);
        if (ev.payload.stage === 'installing') {
          setUpdateSummary('校验通过，正在启动安装…');
        } else {
          setUpdateSummary(`下载更新中 ${ev.payload.percent}%`);
        }
      }),
      listen('trigger-update-check', () => {
        handleCheckUpdate();
      }),
    ];

    return () => {
      unlisteners.forEach((p) => p.then((u) => u()));
    };
  }, [scan, handleCheckUpdate]);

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
            setFooterMsg(`全局快捷键已更新为 ${saved.hotkey}`);
          })
          .catch((err) => setFooterMsg(String(err)));
        return;
      }

      if (e.key === 'F5') {
        e.preventDefault();
        scan(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [recordingHotkey, settings, scan]);

  const installed = useMemo(() => clients.filter((c) => c.installed), [clients]);
  const connected = useMemo(() => installed.filter((c) => c.connected), [installed]);
  const pendingChecked = useMemo(
    () => installed.filter((c) => checkedMap[c.id] && !c.connected),
    [installed, checkedMap],
  );

  const patchSettings = async (patch: Partial<AppSettings>, msg?: string) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      const saved = await api.updateSettings(next);
      setSettings(saved);
      if (msg) setFooterMsg(msg);
    } catch (e) {
      setFooterMsg(String(e));
    }
  };

  const handleBatchApply = async () => {
    if (pendingChecked.length === 0 || busy) return;
    setBusy(true);
    try {
      const results = await api.registerAiClientsBatch(pendingChecked.map((c) => c.id));
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      await scan(true);
      setFooterMsg(
        failCount > 0
          ? `已接入 ${okCount} 项，${failCount} 项失败`
          : `已完成 ${okCount} 项接入并备份原配置`,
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
      setFooterMsg(res.message);
    } catch (e) {
      setFooterMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSingleUnregister = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.unregisterAiClient(id);
      await scan(true);
      setFooterMsg(res.message);
    } catch (e) {
      setFooterMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyManualJson = async () => {
    try {
      await navigator.clipboard.writeText(manualJson);
      setFooterMsg('已复制标准 MCP 配置');
    } catch {
      setFooterMsg('复制失败，请手动选中复制');
    }
  };

  const handleExportSkill = async () => {
    const dest = await saveDialog({
      defaultPath: 'SKILL.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!dest) return;
    try {
      await api.exportSkill(dest);
      setFooterMsg('已导出配套 SKILL.md');
    } catch (e) {
      setFooterMsg(String(e));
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
      setFooterMsg(`已导出 ${format === 'json' ? 'JSON' : 'Markdown'}`);
    } catch (e) {
      setFooterMsg(String(e));
    }
  };

  const handleMigrateDataDir = async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    if (!selected || typeof selected !== 'string') return;
    try {
      const info = await api.migrateDataDirectory(selected);
      setDataInfo(info);
      setFooterMsg('数据目录迁移完成');
    } catch (e) {
      setFooterMsg(`迁移失败：${String(e)}`);
    }
  };

  return (
    <div className="split-shell" role="dialog" aria-label="EasyTodo AI 接入向导与设置">
      <aside className="ss-sidebar">
        <div className="ss-brand" data-tauri-drag-region>
          <img src="/assets/logo-symbol.png" alt="EasyTodo" />
          <span className="ss-brand-name">EasyTodo</span>
          <span className="ss-ver">v{dataInfo?.appVersion || '0.1.0'}</span>
        </div>
        <div className="ss-sep" />

        <div className="ss-status-block">
          <div className="ss-status-head">
            <span className={`glow-dot ${connected.length === 0 ? 'warn' : ''}`} />
            <span className="ss-status-title">
              {connected.length > 0 ? `已接入 ${connected.length} 个工具` : '待接入 AI 工具'}
            </span>
          </div>
          <div className="ss-status-sub">检测到 {installed.length} 个本机 AI 工具</div>
          <div className="ss-btn-stack">
            <button
              className="btn-primary"
              type="button"
              disabled={pendingChecked.length === 0 || busy}
              onClick={handleBatchApply}
            >
              {pendingChecked.length > 0
                ? `一键接入所选 (${pendingChecked.length})`
                : '所选均已接入'}
            </button>
            <button
              className="btn-secondary"
              type="button"
              disabled={busy}
              onClick={() => scan(true)}
            >
              重新扫描
            </button>
          </div>
        </div>
        <div className="ss-sep" />

        <nav className="ss-nav" aria-label="设置导航">
          <button
            className={`ss-nav-item ${nav === 'clients' ? 'active' : ''}`}
            type="button"
            onClick={() => {
              setNav('clients');
              setRecordingHotkey(false);
            }}
          >
            <span>AI 工具接入</span>
            <span className="ss-nav-meta">
              {connected.length}/{installed.length}
            </span>
          </button>
          <button
            className={`ss-nav-item ${nav === 'general' ? 'active' : ''}`}
            type="button"
            onClick={() => {
              setNav('general');
              setRecordingHotkey(false);
            }}
          >
            <span>常规设置</span>
            <span className="ss-nav-meta">{settings.hotkey}</span>
          </button>
          <button
            className={`ss-nav-item ${nav === 'data' ? 'active' : ''}`}
            type="button"
            onClick={() => {
              setNav('data');
              setRecordingHotkey(false);
            }}
          >
            <span>数据与导出</span>
            <span className="ss-nav-meta">SQLite</span>
          </button>
        </nav>

        <div className="ss-sep" />
        <div className="ss-bottom">
          <div className="ss-bottom-summary" title={updateInfo?.releaseNotes || ''}>
            {updateSummary}
          </div>
          <div className="ss-bottom-btns">
            {updateInfo?.hasUpdate ? (
              <button
                className="ss-ghost-btn btn-accent-solid"
                type="button"
                disabled={installingUpdate}
                onClick={handleInstallUpdate}
              >
                {installingUpdate
                  ? updateProgress && updateProgress.percent > 0
                    ? `下载 ${updateProgress.percent}%`
                    : '更新中…'
                  : `更新 v${updateInfo.latestVersion}`}
              </button>
            ) : (
              <button
                className="ss-ghost-btn"
                type="button"
                disabled={checkingUpdate}
                onClick={handleCheckUpdate}
              >
                {checkingUpdate ? '检查中…' : '检查更新'}
              </button>
            )}
            <button
              className="ss-ghost-btn danger"
              type="button"
              onClick={() => api.quitApp()}
            >
              退出
            </button>
          </div>
        </div>
      </aside>

      <main className="ss-main">
        <header className="ss-topbar" data-tauri-drag-region>
          <div className="ss-tabs">
            {nav === 'clients' ? (
              <>
                <button
                  className={`ss-tab ${clientsTab === 'scan' ? 'active' : ''}`}
                  type="button"
                  onClick={() => setClientsTab('scan')}
                >
                  自动扫描 <span className="cnt">{installed.length}</span>
                </button>
                <button
                  className={`ss-tab ${clientsTab === 'manual' ? 'active' : ''}`}
                  type="button"
                  onClick={() => setClientsTab('manual')}
                >
                  手动配置
                </button>
              </>
            ) : nav === 'general' ? (
              <button className="ss-tab active" type="button">
                常规设置
              </button>
            ) : (
              <button className="ss-tab active" type="button">
                数据与导出
              </button>
            )}
          </div>

          <div className="ss-top-right">
            <button
              className="icon-btn"
              type="button"
              title="重新扫描 (F5)"
              onClick={() => scan(true)}
            >
              <img className="ui-icon" src="/assets/icons/refresh.png" alt="刷新" />
            </button>
            <button
              className="icon-btn"
              type="button"
              title="打开备份目录"
              onClick={() => api.openBackupsDir().catch(() => {})}
            >
              <img className="ui-icon" src="/assets/icons/folder.png" alt="备份目录" />
            </button>
            <span className="win-divider" />
            <button
              className="win-ctrl"
              type="button"
              title="最小化"
              aria-label="最小化"
              onClick={() => getCurrentWindow().minimize()}
            >
              <svg width="11" height="11" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.3">
                <line x1="2" y1="6" x2="10" y2="6" />
              </svg>
            </button>
            <button
              className="win-ctrl close"
              type="button"
              title="关闭窗口"
              aria-label="关闭窗口"
              onClick={() => api.closeWizard()}
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 12 12"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              >
                <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
              </svg>
            </button>
          </div>
        </header>

        <div className="ss-content">
          {nav === 'clients' && clientsTab === 'scan' && (
            <>
              {clients.map((c) => (
                <div
                  key={c.id}
                  className={`client-row ${c.installed ? '' : 'not-installed'}`}
                  title={c.tooltip}
                >
                  <label className="cb-wrap" aria-label={`选择 ${c.name}`}>
                    <input
                      className="cb-input"
                      type="checkbox"
                      checked={Boolean(checkedMap[c.id])}
                      disabled={!c.installed}
                      onChange={(e) =>
                        setCheckedMap((m) => ({ ...m, [c.id]: e.target.checked }))
                      }
                    />
                  </label>

                  <div className="client-info">
                    <img
                      className="client-logo"
                      src={`/assets/third-party/${c.iconKey}.svg`}
                      alt={c.name}
                    />
                    <span className="client-name">{c.name}</span>
                  </div>

                  <div>
                    {!c.installed ? (
                      <span className="status-cell muted">未检测到</span>
                    ) : c.status === 'connected' ? (
                      <span className="status-cell ok">
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="3.2 8.4 6.5 11.7 12.8 4.6" />
                        </svg>
                        已接入
                      </span>
                    ) : c.status === 'update_needed' ? (
                      <span className="pill-warn">
                        <span className="s-dot" />
                        {c.statusDetail || '待更新'}
                      </span>
                    ) : c.status === 'error' ? (
                      <span className="pill-err" title={c.statusDetail || ''}>
                        <span className="s-dot" />
                        配置异常
                      </span>
                    ) : (
                      <span className="status-cell idle">
                        <span className="s-dot" />
                        待接入
                      </span>
                    )}
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    {!c.installed ? (
                      <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>—</span>
                    ) : c.status === 'connected' ? (
                      <button
                        className="row-action-btn danger"
                        type="button"
                        disabled={busy}
                        onClick={() => handleSingleUnregister(c.id)}
                      >
                        取消接入
                      </button>
                    ) : (
                      <button
                        className="row-action-btn strong"
                        type="button"
                        disabled={busy}
                        onClick={() => handleSingleRegister(c.id)}
                      >
                        {c.status === 'update_needed' ? '更新' : '接入'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </>
          )}

          {nav === 'clients' && clientsTab === 'manual' && (
            <>
              <div className="setting-row">
                <div>
                  <div className="setting-label">标准 MCP 配置（stdio）</div>
                  <div className="setting-desc">
                    适用于 Cherry Studio 及其他支持标准 MCP 协议的客户端
                  </div>
                </div>
                <button
                  className="row-action-btn strong"
                  type="button"
                  onClick={handleCopyManualJson}
                >
                  复制配置
                </button>
              </div>
              <pre className="code-block">{manualJson}</pre>
              <div className="setting-row">
                <div>
                  <div className="setting-label">配套 Skill 模板</div>
                  <div className="setting-desc">包含项目上下文核对、截图提炼与自动划掉规则</div>
                </div>
                <button
                  className="row-action-btn strong"
                  type="button"
                  onClick={handleExportSkill}
                >
                  导出 Skill
                </button>
              </div>
            </>
          )}

          {nav === 'general' && (
            <>
              <div className="setting-row">
                <div>
                  <div className="setting-label">全局呼出快捷键</div>
                  <div className="setting-desc">任意窗口按下即可秒呼托盘面板并聚焦输入</div>
                </div>
                <button
                  className={`hotkey-btn ${recordingHotkey ? 'recording' : ''}`}
                  type="button"
                  onClick={() => setRecordingHotkey((v) => !v)}
                >
                  {recordingHotkey ? '请按下组合键…' : settings.hotkey}
                </button>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-label">外观主题</div>
                  <div className="setting-desc">跟随 Windows 浅色 / 深色模式自动切换</div>
                </div>
                <div className="seg-ctrl">
                  {(
                    [
                      ['system', '跟随系统'],
                      ['light', '浅色'],
                      ['dark', '深色'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      className={`seg-btn ${settings.theme === val ? 'active' : ''}`}
                      type="button"
                      onClick={() => patchSettings({ theme: val })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-label">任务栏嵌入式待办条</div>
                  <div className="setting-desc">
                    紧贴系统托盘左侧透明常显当前首要待办与 AI 划掉反馈
                  </div>
                </div>
                <input
                  className="switch"
                  type="checkbox"
                  checked={settings.taskbarStripEnabled}
                  aria-label="开启任务栏嵌入式待办条"
                  onChange={(e) =>
                    patchSettings({ taskbarStripEnabled: e.target.checked })
                  }
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-label">AI 自动变更提示条</div>
                  <div className="setting-desc">面板收起时右下角弹出 3 秒无焦点反馈卡片</div>
                </div>
                <input
                  className="switch"
                  type="checkbox"
                  checked={!settings.muted}
                  aria-label="开启通知提示条"
                  onChange={(e) => patchSettings({ muted: !e.target.checked })}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-label">开机自动启动</div>
                  <div className="setting-desc">静默常驻系统托盘，不弹出向导窗口</div>
                </div>
                <input
                  className="switch"
                  type="checkbox"
                  checked={settings.autoStart}
                  aria-label="开机自动启动"
                  onChange={(e) => patchSettings({ autoStart: e.target.checked })}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-label">启动时自动检查 GitHub 更新</div>
                  <div className="setting-desc">
                    自动检测 GitHub Releases 新版本，支持一键下载并无感覆盖升级
                  </div>
                </div>
                <input
                  className="switch"
                  type="checkbox"
                  checked={settings.autoCheckUpdates}
                  aria-label="启动时自动检查更新"
                  onChange={(e) => patchSettings({ autoCheckUpdates: e.target.checked })}
                />
              </div>
            </>
          )}

          {nav === 'data' && (
            <>
              <div className="setting-row">
                <div>
                  <div className="setting-label">本地数据目录</div>
                  <div className="setting-desc" title={dataInfo?.dbPath || ''}>
                    本地 SQLite WAL 数据库（支持多 AI 会话并发读写）
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    className="row-action-btn"
                    type="button"
                    onClick={() => api.openDataDir().catch(() => {})}
                  >
                    打开目录
                  </button>
                  <button
                    className="row-action-btn strong"
                    type="button"
                    onClick={handleMigrateDataDir}
                  >
                    迁移目录
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-label">导出待办记录</div>
                  <div className="setting-desc">导出全部未完成与已完结条目（含 AI 完结说明）</div>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    className="row-action-btn strong"
                    type="button"
                    onClick={() => handleExportTodos('markdown')}
                  >
                    导出 Markdown
                  </button>
                  <button
                    className="row-action-btn"
                    type="button"
                    onClick={() => handleExportTodos('json')}
                  >
                    导出 JSON
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-label">外部配置备份目录</div>
                  <div className="setting-desc" title={dataInfo?.backupsDir || ''}>
                    每次写入外部 AI 工具配置前自动保存历史备份
                  </div>
                </div>
                <button
                  className="row-action-btn"
                  type="button"
                  onClick={() => api.openBackupsDir().catch(() => {})}
                >
                  打开备份
                </button>
              </div>
            </>
          )}
        </div>

        <footer className="ss-footer">
          <span title={dataInfo?.mcpExePath || ''}>Windows · 单用户免管理员安装</span>
          <span className="ss-footer-status">
            <span className="dot" />
            <span>{footerMsg}</span>
          </span>
        </footer>
      </main>
    </div>
  );
}
