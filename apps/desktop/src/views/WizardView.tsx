import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { api } from '../api';
import { clientGuide, t3SetupPrompt, VERIFY_PROMPT } from './clientGuides';
import { CATEGORIES, CATEGORY_LABELS, clientCatalog, productKey } from './clientCatalog';
import type { CategoryFilter, ClientRow } from './clientCatalog';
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
  IconSearch,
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
type ManualGuideTarget = 'client' | 'generic' | 'skill';
const SCAN_HINT = '写入前自动备份原配置 · 打开开关即接入';

const MONO_DARK_ICONS = new Set(['cursor', 'openai', 'kimi', 'opencode', 'cline']);
const FRAMED_DARK_ICONS = new Set(['t3code', 'pi', 'kilocode']);

function compactPath(full: string | undefined): string {
  if (!full) return '本地 SQLite 目录';
  const normalized = full.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 3) return full;
  return `…/${parts.slice(-2).join('/')}`;
}

function formatDisplayPath(full: string): string {
  const appDataMatch = full.match(/^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Roaming\\(.+)$/i);
  if (appDataMatch) {
    return `%AppData%\\${appDataMatch[1]}`;
  }
  const localAppDataMatch = full.match(/^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Local\\(.+)$/i);
  if (localAppDataMatch) {
    return `%LocalAppData%\\${localAppDataMatch[1]}`;
  }
  const homeMatch = full.match(/^[A-Za-z]:\\Users\\[^\\]+\\(.+)$/i);
  if (homeMatch) {
    return `~/${homeMatch[1].replace(/\\/g, '/')}`;
  }
  return full;
}

export function WizardView() {
  const [nav, setNav] = useState<NavKey>('clients');
  const [clientsTab, setClientsTab] = useState<ClientsTab>('scan');
  const [guideTarget, setGuideTarget] = useState<ManualGuideTarget>('client');
  const [guideKey, setGuideKey] = useState('t3code');
  const [clients, setClients] = useState<DetectedClient[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [justToggledIds, setJustToggledIds] = useState<Set<string>>(() => new Set());
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [missingOpen, setMissingOpen] = useState(false);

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
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [footerMsg, setFooterMsg] = useState(SCAN_HINT);
  const [footerIsError, setFooterIsError] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const toggleTimersRef = useRef<Record<string, number>>({});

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

  useEffect(() => {
    return () => {
      Object.values(toggleTimersRef.current).forEach((t) => window.clearTimeout(t));
    };
  }, []);

  const markJustToggled = useCallback((ids: string[]) => {
    setJustToggledIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
    for (const id of ids) {
      if (toggleTimersRef.current[id]) {
        window.clearTimeout(toggleTimersRef.current[id]);
      }
      toggleTimersRef.current[id] = window.setTimeout(() => {
        setJustToggledIds((cur) => {
          if (!cur.has(id)) return cur;
          const next = new Set(cur);
          next.delete(id);
          return next;
        });
        delete toggleTimersRef.current[id];
      }, 9000);
    }
  }, []);

  const scan = useCallback(
    async (quiet = false) => {
      setScanning(true);
      if (!quiet) setStatus('正在扫描本机 AI 工具…');
      try {
        const list = await api.scanAiClients();
        setClients(list);
        if (!quiet) {
          setStatus(SCAN_HINT);
        }
      } catch (e) {
        setStatus(`扫描失败：${String(e)}`, true);
      } finally {
        setScanning(false);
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

  const autoClients = clients.filter((c) => c.installed && c.status !== 'manual');
  const connectedClients = autoClients.filter((c) => c.connected);
  const normalizedQuery = searchQuery.trim();
  const {
    counts: categoryCounts,
    connected: filteredConnected,
    ready: filteredReady,
    manual: filteredManual,
    missing: filteredMissing,
    batch: batchTargets,
  } = useMemo(() => clientCatalog(clients, categoryFilter, normalizedQuery),
    [clients, categoryFilter, normalizedQuery]);

  const visibleAutoList = useMemo(
    () => [...filteredConnected, ...filteredReady],
    [filteredConnected, filteredReady],
  );

  const handleToggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleClient = useCallback(
    async (c: DetectedClient, removeOnly = false) => {
      if (busyIds.has(c.id) || batchBusy) return;
      setBusyIds((prev) => new Set(prev).add(c.id));
      try {
        if (c.connected || removeOnly) {
          const res = await api.unregisterAiClient(c.id);
          await scan(true);
          setJustToggledIds((prev) => {
            if (!prev.has(c.id)) return prev;
            const next = new Set(prev);
            next.delete(c.id);
            return next;
          });
          setStatus(`${res.message}（已备份原配置）`);
        } else {
          const res = await api.registerAiClient(c.id);
          await scan(true);
          markJustToggled([c.id]);
          setStatus(`${res.message}（已备份原配置），重启或新开会话生效`);
        }
      } catch (e) {
        setStatus(String(e), true);
      } finally {
        setBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(c.id);
          return next;
        });
      }
    },
    [busyIds, batchBusy, scan, markJustToggled, setStatus],
  );

  const handleConnectAll = useCallback(async () => {
    if (batchTargets.length === 0 || batchBusy || busyIds.size) return;
    setBatchBusy(true);
    try {
      const results = await api.registerAiClientsBatch(batchTargets.map((c) => c.id));
      const okIds = results.filter((r) => r.ok).map((r) => r.clientId);
      const failCount = results.length - okIds.length;
      await scan(true);
      if (okIds.length > 0) {
        markJustToggled(okIds);
      }
      setStatus(
        failCount > 0
          ? `已接入 ${okIds.length} 个工具，${failCount} 个写入失败`
          : `已一键接入 ${okIds.length} 个工具并自动备份，重启客户端生效`,
        failCount > 0,
      );
    } catch (e) {
      setStatus(String(e), true);
    } finally {
      setBatchBusy(false);
    }
  }, [batchTargets, batchBusy, busyIds, scan, markJustToggled, setStatus]);

  const handleOpenConfigDir = useCallback(
    async (c: DetectedClient) => {
      try {
        await api.openClientConfigDir(c.id);
      } catch (e) {
        setStatus(String(e), true);
      }
    },
    [setStatus],
  );

  // Keyboard shortcuts: Hotkey capture, F5 rescan, / search, ↑/↓/Space/Enter row nav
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

      if (nav !== 'clients') return;

      if (e.key === 'F5') {
        e.preventDefault();
        scan(false);
        return;
      }

      if (clientsTab !== 'scan') return;

      const target = e.target as HTMLElement | null;
      const inInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.tagName === 'SUMMARY';

      if (e.key === '/' && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === 'Escape') {
        if (target === searchInputRef.current) {
          if (searchQuery) {
            setSearchQuery('');
          } else {
            searchInputRef.current?.blur();
          }
          return;
        }
        if (focusedId) {
          setFocusedId(null);
        }
        return;
      }

      if (inInput) {
        if (target === searchInputRef.current && e.key === 'ArrowDown' && visibleAutoList.length > 0) {
          e.preventDefault();
          searchInputRef.current?.blur();
          setFocusedId(visibleAutoList[0].id);
        }
        return;
      }

      if (visibleAutoList.length === 0) return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = focusedId ? visibleAutoList.findIndex((c) => c.id === focusedId) : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? curIdx < 0
              ? 0
              : Math.min(curIdx + 1, visibleAutoList.length - 1)
            : curIdx <= 0
              ? 0
              : curIdx - 1;
        setFocusedId(visibleAutoList[nextIdx].id);
        return;
      }

      if (focusedId && e.key === ' ') {
        const hit = visibleAutoList.find((c) => c.id === focusedId);
        if (hit) {
          e.preventDefault();
          handleToggleClient(hit);
        }
        return;
      }

      if (focusedId && e.key === 'Enter') {
        const hit = visibleAutoList.find((c) => c.id === focusedId);
        if (hit) {
          e.preventDefault();
          handleToggleExpand(hit.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    recordingHotkey,
    settings,
    scan,
    nav,
    clientsTab,
    searchQuery,
    focusedId,
    visibleAutoList,
    handleToggleClient,
    handleToggleExpand,
    setStatus,
  ]);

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

  const openGuide = (id: string) => {
    setGuideTarget('client');
    setGuideKey(id);
    setClientsTab('manual');
  };

  const [guideClientId, guideCategory] = guideKey.split(':');
  const selectedClient = clients.find((c) => c.id === guideClientId);
  const guideProduct = selectedClient?.products.find((p) => p.category === guideCategory)
    ?? selectedClient?.products.find((p) => p.detected)
    ?? selectedClient?.products[0];
  const guideName = guideProduct?.name ?? selectedClient?.name;
  const generic = guideTarget === 'generic';
  const guide = generic
    ? {
        open: '仅适用于支持本地命令及 mcpServers 格式的客户端',
        verify: '保存后重启客户端，在支持工具调用的对话中验证',
        save: '合并下方 JSON，保留其他服务器和配置',
      }
    : selectedClient && clientGuide(selectedClient, guideProduct?.category);
  const snippet = generic ? manualJson : selectedClient?.mcpSnippet;
  const snippetFormat = !generic && guideClientId === 'codex' ? 'TOML' : 'JSON';
  const setupRequest = t3SetupPrompt(dataInfo?.mcpExePath || '');

  const copyButton = (value: string | null | undefined, key: string, label: string, primary = false) => (
    <button
      type="button"
      className={primary ? 'btn btn-brand btn-sm' : 'btn btn-sm'}
      disabled={!value}
      onClick={() => value && copyText(value, key, '已' + label)}
    >
      {copiedKey === key ? <IconCheck size={11} /> : <IconCopy size={11} />}
      {copiedKey === key ? '已复制' : label}
    </button>
  );

  const verifyPrompt = (
    <div className="prompt-bar">
      <span className="prompt-text">{VERIFY_PROMPT}</span>
      {copyButton(VERIFY_PROMPT, 'verify', '复制话术')}
    </div>
  );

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

  const renderAutoRow = (c: ClientRow) => {
    const isExpanded = expandedIds.has(c.id);
    const isFocused = focusedId === c.id;
    const isRowBusy = busyIds.has(c.id) || batchBusy;
    const isJustToggled = justToggledIds.has(c.id);
    const cfgList = c.configPaths.length > 0 ? c.configPaths : c.configPath ? [c.configPath] : [];
    const skillList = c.skillPaths.length > 0 ? c.skillPaths : c.skillPath ? [c.skillPath] : [];

    return (
      <div
        key={c.id}
        className={`client-item ${isExpanded ? 'is-expanded' : ''} ${isFocused ? 'is-focused' : ''}`}
      >
        <div
          className="client-item-row"
          onClick={() => {
            setFocusedId(null);
            handleToggleExpand(c.id);
          }}
        >
          <div className="client-item-left">
            <img
              className="client-logo"
              data-mono-dark={MONO_DARK_ICONS.has(c.iconKey) ? 'true' : undefined}
              data-framed-dark={FRAMED_DARK_ICONS.has(c.iconKey) ? 'true' : undefined}
              src={`/assets/third-party/${c.iconKey}.svg`}
              alt=""
            />
            <span className="client-name">{c.name}</span>
            {c.hint && <span className="client-hint-inline" title={c.hint}>{c.hint}</span>}
          </div>

          <div className="client-item-right">
            {isJustToggled && c.connected ? (
              <span className="client-meta-text is-live">已写入 · 重启生效</span>
            ) : c.status === 'error' ? (
              <span className="client-meta-text is-err">配置异常</span>
            ) : c.status === 'update_needed' ? (
              <button
                className="client-fix-btn"
                type="button"
                disabled={isRowBusy}
                onClick={(e) => {
                  e.stopPropagation();
                  handleToggleClient(c);
                }}
              >
                {c.statusDetail || '待同步'}
              </button>
            ) : c.connected && skillList.length > 0 ? (
              <span className="client-meta-text">MCP + Skill</span>
            ) : null}

            <span className="client-row-chev" aria-hidden="true">
              <IconChevronRight size={12} />
            </span>

            <span
              className="client-switch-wrap"
              onClick={(e) => e.stopPropagation()}
            >
              <input
                className="linear-switch"
                type="checkbox"
                role="switch"
                {...({ switch: '' } as Record<string, string>)}
                checked={c.connected}
                disabled={isRowBusy}
                aria-label={`${c.connected ? '断开' : '接入'} ${c.name}`}
                onChange={() => handleToggleClient(c)}
              />
            </span>
          </div>
        </div>

        {isExpanded && (
          <div className="client-inspector">
            <div className="insp-line">
              <span className="insp-key">接入</span>
              <button className="insp-link" type="button" onClick={() => openGuide(c.guideKey)}>
                查看 {c.name} 配置引导
              </button>
            </div>
            {cfgList.map((p, idx) => (
              <div className="insp-line" key={p}>
                <span className="insp-key">{idx === 0 ? '配置' : ''}</span>
                <span className="insp-path" title={p}>
                  {formatDisplayPath(p)}
                </span>
                {idx === 0 && (
                  <span className="insp-actions">
                    <button
                      className="insp-link"
                      type="button"
                      onClick={() => copyText(p, `cfg-${c.id}`, `已复制 ${c.name} 配置路径`)}
                    >
                      {copiedKey === `cfg-${c.id}` ? '已复制' : '复制'}
                    </button>
                    <button
                      className="insp-link"
                      type="button"
                      onClick={() => handleOpenConfigDir(c)}
                    >
                      打开目录
                    </button>
                  </span>
                )}
              </div>
            ))}

            {skillList.length > 0 ? (
              skillList.map((s, idx) => (
                <div className="insp-line" key={s}>
                  <span className="insp-key">{idx === 0 ? 'Skill' : ''}</span>
                  <span className="insp-path" title={s}>
                    {formatDisplayPath(s)}
                  </span>
                  {idx === 0 && (
                    <span className="insp-note">
                      {c.connected ? '已自动同步' : '开启时自动写入'}
                    </span>
                  )}
                </div>
              ))
            ) : (
              <div className="insp-line">
                <span className="insp-key">Skill</span>
                <span className="insp-note">仅需 MCP 配置，无需额外 Skill</span>
              </div>
            )}

            {c.status === 'error' && c.statusDetail && (
              <div className="insp-line">
                <span className="insp-key">异常</span>
                <span className="insp-err">{c.statusDetail}</span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const hasAnyVisibleResult =
    filteredConnected.length > 0 ||
    filteredReady.length > 0 ||
    filteredManual.length > 0 ||
    filteredMissing.length > 0;

  return (
    <div className="prefs-shell" role="dialog" aria-label="EasyTodo 设置中心">
      <aside className="prefs-rail">
        <div className="prefs-brand" data-tauri-drag-region>
          <span className="rail-ico-slot">
            <BrandMark size={18} />
          </span>
          <span className="prefs-brand-name">EasyTodo</span>
          <span className="prefs-ver">{dataInfo?.appVersion}</span>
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
                  本机工具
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

        <div
          className={`prefs-content ${nav === 'clients' && clientsTab === 'scan' ? 'is-split' : 'linear-scroll'}`}
        >
          {nav === 'clients' && clientsTab === 'scan' && (
            <>
              <div className="clients-head-bar">
                <div className="clients-search-row">
                  <div className="clients-search-wrap">
                    <IconSearch size={13} className="clients-search-ico" />
                    <input
                      ref={searchInputRef}
                      className="clients-search-input"
                      type="text"
                      value={searchQuery}
                      placeholder="搜索工具，如 Pi、Claude、Trae、Kilo…"
                      aria-label="搜索 AI 工具"
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                    {searchQuery ? (
                      <button
                        className="clients-search-clear"
                        type="button"
                        aria-label="清空搜索"
                        onClick={() => setSearchQuery('')}
                      >
                        <IconClose size={11} />
                      </button>
                    ) : (
                      <span className="clients-search-kbd" aria-hidden="true">
                        /
                      </span>
                    )}
                  </div>

                  {batchTargets.length > 0 && (
                    <button
                      className="clients-batch-btn"
                      type="button"
                      disabled={batchBusy || busyIds.size > 0}
                      onClick={handleConnectAll}
                    >
                      <span>{batchBusy ? '写入中…' : categoryFilter === 'all' && !normalizedQuery ? '全部开启' : '开启当前项'}</span>
                      {!batchBusy && <span className="cnt">{batchTargets.length}</span>}
                    </button>
                  )}

                  <button
                    className={`clients-refresh-btn ${scanning ? 'is-spinning' : ''}`}
                    type="button"
                    disabled={scanning || batchBusy}
                    title="重新扫描 (F5)"
                    aria-label="重新扫描"
                    onClick={() => scan(false)}
                  >
                    <IconRefresh size={13} />
                  </button>
                </div>

                {clients.length > 0 && (
                  <div className="clients-chips" role="tablist" aria-label="按类别筛选">
                    <button
                      className={`clients-chip ${categoryFilter === 'all' ? 'active' : ''}`}
                      type="button"
                      role="tab"
                      aria-selected={categoryFilter === 'all'}
                      onClick={() => setCategoryFilter('all')}
                    >
                      <span>全部</span>
                      <span className="cnt">{categoryCounts.all}</span>
                    </button>
                    {CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          className={`clients-chip ${categoryFilter === cat ? 'active' : ''}`}
                          type="button"
                          role="tab"
                          aria-selected={categoryFilter === cat}
                          onClick={() => setCategoryFilter(cat)}
                        >
                          <span>{CATEGORY_LABELS[cat]}</span>
                          <span className="cnt">{categoryCounts[cat]}</span>
                        </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="clients-scroll linear-scroll scroll-hints">
                <div className="clients-body">
                  {!hasAnyVisibleResult ? (
                    <div className="empty-state">
                      {normalizedQuery
                        ? `未找到匹配 “${searchQuery}” 的工具，可切换至「手动引导」使用标准 MCP 配置`
                        : '未检测到本机 AI 客户端，可切换至「手动引导」'}
                    </div>
                  ) : (
                    <>
                      {filteredConnected.length > 0 && (
                        <section className="clients-section" aria-label="已接入工具">
                          <div className="clients-section-head">
                            <span className="status-dot brand" />
                            <span>已接入</span>
                            <span className="clients-section-num">{filteredConnected.length}</span>
                          </div>
                          <div className="clients-card">
                            {filteredConnected.map(renderAutoRow)}
                          </div>
                        </section>
                      )}

                      {filteredReady.length > 0 && (
                        <section className="clients-section" aria-label="可一键接入工具">
                          <div className="clients-section-head">
                            <span>可一键接入</span>
                            <span className="clients-section-num">{filteredReady.length}</span>
                          </div>
                          <div className="clients-card">
                            {filteredReady.map(renderAutoRow)}
                          </div>
                        </section>
                      )}

                      {filteredManual.length > 0 && (
                        <section className="clients-section" aria-label="应用内添加工具">
                          <div className="clients-section-head">
                            <span>应用内添加</span>
                            <span className="clients-section-num">{filteredManual.length}</span>
                          </div>
                          <div className="clients-card">
                            {filteredManual.map((c) => (
                              <div className="manual-row" key={c.id} title={c.tooltip}>
                                <div className="manual-row-left">
                                  <img
                                    className="client-logo"
                                    data-mono-dark={
                                      MONO_DARK_ICONS.has(c.iconKey) ? 'true' : undefined
                                    }
                                    data-framed-dark={
                                      FRAMED_DARK_ICONS.has(c.iconKey) ? 'true' : undefined
                                    }
                                    src={`/assets/third-party/${c.iconKey}.svg`}
                                    alt=""
                                  />
                                  <span className="client-name">{c.name}</span>
                                  <span className="client-hint-inline">
                                    {c.statusDetail || '在客户端内添加'}
                                  </span>
                                </div>
                                <button
                                  className="btn btn-sm"
                                  type="button"
                                  onClick={() => openGuide(c.guideKey)}
                                >
                                  配置引导
                                  <IconArrowRight size={11} />
                                </button>
                              </div>
                            ))}
                          </div>
                        </section>
                      )}
                    </>
                  )}

                  {filteredMissing.length > 0 && (
                    <details
                      className="missing-disclosure"
                      open={normalizedQuery.length > 0 || categoryCounts[categoryFilter] === 0 || missingOpen}
                      onToggle={(e) => {
                        if (!normalizedQuery && categoryCounts[categoryFilter] > 0) {
                          setMissingOpen(e.currentTarget.open);
                        }
                      }}
                    >
                      <summary>
                        <span>
                          其他支持工具 · 未检测到 ({filteredMissing.length})
                        </span>
                      </summary>
                      <div className="missing-grid">
                        {filteredMissing.map((c) => (
                          <button
                            key={c.id}
                            className="missing-pill"
                            type="button"
                            title={`${c.name}（未检测到此产品，点击查看手动配置）`}
                            onClick={() => openGuide(c.guideKey)}
                          >
                            <img
                              data-mono-dark={MONO_DARK_ICONS.has(c.iconKey) ? 'true' : undefined}
                              data-framed-dark={FRAMED_DARK_ICONS.has(c.iconKey) ? 'true' : undefined}
                              src={`/assets/third-party/${c.iconKey}.svg`}
                              alt=""
                            />
                            <span>{c.name}</span>
                          </button>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </div>
            </>
          )}

          {nav === 'clients' && clientsTab === 'manual' && (
            <div className="guide-wrap">
              <div className="guide-switcher" role="group" aria-label="选择手动接入方式">
                <div className={`guide-pill guide-client ${guideTarget === 'client' ? 'active' : ''}`}>
                  <button type="button" aria-pressed={guideTarget === 'client'} onClick={() => setGuideTarget('client')}>
                    <img
                      src={`/assets/third-party/${selectedClient?.iconKey || 't3code'}.svg`}
                      data-framed-dark={FRAMED_DARK_ICONS.has(selectedClient?.iconKey || 't3code') || undefined}
                      data-mono-dark={MONO_DARK_ICONS.has(selectedClient?.iconKey || '') || undefined}
                      alt=""
                    />
                    <span>{guideName || 'T3 Code'}</span>
                  </button>
                  <label>
                    <IconChevronRight size={12} />
                    <select
                      aria-label="切换客户端引导"
                      value={selectedClient ? productKey(selectedClient, guideProduct) : ''}
                      onChange={(e) => openGuide(e.target.value)}
                      onClick={() => setGuideTarget('client')}
                    >
                      {CATEGORIES.map((category) => (
                        <optgroup key={category} label={CATEGORY_LABELS[category]}>
                          {clients.map((client) => {
                            const p = client.products.find((item) => item.category === category);
                            return p && <option key={client.id} value={productKey(client, p)}>{p.name}</option>;
                          })}
                        </optgroup>
                      ))}
                    </select>
                  </label>
                </div>
                <button
                  className={`guide-pill ${generic ? 'active' : ''}`}
                  type="button"
                  aria-pressed={generic}
                  onClick={() => setGuideTarget('generic')}
                >
                  <IconTerminal size={13} />
                  <span>通用 MCP（JSON）</span>
                </button>
                <button
                  className={`guide-pill ${guideTarget === 'skill' ? 'active' : ''}`}
                  type="button"
                  aria-pressed={guideTarget === 'skill'}
                  onClick={() => setGuideTarget('skill')}
                >
                  <IconBook size={13} />
                  <span>配套 Skill</span>
                </button>
              </div>

              {guideTarget === 'client' && guideClientId === 't3code' && (
                <>
                  <div className="guide-shortcut-tip">
                    T3 Code 是多智能体桌面应用，可接入 Codex、Claude Code 等智能体。请选择运行 EasyTodo 的本机环境，用实际要用的智能体验证。
                  </div>
                  <div className="guide-steps">
                    <div className="guide-step">
                      <span className="step-num">1</span>
                      <div className="step-body">
                        <div className="step-title">先在 T3 Code 中查询一次，能调用工具就已接入</div>
                        {verifyPrompt}
                      </div>
                    </div>
                    <div className="guide-step">
                      <span className="step-num">2</span>
                      <div className="step-body">
                        <div className="step-title">若工具不可用，复制接入请求发给本机智能体</div>
                        <div className="kv-card">
                          <div className="kv-row">
                            <span className="kv-key">环境级 MCP</span>
                            <span className="kv-val">easytodo · stdio · 无参数</span>
                            {copyButton(setupRequest, 't3-add', '复制接入请求', true)}
                          </div>
                          <div className="kv-row">
                            <span className="kv-key">本机命令</span>
                            <span className="kv-val" title={dataInfo?.mcpExePath}>{dataInfo?.mcpExePath || '读取中…'}</span>
                            {copyButton(dataInfo?.mcpExePath, 't3-path', '复制路径')}
                          </div>
                        </div>
                        <details className="step-desc guide-preview">
                          <summary>查看接入请求</summary>
                          {setupRequest || '等待获取本机 MCP 路径'}
                        </details>
                        <div className="step-desc">
                          若当前版本不支持管理 MCP，在「本机工具」中接入实际使用的智能体，例如 Codex 或 Claude Code。确认 T3 使用同一份本机配置。
                        </div>
                      </div>
                    </div>
                    <div className="guide-step">
                      <span className="step-num">3</span>
                      <div className="step-body">
                        <div className="step-title">用同一智能体新开会话，重复第 1 步</div>
                        <div className="step-desc">
                          项目可单独禁用服务。切换智能体后需重新验证，Pi 等智能体需单独配置。
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {guideTarget !== 'skill' && guide && (
                <div className="guide-steps">
                  <div className="guide-step">
                    <span className="step-num">1</span>
                    <div className="step-body">
                      <div className="step-title">{guide.open}</div>
                      {!generic && selectedClient && selectedClient.products.length > 1 && (
                        <div className="step-desc">
                          {selectedClient.id === 'trae'
                            ? '一键接入会同步下方所有路径。手动接入时，可只修改目标版本。'
                            : selectedClient.products.map((p) => p.name).join('、') + ' 共用此用户配置。'}
                        </div>
                      )}
                      {!generic && selectedClient?.id === 'comate' && selectedClient.configPath && (
                        <div className="prompt-bar">
                          <span className="prompt-text" title={selectedClient.configPath}>
                            旧版用户级配置 · {formatDisplayPath(selectedClient.configPath)}
                          </span>
                          <button
                            className="btn btn-sm"
                            type="button"
                            disabled={busyIds.has('comate') || batchBusy}
                            onClick={() => handleToggleClient(selectedClient, true)}
                          >
                            备份并移除旧项
                          </button>
                        </div>
                      )}
                      {!generic && selectedClient?.id !== 'comate' && selectedClient?.configPaths.map((path) => (
                        <div className="prompt-bar" key={path}>
                          <span className="prompt-text" title={path}>{formatDisplayPath(path)}</span>
                          {copyButton(path, path, '复制路径')}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="guide-step">
                    <span className="step-num">2</span>
                    <div className="step-body">
                      <div className="step-title">{guide.save || '合并下方 JSON，保留其他服务器和配置'}</div>
                      <div className="code-card">
                        <div className="code-card-head">
                          <span>{generic ? 'mcpServers' : guideName} · stdio</span>
                          {copyButton(snippet, generic ? 'generic' : guideClientId, '复制 ' + snippetFormat, true)}
                        </div>
                        <pre>{snippet || '正在读取配置…'}</pre>
                      </div>
                    </div>
                  </div>
                  <div className="guide-step">
                    <span className="step-num">3</span>
                    <div className="step-body">
                      <div className="step-title">{guide.verify}</div>
                      {verifyPrompt}
                    </div>
                  </div>
                </div>
              )}

              {guideTarget === 'skill' && (
                <div className="skill-card">
                  <div>
                    <div className="setting-label">EasyTodo 配套行为规范（可选增强）</div>
                    <div className="step-desc" style={{ marginTop: 4 }}>
                      MCP 负责读写待办。支持 Skill 的智能体可读取这份协作说明。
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
                    在「本机工具」中展开客户端可查看 Skill 安装路径。通过 T3 Code 添加环境级 MCP 时，请按实际智能体的要求单独安装 Skill。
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
                  {...({ switch: '' } as Record<string, string>)}
                  checked={settings.autoStart}
                  aria-label="开机自动启动"
                  onChange={(e) => patchSettings({ autoStart: e.target.checked })}
                />
              </div>

              <div className="setting-group-head">交互与提醒</div>
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">任务栏待办条</div>
                  <div className="setting-desc">Win10 经典任务栏预留宽度，Win11 空间不足时缩窄或收起</div>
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
                    {...({ switch: '' } as Record<string, string>)}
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
                  {...({ switch: '' } as Record<string, string>)}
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
                  {...({ switch: '' } as Record<string, string>)}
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
            <span>
              {nav === 'clients' && clientsTab === 'manual' && footerMsg === SCAN_HINT
                ? '手动引导不会写入配置 · 修改前请先备份'
                : footerMsg}
            </span>
          </span>
          {nav === 'clients' && clientsTab === 'scan' && (
            <span className="prefs-footer-kbd">Space 开关 · Enter 详情</span>
          )}
        </footer>
      </main>
    </div>
  );
}
