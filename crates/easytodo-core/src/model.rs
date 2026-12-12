use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus {
    Open,
    Done,
}

impl TodoStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Done => "done",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "done" => Self::Done,
            _ => Self::Open,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorKind {
    #[default]
    Manual,
    Ai,
}

impl ActorKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Ai => "ai",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "ai" => Self::Ai,
            _ => Self::Manual,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnreadEvent {
    None,
    AiCreated,
    AiCompleted,
}

impl UnreadEvent {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::AiCreated => "ai_created",
            Self::AiCompleted => "ai_completed",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "ai_created" => Self::AiCreated,
            "ai_completed" => Self::AiCompleted,
            _ => Self::None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub title: String,
    pub project: Option<String>,
    pub note: Option<String>,
    pub pinned: bool,
    pub status: TodoStatus,
    pub created_by: ActorKind,
    pub created_source: Option<String>,
    pub completed_by: Option<ActorKind>,
    pub completed_reason: Option<String>,
    pub completed_source: Option<String>,
    pub unread_event: UnreadEvent,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTodoInput {
    pub title: String,
    pub project: Option<String>,
    pub note: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default = "default_manual_actor")]
    pub created_by: ActorKind,
    pub created_source: Option<String>,
    #[serde(default)]
    pub allow_duplicate: bool,
}

fn default_manual_actor() -> ActorKind {
    ActorKind::Manual
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTodoInput {
    pub id: String,
    pub title: Option<String>,
    /// Outer Option: whether to update; inner Option: Some(val) or None to clear
    pub project: Option<Option<String>>,
    pub note: Option<Option<String>>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListTodosFilter {
    /// "open", "done", or "all"
    pub status: Option<String>,
    pub project: Option<String>,
    pub query: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddTodoResult {
    pub created: bool,
    pub todo: Todo,
    pub duplicate_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchAddResult {
    pub created: Vec<Todo>,
    pub skipped_duplicates: Vec<Todo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCount {
    pub project: String,
    pub open_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoSnapshot {
    pub open: Vec<Todo>,
    pub today_done: Vec<Todo>,
    pub history: Vec<Todo>,
    pub projects: Vec<ProjectCount>,
    pub unread_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapConfig {
    pub data_dir: PathBuf,
}

pub const DEFAULT_TASKBAR_STRIP_WIDTH: u32 = 188;
pub const MIN_TASKBAR_STRIP_WIDTH: u32 = 112;
pub const MAX_TASKBAR_STRIP_WIDTH: u32 = 420;

pub fn clamp_taskbar_strip_width(width: u32) -> u32 {
    width.clamp(MIN_TASKBAR_STRIP_WIDTH, MAX_TASKBAR_STRIP_WIDTH)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub muted: bool,
    #[serde(default = "default_true")]
    pub taskbar_strip_enabled: bool,
    #[serde(default = "default_taskbar_strip_width")]
    pub taskbar_strip_width: u32,
    #[serde(default = "default_true")]
    pub auto_start: bool,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub onboarding_completed: bool,
}

fn default_hotkey() -> String {
    "Alt+Shift+T".to_string()
}

fn default_theme() -> String {
    "system".to_string()
}

fn default_true() -> bool {
    true
}

fn default_taskbar_strip_width() -> u32 {
    DEFAULT_TASKBAR_STRIP_WIDTH
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            hotkey: default_hotkey(),
            theme: default_theme(),
            muted: false,
            taskbar_strip_enabled: true,
            taskbar_strip_width: DEFAULT_TASKBAR_STRIP_WIDTH,
            auto_start: true,
            auto_check_updates: true,
            onboarding_completed: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub todo_ids: Vec<String>,
    pub summary: String,
    pub reason: Option<String>,
    pub project: Option<String>,
    pub source: Option<String>,
    pub count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegrationStatus {
    Connected,
    Pending,
    Manual,
    UpdateNeeded,
    NotInstalled,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientCategory {
    Cli,
    Ide,
    Desktop,
    Extension,
    Orchestrator,
}

/// One product that can use an integration's configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientProduct {
    pub name: String,
    pub category: ClientCategory,
    pub detected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedClient {
    pub id: String,
    pub name: String,
    pub icon_key: String,
    /// A shared profile can be present without evidence for any specific product.
    pub products: Vec<ClientProduct>,
    pub version: Option<String>,
    pub installed: bool,
    pub connected: bool,
    pub status: IntegrationStatus,
    pub status_detail: Option<String>,
    /// Generated from the same format used for registration, never from the user's config.
    pub mcp_snippet: Option<String>,
    pub config_path: Option<String>,
    pub config_paths: Vec<String>,
    pub skill_path: Option<String>,
    pub skill_paths: Vec<String>,
    pub tooltip: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientOperationResult {
    pub client_id: String,
    pub ok: bool,
    pub message: String,
    pub backup_paths: Vec<String>,
}
