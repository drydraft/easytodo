#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod win32_taskbar;

use easytodo_core::integrators::{
    client_config_dir, register_client, scan_clients, standard_mcp_json_snippet, unregister_client,
};
use easytodo_core::ipc::{default_pipe_name, start_server, IpcServerHandle};
use easytodo_core::paths::{
    backups_dir, data_dir, load_settings, migrate_data_dir, resolve_mcp_exe_path, save_settings,
};
use easytodo_core::updater::{
    check_for_updates as core_check_for_updates, download_update_installer,
    launch_update_installer, UpdateInfo, UpdateProgress,
};
use easytodo_core::model::{clamp_taskbar_strip_width, DEFAULT_TASKBAR_STRIP_WIDTH};
use easytodo_core::{
    ActorKind, AppSettings, ClientOperationResult, DetectedClient, IpcEvent, NewTodoInput, Todo,
    TodoSnapshot, TodoStore, UpdateTodoInput, EMBEDDED_SKILL_MD,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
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

const POPOVER_W: f64 = 408.0;
const POPOVER_H: f64 = 566.0;
const TOAST_W: f64 = 396.0;
const TOAST_H: f64 = 116.0;

struct PopoverHitState {
    visible: bool,
    hwnd: Option<isize>,
    scale: f64,
    rect: Option<win32_taskbar::HitRectLogical>,
    pointer_locked: bool,
    ignoring: bool,
    last_cursor: Option<(i32, i32)>,
    last_btn_down: bool,
    rect_dirty: bool,
}

struct AppState {
    store: Mutex<TodoStore>,
    settings: Mutex<AppSettings>,
    active_focus_key: Mutex<Option<String>>,
    last_popover_blur: Mutex<Option<(Instant, Option<String>)>>,
    pending_toast: Mutex<Option<IpcEvent>>,
    latest_update: Mutex<Option<UpdateInfo>>,
    updating: AtomicBool,
    quitting: AtomicBool,
    taskbar_light: AtomicBool,
    taskbar_floating: AtomicBool,
    unread_tray: AtomicBool,
    popover_hit: Mutex<PopoverHitState>,
    popover_hit_cv: Condvar,
    tray_strip_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    tray_mute_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    tray_update_item: Mutex<Option<MenuItem<tauri::Wry>>>,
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

fn sync_popover_hit_testing(app: &AppHandle) {
    let Some(cursor) = win32_taskbar::cursor_screen_pos() else {
        return;
    };
    let btn_down = win32_taskbar::is_pointer_button_down();

    let state = app.state::<AppState>();
    let (hwnd, scale, rect, pointer_locked, prev_ignoring) = {
        let Ok(mut guard) = state.popover_hit.lock() else {
            return;
        };
        if !guard.visible {
            return;
        }
        // Zero-overhead fast path when cursor, button state, and hit rect are unchanged
        if !guard.rect_dirty
            && guard.last_cursor == Some(cursor)
            && guard.last_btn_down == btn_down
        {
            return;
        }
        guard.last_cursor = Some(cursor);
        guard.last_btn_down = btn_down;
        guard.rect_dirty = false;
        let Some(hwnd) = guard.hwnd else {
            return;
        };
        (
            hwnd,
            guard.scale,
            guard.rect,
            guard.pointer_locked,
            guard.ignoring,
        )
    };

    if !win32_taskbar::is_window_visible(hwnd) {
        return;
    }
    let Some(win_rect) = win32_taskbar::window_screen_rect(hwnd) else {
        return;
    };
    let should_ignore = win32_taskbar::should_ignore_popover_cursor(
        win_rect,
        scale,
        rect,
        cursor,
        pointer_locked,
        btn_down,
        prev_ignoring,
    );
    if should_ignore == prev_ignoring {
        return;
    }

    {
        let Ok(mut guard) = state.popover_hit.lock() else {
            return;
        };
        if !guard.visible || guard.ignoring != prev_ignoring {
            return;
        }
        guard.ignoring = should_ignore;
    }

    let app_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = app_main.state::<AppState>();
        let still_matches = state
            .popover_hit
            .lock()
            .map(|g| g.visible && g.ignoring == should_ignore)
            .unwrap_or(false);
        if !still_matches {
            return;
        }
        if let Some(pop) = app_main.get_webview_window("popover") {
            if pop.is_visible().unwrap_or(false) {
                let _ = pop.set_ignore_cursor_events(should_ignore);
                if should_ignore {
                    let _ = pop.emit("popover-cursor-outside", ());
                }
            }
        }
    });
}

fn show_popover(app: &AppHandle, focus_quick_input: bool) {
    if let Some(win) = app.get_webview_window("popover") {
        let state = app.state::<AppState>();
        let scale = win.scale_factor().unwrap_or(1.0);
        let hwnd = hwnd_of(&win);
        if let Ok(mut hit) = state.popover_hit.lock() {
            hit.visible = true;
            hit.hwnd = hwnd;
            hit.scale = scale;
            hit.pointer_locked = false;
            hit.ignoring = false;
            hit.last_cursor = None;
            hit.rect_dirty = true;
        }
        state.popover_hit_cv.notify_all();
        let _ = win.set_ignore_cursor_events(false);
        if let Some(hwnd) = hwnd {
            win32_taskbar::position_popover_above_tray(hwnd, scale, POPOVER_W, POPOVER_H);
        }
        let _ = win.show();
        let _ = win.set_focus();
        set_tray_unread(app, false);
        if focus_quick_input {
            let _ = win.emit("popover-opened", ());
        }
        sync_popover_hit_testing(app);
    }
}

fn hide_popover_internal(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(mut key) = state.active_focus_key.lock() {
        *key = None;
    }
    if let Ok(mut hit) = state.popover_hit.lock() {
        hit.visible = false;
        hit.rect = None;
        hit.pointer_locked = false;
        hit.ignoring = false;
        hit.last_cursor = None;
        hit.rect_dirty = false;
    }
    state.popover_hit_cv.notify_all();
    if let Some(win) = app.get_webview_window("popover") {
        let _ = win.hide();
        let _ = win.set_ignore_cursor_events(false);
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
    // Debounce tray click immediately after blur-hide (within 350ms)
    let state = app.state::<AppState>();
    let recently_blurred = if let Ok(mut blur_guard) = state.last_popover_blur.lock() {
        if let Some((ts, _)) = blur_guard.as_ref() {
            if ts.elapsed() < Duration::from_millis(350) {
                *blur_guard = None;
                true
            } else {
                false
            }
        } else {
            false
        }
    } else {
        false
    };
    if recently_blurred {
        return;
    }
    show_popover(app, true);
}

fn graceful_quit(app: AppHandle) {
    let state = app.state::<AppState>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    state.popover_hit_cv.notify_all();
    // Hard watchdog fallback so a stalled WebView2 teardown can never block user exit
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(1200));
        std::process::exit(0);
    });
    let app_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        win32_taskbar::release_taskbar_space();
        let _ = app_main.global_shortcut().unregister_all();
        let _ = app_main.remove_tray_by_id("main-tray");
        for (_label, win) in app_main.webview_windows() {
            let _ = win.hide();
        }
        app_main.exit(0);
    });
}

fn sync_tray_checkmarks(app: &AppHandle, settings: &AppSettings) {
    let state = app.state::<AppState>();
    if let Ok(guard) = state.tray_strip_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(settings.taskbar_strip_enabled);
        }
    }
    if let Ok(guard) = state.tray_mute_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(settings.muted);
        }
    };
}

fn build_app_menu(
    app: &AppHandle,
    settings: &AppSettings,
    update_label: Option<&str>,
) -> tauri::Result<(
    Menu<tauri::Wry>,
    CheckMenuItem<tauri::Wry>,
    CheckMenuItem<tauri::Wry>,
    MenuItem<tauri::Wry>,
)> {
    let mi_toggle = MenuItem::with_id(app, "toggle", "呼出 / 收起面板", true, None::<&str>)?;
    let mi_strip = CheckMenuItem::with_id(
        app,
        "toggle_strip",
        "任务栏嵌入式待办条",
        true,
        settings.taskbar_strip_enabled,
        None::<&str>,
    )?;
    let mi_reset_width = MenuItem::with_id(
        app,
        "reset_strip_width",
        "恢复待办条默认宽度",
        true,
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
    let mi_wizard = MenuItem::with_id(app, "wizard", "AI 工具接入与设置", true, None::<&str>)?;
    let mi_update = MenuItem::with_id(
        app,
        "check_update",
        update_label.unwrap_or("检查更新"),
        true,
        None::<&str>,
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let mi_quit = MenuItem::with_id(app, "quit", "退出 EasyTodo", true, None::<&str>)?;
    let menu = if settings.taskbar_strip_width != DEFAULT_TASKBAR_STRIP_WIDTH {
        Menu::with_items(
            app,
            &[
                &mi_toggle,
                &mi_strip,
                &mi_reset_width,
                &mi_mute,
                &mi_wizard,
                &mi_update,
                &sep,
                &mi_quit,
            ],
        )?
    } else {
        Menu::with_items(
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
        )?
    };
    Ok((menu, mi_strip, mi_mute, mi_update))
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "toggle" => toggle_popover_internal(app),
        "toggle_strip" => {
            let state = app.state::<AppState>();
            let next_settings = {
                if let Ok(mut s) = state.settings.lock() {
                    s.taskbar_strip_enabled = !s.taskbar_strip_enabled;
                    let _ = save_settings(&s);
                    let _ = app.emit("settings-changed", s.clone());
                    Some(s.clone())
                } else {
                    None
                }
            };
            if let Some(s) = next_settings {
                sync_tray_checkmarks(app, &s);
                apply_taskbar_strip_visibility(app, s.taskbar_strip_enabled);
            }
        }
        "reset_strip_width" => {
            let state = app.state::<AppState>();
            let next_enabled = {
                if let Ok(mut s) = state.settings.lock() {
                    s.taskbar_strip_width = DEFAULT_TASKBAR_STRIP_WIDTH;
                    let _ = save_settings(&s);
                    let _ = app.emit("settings-changed", s.clone());
                    s.taskbar_strip_enabled
                } else {
                    true
                }
            };
            apply_taskbar_strip_visibility(app, next_enabled);
        }
        "toggle_mute" => {
            let state = app.state::<AppState>();
            let next_settings = {
                if let Ok(mut s) = state.settings.lock() {
                    s.muted = !s.muted;
                    let _ = save_settings(&s);
                    let _ = app.emit("settings-changed", s.clone());
                    Some(s.clone())
                } else {
                    None
                }
            };
            if let Some(s) = next_settings {
                sync_tray_checkmarks(app, &s);
            }
        }
        "wizard" => {
            let app_c = app.clone();
            tauri::async_runtime::spawn(async move {
                hide_popover_internal(&app_c);
                ensure_wizard_window(&app_c);
            });
        }
        "check_update" => {
            let app_c = app.clone();
            tauri::async_runtime::spawn(async move {
                hide_popover_internal(&app_c);
                ensure_wizard_window(&app_c);
                let _ = app_c.emit("trigger-update-check", ());
            });
        }
        "quit" => graceful_quit(app.clone()),
        _ => {}
    }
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
        let wiz_app = app.clone();
        win.on_window_event(move |ev| {
            if let WindowEvent::Destroyed = ev {
                let state = wiz_app.state::<AppState>();
                if let Ok(mut s) = state.settings.lock() {
                    if !s.onboarding_completed {
                        s.onboarding_completed = true;
                        let _ = save_settings(&s);
                    }
                };
            }
        });
        let _ = win.set_focus();
    }
}

fn apply_taskbar_strip_visibility(app: &AppHandle, enabled: bool) {
    apply_taskbar_strip_visibility_with_theme(app, enabled, win32_taskbar::is_taskbar_light());
}

fn apply_taskbar_strip_visibility_with_theme(app: &AppHandle, enabled: bool, light: bool) {
    if app.state::<AppState>().quitting.load(Ordering::SeqCst) {
        return;
    }
    let Some(win) = app.get_webview_window("taskbar") else {
        return;
    };
    let width_logical = app
        .state::<AppState>()
        .settings
        .lock()
        .map(|s| clamp_taskbar_strip_width(s.taskbar_strip_width) as f64)
        .unwrap_or(DEFAULT_TASKBAR_STRIP_WIDTH as f64);
    let state = app.state::<AppState>();
    if let Some(hwnd) = hwnd_of(&win) {
        let scale = win.scale_factor().unwrap_or(1.0);
        let floating = win32_taskbar::sync_taskbar_strip(hwnd, scale, enabled, width_logical);
        if state.taskbar_floating.swap(floating, Ordering::SeqCst) != floating {
            let _ = win.emit("taskbar-floating", floating);
        }
    }

    if state.taskbar_light.swap(light, Ordering::SeqCst) != light {
        let _ = win.emit("taskbar-theme", light);
        refresh_tray_icon(app);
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
        if let Ok(mut guard) = app.state::<AppState>().pending_toast.lock() {
            *guard = Some(ev.clone());
        }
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
    project: Option<String>,
    note: Option<String>,
    pinned: Option<bool>,
) -> Result<Todo, String> {
    let todo = state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .update_todo(UpdateTodoInput {
            id,
            title,
            project: project.map(|s| {
                let t = s.trim();
                if t.is_empty() { None } else { Some(t.to_string()) }
            }),
            note: note.map(|s| {
                let t = s.trim();
                if t.is_empty() { None } else { Some(t.to_string()) }
            }),
            pinned,
        })
        .map_err(|e| e.to_string())?;
    emit_todos_changed(&app);
    Ok(todo)
}

#[tauri::command]
fn reorder_todos(
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
    pinned_id: Option<String>,
    pinned_value: Option<bool>,
) -> Result<(), String> {
    let pin_update = match (pinned_id.as_deref(), pinned_value) {
        (Some(pid), Some(pval)) => Some((pid, pval)),
        _ => None,
    };
    state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .reorder_open_todos(&ordered_ids, pin_update)
        .map_err(|e| e.to_string())?;
    emit_todos_changed(&app);
    Ok(())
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
async fn activate_taskbar_strip(
    app: AppHandle,
    target_key: Option<String>,
    target_id: Option<String>,
    is_done: bool,
) -> Result<(), String> {
    let Some(pop) = app.get_webview_window("popover") else {
        return Ok(());
    };
    let is_open = pop.is_visible().unwrap_or(false);
    let state = app.state::<AppState>();

    // Clicking the taskbar WebView triggers Popover's Focused(false) on mousedown before
    // this click arrives. Consume that recent blur so clicking to close never flashes back open.
    let recent_blur = if !is_open {
        if let Ok(mut guard) = state.last_popover_blur.lock() {
            match guard.as_ref() {
                Some((ts, prev_key)) if ts.elapsed() < Duration::from_millis(450) => {
                    let prev = prev_key.clone();
                    *guard = None;
                    Some(prev)
                }
                _ => None,
            }
        } else {
            None
        }
    } else {
        None
    };

    let Some(t_key) = target_key else {
        if is_open {
            hide_popover_internal(&app);
        } else if recent_blur.is_none() {
            show_popover(&app, true);
        }
        return Ok(());
    };

    if is_open {
        let same_as_active = state
            .active_focus_key
            .lock()
            .map(|k| k.as_deref() == Some(t_key.as_str()))
            .unwrap_or(false);
        if same_as_active {
            hide_popover_internal(&app);
            return Ok(());
        }
    } else if let Some(blurred_key) = recent_blur {
        // Popover just closed on mousedown while showing this same item or general view -> stay closed
        if blurred_key.is_none() || blurred_key.as_deref() == Some(t_key.as_str()) {
            return Ok(());
        }
    }

    if let Ok(mut k) = state.active_focus_key.lock() {
        *k = Some(t_key);
    };
    if let Some(id) = target_id {
        let _ = pop.emit("popover-focus-todo", FocusPayload { id, is_done });
    }
    if !is_open {
        show_popover(&app, false);
    } else {
        let _ = pop.set_focus();
    }
    Ok(())
}

#[tauri::command]
async fn preview_taskbar_strip_width(app: AppHandle, width: u32) -> Result<u32, String> {
    let clamped = clamp_taskbar_strip_width(width);
    let enabled = {
        let state = app.state::<AppState>();
        let mut guard = state.settings.lock().map_err(|e| e.to_string())?;
        guard.taskbar_strip_width = clamped;
        guard.taskbar_strip_enabled
    };
    let app_c = app.clone();
    let _ = app.run_on_main_thread(move || {
        apply_taskbar_strip_visibility(&app_c, enabled);
    });
    Ok(clamped)
}

#[tauri::command]
async fn commit_taskbar_strip_width(app: AppHandle, width: u32) -> Result<u32, String> {
    let clamped = clamp_taskbar_strip_width(width);
    let next_settings = {
        let state = app.state::<AppState>();
        let mut guard = state.settings.lock().map_err(|e| e.to_string())?;
        guard.taskbar_strip_width = clamped;
        save_settings(&guard).map_err(|e| e.to_string())?;
        guard.clone()
    };
    let app_c = app.clone();
    let enabled = next_settings.taskbar_strip_enabled;
    let _ = app.run_on_main_thread(move || {
        apply_taskbar_strip_visibility(&app_c, enabled);
    });
    let _ = app.emit("settings-changed", next_settings);
    Ok(clamped)
}

#[tauri::command]
async fn focus_todo_from_toast(
    app: AppHandle,
    target_id: String,
    is_done: bool,
) -> Result<(), String> {
    let key = format!("{}:{}", if is_done { "done" } else { "open" }, target_id);
    {
        let state = app.state::<AppState>();
        if let Ok(mut k) = state.active_focus_key.lock() {
            *k = Some(key);
        };
    }
    if let Some(pop) = app.get_webview_window("popover") {
        let _ = pop.emit(
            "popover-focus-todo",
            FocusPayload {
                id: target_id,
                is_done,
            },
        );
    }
    show_popover(&app, false);
    Ok(())
}

#[tauri::command]
fn sync_active_focus_key(state: State<'_, AppState>, key: Option<String>) {
    if let Ok(mut k) = state.active_focus_key.lock() {
        *k = key;
    }
}

#[tauri::command]
fn update_popover_hit_rect(
    app: AppHandle,
    state: State<'_, AppState>,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    pointer_locked: bool,
) {
    if !left.is_finite()
        || !top.is_finite()
        || !right.is_finite()
        || !bottom.is_finite()
        || right <= left
        || bottom <= top
    {
        return;
    }
    if let Ok(mut hit) = state.popover_hit.lock() {
        hit.rect = Some(win32_taskbar::HitRectLogical {
            left,
            top,
            right,
            bottom,
        });
        hit.pointer_locked = pointer_locked;
        hit.rect_dirty = true;
    }
    sync_popover_hit_testing(&app);
}

#[tauri::command]
async fn hide_popover(app: AppHandle) -> Result<(), String> {
    hide_popover_internal(&app);
    Ok(())
}

#[tauri::command]
async fn hide_toast(app: AppHandle) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        if let Ok(mut guard) = state.pending_toast.lock() {
            *guard = None;
        };
    }
    if let Some(win) = app.get_webview_window("toast") {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
fn take_pending_toast(state: State<'_, AppState>) -> Option<IpcEvent> {
    state.pending_toast.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
async fn show_taskbar_context_menu(app: AppHandle) -> Result<(), String> {
    let (settings, update_label) = {
        let state = app.state::<AppState>();
        let settings = state
            .settings
            .lock()
            .map(|s| s.clone())
            .map_err(|e| e.to_string())?;
        let update_label = state
            .latest_update
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|u| u.has_update)
            .map(|u| format!("发现新版本 v{}（立即更新）", u.latest_version));
        (settings, update_label)
    };
    let (menu, _, _, _) =
        build_app_menu(&app, &settings, update_label.as_deref()).map_err(|e| e.to_string())?;
    if let Some(win) = app.get_webview_window("taskbar") {
        win.popup_menu(&menu).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_taskbar_theme(state: State<'_, AppState>) -> bool {
    state.taskbar_light.load(Ordering::SeqCst)
}

#[tauri::command]
fn get_taskbar_floating(state: State<'_, AppState>) -> bool {
    state.taskbar_floating.load(Ordering::SeqCst)
}

#[tauri::command]
async fn open_wizard(app: AppHandle) -> Result<(), String> {
    hide_popover_internal(&app);
    ensure_wizard_window(&app);
    Ok(())
}

#[tauri::command]
async fn close_wizard(app: AppHandle) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        if let Ok(mut s) = state.settings.lock() {
            if !s.onboarding_completed {
                s.onboarding_completed = true;
                let _ = save_settings(&s);
            }
        };
    }
    if let Some(win) = app.get_webview_window("wizard") {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
async fn quit_app(app: AppHandle) -> Result<(), String> {
    graceful_quit(app);
    Ok(())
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
async fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    settings.taskbar_strip_width = clamp_taskbar_strip_width(settings.taskbar_strip_width);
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

    save_settings(&settings).map_err(|e| e.to_string())?;
    if let Ok(mut guard) = state.settings.lock() {
        *guard = settings.clone();
    }
    sync_tray_checkmarks(&app, &settings);
    if prev.taskbar_strip_enabled != settings.taskbar_strip_enabled
        || prev.taskbar_strip_width != settings.taskbar_strip_width
    {
        let app_c = app.clone();
        let enabled = settings.taskbar_strip_enabled;
        let _ = app.run_on_main_thread(move || {
            apply_taskbar_strip_visibility(&app_c, enabled);
        });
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
fn get_skill_content() -> String {
    EMBEDDED_SKILL_MD.to_string()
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
fn open_client_config_dir(client_id: String) -> Result<(), String> {
    let dir = client_config_dir(&client_id).map_err(|e| e.to_string())?;
    win32_taskbar::open_in_explorer(&dir)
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
        if let Ok(guard) = state.tray_update_item.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_text(format!("发现新版本 v{}（立即更新）", info.latest_version));
            }
        }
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
        graceful_quit(app_exit);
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
            let app_c = app.clone();
            if argv.iter().any(|a| a == "--first-run") {
                tauri::async_runtime::spawn(async move {
                    ensure_wizard_window(&app_c);
                });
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
            pending_toast: Mutex::new(None),
            latest_update: Mutex::new(None),
            updating: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
            taskbar_light: AtomicBool::new(initial_taskbar_light),
            taskbar_floating: AtomicBool::new(false),
            unread_tray: AtomicBool::new(initial_unread),
            popover_hit: Mutex::new(PopoverHitState {
                visible: false,
                hwnd: None,
                scale: 1.0,
                rect: None,
                pointer_locked: false,
                ignoring: false,
                last_cursor: None,
                last_btn_down: false,
                rect_dirty: false,
            }),
            popover_hit_cv: Condvar::new(),
            tray_strip_item: Mutex::new(None),
            tray_mute_item: Mutex::new(None),
            tray_update_item: Mutex::new(None),
            _ipc_handle: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            add_todo,
            update_todo,
            reorder_todos,
            complete_todo,
            reopen_todo,
            delete_todo,
            clear_unread,
            clear_history,
            activate_taskbar_strip,
            preview_taskbar_strip_width,
            commit_taskbar_strip_width,
            focus_todo_from_toast,
            sync_active_focus_key,
            update_popover_hit_rect,
            hide_popover,
            hide_toast,
            take_pending_toast,
            show_taskbar_context_menu,
            get_taskbar_theme,
            get_taskbar_floating,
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
            get_skill_content,
            scan_ai_clients,
            register_ai_client,
            register_ai_clients_batch,
            unregister_ai_client,
            open_client_config_dir,
            get_manual_mcp_json,
            get_cached_update,
            check_for_updates,
            install_update_now,
        ])
        .on_menu_event(|app, event| {
            handle_menu_event(app, event.id().as_ref());
        })
        .setup(move |app| {
            let handle = app.handle().clone();

            // 1. Setup system tray & unified context menu
            let (menu, mi_strip, mi_mute, mi_update) = build_app_menu(&handle, &settings, None)?;
            {
                let state = app.state::<AppState>();
                if let Ok(mut g) = state.tray_strip_item.lock() {
                    *g = Some(mi_strip);
                }
                if let Ok(mut g) = state.tray_mute_item.lock() {
                    *g = Some(mi_mute);
                }
                if let Ok(mut g) = state.tray_update_item.lock() {
                    *g = Some(mi_update.clone());
                };
            }
            let mi_update_bg = mi_update;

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
                .build(app)?;

            // 2. Popover blur-to-hide & DPI scale caching
            if let Some(pop) = app.get_webview_window("popover") {
                let pop_app = handle.clone();
                pop.on_window_event(move |ev| match ev {
                    WindowEvent::Focused(false) => {
                        let visible = pop_app
                            .get_webview_window("popover")
                            .and_then(|w| w.is_visible().ok())
                            .unwrap_or(false);
                        if visible {
                            let state = pop_app.state::<AppState>();
                            let prev_key = state
                                .active_focus_key
                                .lock()
                                .ok()
                                .and_then(|k| k.clone());
                            if let Ok(mut blur) = state.last_popover_blur.lock() {
                                *blur = Some((Instant::now(), prev_key));
                            };
                            hide_popover_internal(&pop_app);
                        }
                    }
                    WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                        let state = pop_app.state::<AppState>();
                        if let Ok(mut hit) = state.popover_hit.lock() {
                            hit.scale = *scale_factor;
                            hit.rect_dirty = true;
                        };
                    }
                    _ => {}
                });
            }

            // 3. Configure non-activating tool windows for taskbar strip & toast
            let pop_hwnd = app.get_webview_window("popover").as_ref().and_then(hwnd_of);
            let toast_hwnd = app.get_webview_window("toast").as_ref().and_then(hwnd_of);
            let strip_hwnd = app.get_webview_window("taskbar").as_ref().and_then(hwnd_of);
            if let Some(hwnd) = toast_hwnd {
                win32_taskbar::apply_non_activating_tool_window(hwnd);
            }
            if let Some(hwnd) = strip_hwnd {
                win32_taskbar::apply_non_activating_tool_window(hwnd);
                win32_taskbar::watch_taskbar_order(hwnd, pop_hwnd, toast_hwnd);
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

            // 6. Lightweight background taskbar geometry, Z-order & theme tracker (registry read off UI thread)
            let track_app = handle.clone();
            std::thread::Builder::new()
                .name("easytodo-taskbar-tracker".into())
                .spawn(move || {
                    loop {
                        std::thread::sleep(Duration::from_millis(350));
                        let state = track_app.state::<AppState>();
                        if state.quitting.load(Ordering::SeqCst) {
                            break;
                        }
                        let enabled = state
                            .settings
                            .lock()
                            .map(|settings| settings.taskbar_strip_enabled)
                            .unwrap_or(false);
                        let light = win32_taskbar::is_taskbar_light();
                        let theme_changed = state.taskbar_light.load(Ordering::SeqCst) != light;
                        win32_taskbar::measure_xaml_taskbar(enabled);
                        if !enabled && !theme_changed {
                            continue;
                        }
                        let app = track_app.clone();
                        if track_app
                            .run_on_main_thread(move || {
                                let state = app.state::<AppState>();
                                if state.quitting.load(Ordering::SeqCst) {
                                    return;
                                }
                                let enabled = state
                                    .settings
                                    .lock()
                                    .map(|settings| settings.taskbar_strip_enabled)
                                    .unwrap_or(false);
                                apply_taskbar_strip_visibility_with_theme(&app, enabled, light);
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                })?;

            // 6b. Event-driven popover cursor hit-test monitor (0% CPU when hidden; enables transparent click-through)
            let hit_app = handle.clone();
            std::thread::Builder::new()
                .name("easytodo-popover-hit-monitor".into())
                .spawn(move || loop {
                    let state = hit_app.state::<AppState>();
                    {
                        let Ok(mut guard) = state.popover_hit.lock() else {
                            break;
                        };
                        while !guard.visible && !state.quitting.load(Ordering::SeqCst) {
                            let Ok(next) = state.popover_hit_cv.wait(guard) else {
                                return;
                            };
                            guard = next;
                        }
                        if state.quitting.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                    sync_popover_hit_testing(&hit_app);
                    std::thread::sleep(Duration::from_millis(12));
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
        .build(tauri::generate_context!())
        .expect("error while building EasyTodo")
        .run(|_app, event| match event {
            tauri::RunEvent::Exit => win32_taskbar::release_taskbar_space(),
            tauri::RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } if label == "taskbar" => win32_taskbar::release_taskbar_space(),
            _ => {}
        });
}
