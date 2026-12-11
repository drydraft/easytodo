#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod win32_taskbar;

use easytodo_core::integrators::{
    register_client, scan_clients, standard_mcp_json_snippet, unregister_client,
};
use easytodo_core::ipc::{default_pipe_name, start_server, IpcServerHandle};
use easytodo_core::paths::{
    backups_dir, data_dir, load_settings, migrate_data_dir, resolve_mcp_exe_path, save_settings,
};
use easytodo_core::updater::{
    check_for_updates as core_check_for_updates, download_update_installer,
    launch_update_installer, UpdateInfo, UpdateProgress,
};
use easytodo_core::{
    ActorKind, AppSettings, ClientOperationResult, DetectedClient, IpcEvent, NewTodoInput, Todo,
    TodoSnapshot, TodoStore, UpdateTodoInput, EMBEDDED_SKILL_MD,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const TRAY_NORMAL_PNG: &[u8] = include_bytes!("../icons/tray-normal.png");
const TRAY_UNREAD_PNG: &[u8] = include_bytes!("../icons/tray-unread.png");
const TRAY_DARK_NORMAL_PNG: &[u8] = include_bytes!("../icons/tray-dark-normal.png");
const TRAY_DARK_UNREAD_PNG: &[u8] = include_bytes!("../icons/tray-dark-unread.png");

const POPOVER_W: f64 = 380.0;
const POPOVER_H: f64 = 540.0;
const TOAST_W: f64 = 336.0;
const TOAST_H: f64 = 116.0;

struct AppState {
    store: Mutex<TodoStore>,
    settings: Mutex<AppSettings>,
    active_focus_key: Mutex<Option<String>>,
    last_popover_blur: Mutex<Option<Instant>>,
    latest_update: Mutex<Option<UpdateInfo>>,
    updating: AtomicBool,
    taskbar_light: AtomicBool,
    unread_tray: AtomicBool,
    _ipc_handle: Mutex<Option<IpcServerHandle>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FocusPayload {
    id: String,
    is_done: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DataInfo {
    data_dir: String,
    db_path: String,
    backups_dir: String,
    mcp_exe_path: String,
    app_version: String,
}

fn hwnd_of(win: &WebviewWindow) -> Option<isize> {
    #[cfg(windows)]
    {
        win.hwnd().ok().map(|h| h.0 as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = win;
        None
    }
}

fn tray_image(light_taskbar: bool, unread: bool) -> Image<'static> {
    let bytes = match (light_taskbar, unread) {
        (true, false) => TRAY_NORMAL_PNG,
        (true, true) => TRAY_UNREAD_PNG,
        (false, false) => TRAY_DARK_NORMAL_PNG,
        (false, true) => TRAY_DARK_UNREAD_PNG,
    };
    Image::from_bytes(bytes).expect("valid embedded tray PNG")
}

fn refresh_tray_icon(app: &AppHandle) {
    let state = app.state::<AppState>();
    let light = state.taskbar_light.load(Ordering::SeqCst);
    let unread = state.unread_tray.load(Ordering::SeqCst);
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_icon(Some(tray_image(light, unread)));
    }
}

fn set_tray_unread(app: &AppHandle, unread: bool) {
    let state = app.state::<AppState>();
    state.unread_tray.store(unread, Ordering::SeqCst);
    refresh_tray_icon(app);
}

fn emit_todos_changed(app: &AppHandle) {
    let _ = app.emit("todos-changed", ());
}

fn show_popover(app: &AppHandle, focus_quick_input: bool) {
    if let Some(win) = app.get_webview_window("popover") {
        let scale = win.scale_factor().unwrap_or(1.0);
        if let Some(hwnd) = hwnd_of(&win) {
            win32_taskbar::apply_rounded_window(hwnd);
            win32_taskbar::position_popover_above_tray(hwnd, scale, POPOVER_W, POPOVER_H);
        }
        let _ = win.show();
        let _ = win.set_focus();
        set_tray_unread(app, false);
        if focus_quick_input {
            let _ = win.emit("popover-opened", ());
        }
    }
}

fn hide_popover_internal(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(mut key) = state.active_focus_key.lock() {
        *key = None;
    }
    if let Some(win) = app.get_webview_window("popover") {
        let _ = win.hide();
        let _ = win.emit("popover-clear-focus", ());
    }
}

fn toggle_popover_internal(app: &AppHandle) {
    let Some(win) = app.get_webview_window("popover") else {
        return;
    };
    let visible = win.is_visible().unwrap_or(false);
    if visible {
        hide_popover_internal(app);
        return;
    }
    // Debounce tray click immediately after blur-hide (within 220ms)
    let state = app.state::<AppState>();
    if let Ok(blur_guard) = state.last_popover_blur.lock() {
        if let Some(ts) = *blur_guard {
            if ts.elapsed() < Duration::from_millis(220) {
                return;
            }
        }
    }
    show_popover(app, true);
}

fn ensure_wizard_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("wizard") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return;
    }

    if let Ok(win) = WebviewWindowBuilder::new(
        app,
        "wizard",
        WebviewUrl::App("index.html?window=wizard".into()),
    )
    .title("EasyTodo 设置与 AI 工具接入")
    .inner_size(780.0, 520.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(true)
    .center()
    .visible(true)
    .build()
    {
        if let Some(hwnd) = hwnd_of(&win) {
            win32_taskbar::apply_rounded_window(hwnd);
        }
        let _ = win.set_focus();
    }
}

fn apply_taskbar_strip_visibility(app: &AppHandle, enabled: bool) {
    let Some(win) = app.get_webview_window("taskbar") else {
        return;
    };
    if enabled {
        let scale = win.scale_factor().unwrap_or(1.0);
        if let Some(hwnd) = hwnd_of(&win) {
            win32_taskbar::apply_non_activating_tool_window(hwnd);
            if let Some(geo) = win32_taskbar::position_taskbar_strip(hwnd, scale) {
                let state = app.state::<AppState>();
                state
                    .taskbar_light
                    .store(geo.taskbar_light, Ordering::SeqCst);
                let _ = win.emit("taskbar-theme", geo.taskbar_light);
                refresh_tray_icon(app);
            }
        }
        let _ = win.show();
    } else {
        let _ = win.hide();
    }
}

fn show_toast_for_event(app: &AppHandle, ev: &IpcEvent) {
    let muted = app
        .state::<AppState>()
        .settings
        .lock()
        .map(|s| s.muted)
        .unwrap_or(false);
    if muted {
        return;
    }
    if ev.event_type != "todo_completed"
        && ev.event_type != "todo_created"
        && ev.event_type != "app_update"
    {
        return;
    }
    if let Some(win) = app.get_webview_window("toast") {
        let scale = win.scale_factor().unwrap_or(1.0);
        if let Some(hwnd) = hwnd_of(&win) {
            win32_taskbar::apply_non_activating_tool_window(hwnd);
            win32_taskbar::position_toast_bottom_right(hwnd, scale, TOAST_W, TOAST_H);
        }
        let _ = win.emit("ai-toast", ev.clone());
        let _ = win.show();
    }
}

fn register_global_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let mgr = app.global_shortcut();
    let _ = mgr.unregister_all();
    let hk = hotkey.trim();
    if hk.is_empty() {
        return Ok(());
    }
    mgr.on_shortcut(hk, |app_handle, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            toggle_popover_internal(app_handle);
        }
    })
    .map_err(|e| format!("注册全局快捷键 {hk} 失败: {e}"))
}

// =========================================================
// Tauri Commands — Todos
// =========================================================

#[tauri::command]
fn get_snapshot(state: State<'_, AppState>) -> Result<TodoSnapshot, String> {
    state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .snapshot()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn add_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    title: String,
    project: Option<String>,
    note: Option<String>,
    pinned: Option<bool>,
) -> Result<Todo, String> {
    let res = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .add_todo(NewTodoInput {
            title,
            project,
            note,
            pinned: pinned.unwrap_or(false),
            created_by: ActorKind::Manual,
            created_source: Some("desktop".into()),
            allow_duplicate: true,
        })
        .map_err(|e| e.to_string())?;
    emit_todos_changed(&app);
    Ok(res.todo)
}

#[tauri::command]
fn update_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    title: Option<String>,
    project: Option<Option<String>>,
    note: Option<Option<String>>,
    pinned: Option<bool>,
) -> Result<Todo, String> {
    let todo = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .update_todo(UpdateTodoInput {
            id,
            title,
            project,
            note,
            pinned,
        })
        .map_err(|e| e.to_string())?;
    emit_todos_changed(&app);
    Ok(todo)
}

#[tauri::command]
fn complete_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    reason: Option<String>,
) -> Result<Todo, String> {
    let done = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .complete_todo(
            &id,
            ActorKind::Manual,
            reason.as_deref().unwrap_or("手动划掉"),
            Some("desktop".into()),
        )
        .map_err(|e| e.to_string())?;
    if let Ok(mut fk) = state.active_focus_key.lock() {
        if fk.as_deref() == Some(&format!("open:{id}")) {
            *fk = None;
        }
    }
    emit_todos_changed(&app);
    Ok(done)
}

#[tauri::command]
fn reopen_todo(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Todo, String> {
    let todo = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .reopen_todo(&id)
        .map_err(|e| e.to_string())?;
    if let Ok(mut fk) = state.active_focus_key.lock() {
        if fk.as_deref() == Some(&format!("done:{id}")) {
            *fk = None;
        }
    }
    emit_todos_changed(&app);
    Ok(todo)
}

#[tauri::command]
fn delete_todo(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let deleted = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .delete_todo(&id)
        .map_err(|e| e.to_string())?;
    if let Ok(mut fk) = state.active_focus_key.lock() {
        if fk.as_deref() == Some(&format!("open:{id}")) {
            *fk = None;
        }
    }
    emit_todos_changed(&app);
    Ok(deleted)
}

#[tauri::command]
fn clear_unread(app: AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    let n = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .clear_unread()
        .map_err(|e| e.to_string())?;
    set_tray_unread(&app, false);
    if n > 0 {
        emit_todos_changed(&app);
    }
    Ok(n)
}

#[tauri::command]
fn clear_history(app: AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    let n = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .clear_history()
        .map_err(|e| e.to_string())?;
    emit_todos_changed(&app);
    Ok(n)
}

// =========================================================
// Tauri Commands — Taskbar Strip Focus/Toggle State Machine
// =========================================================

/// Exact 5-rule interaction state machine driven by `active_focus_key`:
/// - Popover closed -> open & focus target (`active_focus_key = target_key`).
/// - Popover open & `active_focus_key == target_key` -> close popover (`active_focus_key = None`).
/// - Popover open & `active_focus_key != target_key` -> keep open, switch focus to target (`active_focus_key = target_key`).
#[tauri::command]
fn activate_taskbar_strip(
    app: AppHandle,
    state: State<'_, AppState>,
    target_key: Option<String>,
    target_id: Option<String>,
    is_done: bool,
) {
    let Some(pop) = app.get_webview_window("popover") else {
        return;
    };
    let is_open = pop.is_visible().unwrap_or(false);

    let Some(t_key) = target_key else {
        if is_open {
            hide_popover_internal(&app);
        } else {
            show_popover(&app, true);
        }
        return;
    };

    if is_open {
        let same_as_active = state
            .active_focus_key
            .lock()
            .map(|k| k.as_deref() == Some(t_key.as_str()))
            .unwrap_or(false);
        if same_as_active {
            hide_popover_internal(&app);
            return;
        }
    }

    if let Ok(mut k) = state.active_focus_key.lock() {
        *k = Some(t_key);
    }
    if !is_open {
        show_popover(&app, false);
    } else {
        let _ = pop.set_focus();
    }
    if let Some(id) = target_id {
        let _ = pop.emit("popover-focus-todo", FocusPayload { id, is_done });
    }
}

#[tauri::command]
fn focus_todo_from_toast(
    app: AppHandle,
    state: State<'_, AppState>,
    target_id: String,
    is_done: bool,
) {
    let key = format!("{}:{}", if is_done { "done" } else { "open" }, target_id);
    if let Ok(mut k) = state.active_focus_key.lock() {
        *k = Some(key);
    }
    show_popover(&app, false);
    if let Some(pop) = app.get_webview_window("popover") {
        let _ = pop.emit(
            "popover-focus-todo",
            FocusPayload {
                id: target_id,
                is_done,
            },
        );
    }
}

#[tauri::command]
fn sync_active_focus_key(state: State<'_, AppState>, key: Option<String>) {
    if let Ok(mut k) = state.active_focus_key.lock() {
        *k = key;
    }
}

#[tauri::command]
fn hide_popover(app: AppHandle) {
    hide_popover_internal(&app);
}

#[tauri::command]
fn hide_toast(app: AppHandle) {
    if let Some(win) = app.get_webview_window("toast") {
        let _ = win.hide();
    }
}

#[tauri::command]
fn get_taskbar_theme(state: State<'_, AppState>) -> bool {
    state.taskbar_light.load(Ordering::SeqCst)
}

#[tauri::command]
fn open_wizard(app: AppHandle) {
    hide_popover_internal(&app);
    ensure_wizard_window(&app);
}

#[tauri::command]
fn close_wizard(app: AppHandle, state: State<'_, AppState>) {
    if let Ok(mut s) = state.settings.lock() {
        if !s.onboarding_completed {
            s.onboarding_completed = true;
            let _ = save_settings(&s);
        }
    }
    if let Some(win) = app.get_webview_window("wizard") {
        let _ = win.close();
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

// =========================================================
// Tauri Commands — Settings, Data & AI Integrators
// =========================================================

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let prev = state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|e| e.to_string())?;

    if prev.hotkey != settings.hotkey {
        register_global_hotkey(&app, &settings.hotkey)?;
    }
    if prev.auto_start != settings.auto_start {
        let _ = win32_taskbar::set_autostart(settings.auto_start);
    }
    if prev.taskbar_strip_enabled != settings.taskbar_strip_enabled {
        apply_taskbar_strip_visibility(&app, settings.taskbar_strip_enabled);
    }

    save_settings(&settings).map_err(|e| e.to_string())?;
    if let Ok(mut guard) = state.settings.lock() {
        *guard = settings.clone();
    }
    let _ = app.emit("settings-changed", settings.clone());
    Ok(settings)
}

#[tauri::command]
fn get_data_info() -> DataInfo {
    DataInfo {
        data_dir: data_dir().to_string_lossy().to_string(),
        db_path: easytodo_core::paths::db_path()
            .to_string_lossy()
            .to_string(),
        backups_dir: backups_dir().to_string_lossy().to_string(),
        mcp_exe_path: resolve_mcp_exe_path().to_string_lossy().to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
fn open_data_dir() -> Result<(), String> {
    win32_taskbar::open_in_explorer(&data_dir())
}

#[tauri::command]
fn open_backups_dir() -> Result<(), String> {
    win32_taskbar::open_in_explorer(&backups_dir())
}

#[tauri::command]
fn migrate_data_directory(
    app: AppHandle,
    state: State<'_, AppState>,
    new_dir: String,
) -> Result<DataInfo, String> {
    let target = PathBuf::from(new_dir);
    migrate_data_dir(&target).map_err(|e| e.to_string())?;
    let next_store = TodoStore::open_default().map_err(|e| e.to_string())?;
    if let Ok(mut guard) = state.store.lock() {
        *guard = next_store;
    }
    emit_todos_changed(&app);
    Ok(get_data_info())
}

#[tauri::command]
fn export_todos(
    state: State<'_, AppState>,
    format: String,
    dest_path: String,
) -> Result<String, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let content = match format.as_str() {
        "json" => store.export_json().map_err(|e| e.to_string())?,
        _ => store.export_markdown().map_err(|e| e.to_string())?,
    };
    std::fs::write(&dest_path, content).map_err(|e| e.to_string())?;
    Ok(dest_path)
}

#[tauri::command]
fn export_skill(dest_path: String) -> Result<String, String> {
    std::fs::write(&dest_path, EMBEDDED_SKILL_MD).map_err(|e| e.to_string())?;
    Ok(dest_path)
}

#[tauri::command]
fn scan_ai_clients() -> Vec<DetectedClient> {
    scan_clients()
}

#[tauri::command]
fn register_ai_client(client_id: String) -> Result<ClientOperationResult, String> {
    register_client(&client_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn register_ai_clients_batch(client_ids: Vec<String>) -> Vec<ClientOperationResult> {
    client_ids
        .into_iter()
        .map(|id| match register_client(&id) {
            Ok(res) => res,
            Err(e) => ClientOperationResult {
                client_id: id,
                ok: false,
                message: e.to_string(),
                backup_paths: vec![],
            },
        })
        .collect()
}

#[tauri::command]
fn unregister_ai_client(client_id: String) -> Result<ClientOperationResult, String> {
    unregister_client(&client_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_manual_mcp_json() -> String {
    standard_mcp_json_snippet()
}

#[tauri::command]
fn get_cached_update(state: State<'_, AppState>) -> Option<UpdateInfo> {
    state.latest_update.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let info = tauri::async_runtime::spawn_blocking(move || core_check_for_updates(&current))
        .await
        .map_err(|e| format!("检查更新任务异常: {e}"))?
        .map_err(|e| e.to_string())?;

    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.latest_update.lock() {
        *guard = Some(info.clone());
    }
    if info.has_update {
        let _ = app.emit("update-available", info.clone());
    }
    Ok(info)
}

#[tauri::command]
async fn install_update_now(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.updating.swap(true, Ordering::SeqCst) {
        return Err("正在下载更新，请稍候".into());
    }

    let cached = state.latest_update.lock().ok().and_then(|g| g.clone());
    let app_for_dl = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf, String> {
        let info = match cached {
            Some(i) if i.has_update && i.download_url.is_some() => i,
            _ => core_check_for_updates(env!("CARGO_PKG_VERSION")).map_err(|e| e.to_string())?,
        };
        if !info.has_update {
            return Err("当前已是最新版本".into());
        }
        let installer_path = download_update_installer(&info, |prog: UpdateProgress| {
            let _ = app_for_dl.emit("update-progress", prog);
        })
        .map_err(|e| e.to_string())?;
        Ok(installer_path)
    })
    .await
    .map_err(|e| format!("更新线程异常: {e}"))?;

    let installer_path = match res {
        Ok(p) => p,
        Err(e) => {
            state.updating.store(false, Ordering::SeqCst);
            return Err(e);
        }
    };

    if let Err(e) = launch_update_installer(&installer_path) {
        state.updating.store(false, Ordering::SeqCst);
        return Err(format!("启动更新安装程序失败: {e}"));
    }

    // Give the installer process a brief moment to spawn, then exit cleanly so files unlock
    let app_exit = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(350));
        app_exit.exit(0);
    });
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let is_first_run_flag = args.iter().any(|a| a == "--first-run");
    let is_silent_flag = args.iter().any(|a| a == "--silent");

    let store = TodoStore::open_default().expect("failed to initialize EasyTodo database");
    let settings = load_settings();
    let initial_taskbar_light = win32_taskbar::is_taskbar_light();
    let initial_unread = store.snapshot().map(|s| s.unread_count > 0).unwrap_or(false);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|a| a == "--first-run") {
                ensure_wizard_window(app);
            } else {
                show_popover(app, true);
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            store: Mutex::new(store),
            settings: Mutex::new(settings.clone()),
            active_focus_key: Mutex::new(None),
            last_popover_blur: Mutex::new(None),
            latest_update: Mutex::new(None),
            updating: AtomicBool::new(false),
            taskbar_light: AtomicBool::new(initial_taskbar_light),
            unread_tray: AtomicBool::new(initial_unread),
            _ipc_handle: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            add_todo,
            update_todo,
            complete_todo,
            reopen_todo,
            delete_todo,
            clear_unread,
            clear_history,
            activate_taskbar_strip,
            focus_todo_from_toast,
            sync_active_focus_key,
            hide_popover,
            hide_toast,
            get_taskbar_theme,
            open_wizard,
            close_wizard,
            quit_app,
            get_settings,
            update_settings,
            get_data_info,
            open_data_dir,
            open_backups_dir,
            migrate_data_directory,
            export_todos,
            export_skill,
            scan_ai_clients,
            register_ai_client,
            register_ai_clients_batch,
            unregister_ai_client,
            get_manual_mcp_json,
            get_cached_update,
            check_for_updates,
            install_update_now,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();

            // 1. Setup system tray & menu
            let mi_toggle = MenuItem::with_id(app, "toggle", "呼出 / 收起面板", true, None::<&str>)?;
            let mi_strip = CheckMenuItem::with_id(
                app,
                "toggle_strip",
                "任务栏嵌入式待办条",
                true,
                settings.taskbar_strip_enabled,
                None::<&str>,
            )?;
            let mi_mute = CheckMenuItem::with_id(
                app,
                "toggle_mute",
                "静音后台通知提示",
                true,
                settings.muted,
                None::<&str>,
            )?;
            let mi_wizard =
                MenuItem::with_id(app, "wizard", "AI 工具接入与设置", true, None::<&str>)?;
            let mi_update = MenuItem::with_id(app, "check_update", "检查更新", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let mi_quit = MenuItem::with_id(app, "quit", "退出 EasyTodo", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &mi_toggle,
                    &mi_strip,
                    &mi_mute,
                    &mi_wizard,
                    &mi_update,
                    &sep,
                    &mi_quit,
                ],
            )?;

            let mi_strip_c = mi_strip.clone();
            let mi_mute_c = mi_mute.clone();
            let mi_update_bg = mi_update.clone();

            TrayIconBuilder::with_id("main-tray")
                .icon(tray_image(initial_taskbar_light, initial_unread))
                .tooltip("EasyTodo · 桌面 AI 待办")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_popover_internal(tray.app_handle());
                    }
                })
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "toggle" => toggle_popover_internal(app),
                    "toggle_strip" => {
                        let state = app.state::<AppState>();
                        let next_enabled = {
                            if let Ok(mut s) = state.settings.lock() {
                                s.taskbar_strip_enabled = !s.taskbar_strip_enabled;
                                let _ = save_settings(&s);
                                let _ = app.emit("settings-changed", s.clone());
                                s.taskbar_strip_enabled
                            } else {
                                true
                            }
                        };
                        let _ = mi_strip_c.set_checked(next_enabled);
                        apply_taskbar_strip_visibility(app, next_enabled);
                    }
                    "toggle_mute" => {
                        let state = app.state::<AppState>();
                        let next_muted = {
                            if let Ok(mut s) = state.settings.lock() {
                                s.muted = !s.muted;
                                let _ = save_settings(&s);
                                let _ = app.emit("settings-changed", s.clone());
                                s.muted
                            } else {
                                false
                            }
                        };
                        let _ = mi_mute_c.set_checked(next_muted);
                    }
                    "wizard" => ensure_wizard_window(app),
                    "check_update" => {
                        ensure_wizard_window(app);
                        let _ = app.emit("trigger-update-check", ());
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // 2. Popover blur-to-hide (WS_EX_NOACTIVATE taskbar strip never steals focus, so clicks work cleanly)
            if let Some(pop) = app.get_webview_window("popover") {
                if let Some(hwnd) = hwnd_of(&pop) {
                    win32_taskbar::apply_rounded_window(hwnd);
                }
                let pop_app = handle.clone();
                pop.on_window_event(move |ev| {
                    if let WindowEvent::Focused(false) = ev {
                        let state = pop_app.state::<AppState>();
                        if let Ok(mut blur) = state.last_popover_blur.lock() {
                            *blur = Some(Instant::now());
                        }
                        hide_popover_internal(&pop_app);
                    }
                });
            }

            // 3. Configure non-activating tool windows for taskbar strip & toast
            if let Some(toast) = app.get_webview_window("toast") {
                if let Some(hwnd) = hwnd_of(&toast) {
                    win32_taskbar::apply_non_activating_tool_window(hwnd);
                }
            }
            apply_taskbar_strip_visibility(&handle, settings.taskbar_strip_enabled);

            // 4. Register global hotkey
            let _ = register_global_hotkey(&handle, &settings.hotkey);

            // 5. Start Windows Named Pipe IPC listener for real-time MCP events
            let ipc_app = handle.clone();
            if let Ok(ipc_handle) = start_server(default_pipe_name(), move |ev| {
                emit_todos_changed(&ipc_app);
                let pop_visible = ipc_app
                    .get_webview_window("popover")
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false);
                if !pop_visible
                    && (ev.event_type == "todo_completed" || ev.event_type == "todo_created")
                {
                    set_tray_unread(&ipc_app, true);
                }
                if let Some(tb) = ipc_app.get_webview_window("taskbar") {
                    let _ = tb.emit("ai-taskbar-flash", ev.clone());
                }
                show_toast_for_event(&ipc_app, &ev);
            }) {
                if let Ok(mut guard) = app.state::<AppState>()._ipc_handle.lock() {
                    *guard = Some(ipc_handle);
                }
            }

            // 6. Lightweight background taskbar geometry & theme tracker
            let track_app = handle.clone();
            std::thread::Builder::new()
                .name("easytodo-taskbar-tracker".into())
                .spawn(move || {
                    let mut last_geo: Option<win32_taskbar::TaskbarGeometry> = None;
                    loop {
                        std::thread::sleep(Duration::from_millis(1200));
                        let enabled = track_app
                            .state::<AppState>()
                            .settings
                            .lock()
                            .map(|s| s.taskbar_strip_enabled)
                            .unwrap_or(false);
                        let geo = win32_taskbar::query_taskbar_geometry();
                        if let Some(g) = geo {
                            let state = track_app.state::<AppState>();
                            let prev_light = state.taskbar_light.swap(g.taskbar_light, Ordering::SeqCst);
                            if prev_light != g.taskbar_light {
                                refresh_tray_icon(&track_app);
                                if let Some(tb) = track_app.get_webview_window("taskbar") {
                                    let _ = tb.emit("taskbar-theme", g.taskbar_light);
                                }
                            }
                            if enabled && last_geo != Some(g) {
                                if let Some(tb) = track_app.get_webview_window("taskbar") {
                                    let scale = tb.scale_factor().unwrap_or(1.0);
                                    if let Some(hwnd) = hwnd_of(&tb) {
                                        win32_taskbar::position_taskbar_strip(hwnd, scale);
                                    }
                                }
                                last_geo = Some(g);
                            }
                        }
                    }
                })?;

            // 7. Silent startup GitHub Release update check (delayed 10s so startup stays instant)
            if settings.auto_check_updates {
                let upd_app = handle.clone();
                std::thread::Builder::new()
                    .name("easytodo-startup-update-check".into())
                    .spawn(move || {
                        std::thread::sleep(Duration::from_secs(10));
                        let still_enabled = upd_app
                            .state::<AppState>()
                            .settings
                            .lock()
                            .map(|s| s.auto_check_updates)
                            .unwrap_or(true);
                        if !still_enabled {
                            return;
                        }
                        if let Ok(info) = core_check_for_updates(env!("CARGO_PKG_VERSION")) {
                            if let Ok(mut guard) = upd_app.state::<AppState>().latest_update.lock() {
                                *guard = Some(info.clone());
                            }
                            if info.has_update {
                                let _ = mi_update_bg.set_text(format!(
                                    "发现新版本 v{}（立即更新）",
                                    info.latest_version
                                ));
                                let _ = upd_app.emit("update-available", info.clone());
                                show_toast_for_event(
                                    &upd_app,
                                    &IpcEvent {
                                        event_type: "app_update".into(),
                                        todo_ids: vec![],
                                        summary: format!("发现新版本 v{}", info.latest_version),
                                        reason: Some("点击打开设置页，一键安装升级".into()),
                                        project: Some("GitHub Release".into()),
                                        source: Some("updater".into()),
                                        count: 1,
                                    },
                                );
                            }
                        }
                    })?;
            }

            // 8. Launch onboarding wizard on first run (unless started silently at Windows boot)
            if is_first_run_flag || (!settings.onboarding_completed && !is_silent_flag) {
                ensure_wizard_window(&handle);
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running EasyTodo");
}
