use crate::error::{CoreError, Result};
use crate::model::{
    ActorKind, AddTodoResult, BatchAddResult, ListTodosFilter, NewTodoInput, ProjectCount, Todo,
    TodoSnapshot, TodoStatus, UnreadEvent, UpdateTodoInput,
};
use chrono::{DateTime, Local, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS todos (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    project           TEXT,
    note              TEXT,
    pinned            INTEGER NOT NULL DEFAULT 0,
    sort_order        REAL NOT NULL DEFAULT 0,
    status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    created_by        TEXT NOT NULL DEFAULT 'manual' CHECK (created_by IN ('manual', 'ai')),
    created_source    TEXT,
    completed_by      TEXT CHECK (completed_by IN ('manual', 'ai')),
    completed_reason  TEXT,
    completed_source  TEXT,
    unread_event      TEXT NOT NULL DEFAULT 'none' CHECK (unread_event IN ('none', 'ai_created', 'ai_completed')),
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    completed_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_todos_status_pinned_created
    ON todos(status, pinned DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_todos_project_status
    ON todos(project, status);

CREATE INDEX IF NOT EXISTS idx_todos_completed_at
    ON todos(completed_at DESC);
"#;

#[derive(Debug, Clone)]
pub struct TodoStore {
    db_path: PathBuf,
}

impl TodoStore {
    pub fn open_default() -> Result<Self> {
        Self::open(crate::paths::db_path())
    }

    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        let db_path = path.as_ref().to_path_buf();
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let store = Self { db_path };
        let conn = store.connect()?;
        conn.execute_batch(SCHEMA_SQL)?;
        ensure_sort_order_column(&conn)?;
        Ok(store)
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn connect(&self) -> Result<Connection> {
        let conn = Connection::open(&self.db_path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA foreign_keys = ON;",
        )?;
        Ok(conn)
    }

    fn row_to_todo(row: &Row<'_>) -> rusqlite::Result<Todo> {
        let status_s: String = row.get("status")?;
        let created_by_s: String = row.get("created_by")?;
        let completed_by_s: Option<String> = row.get("completed_by")?;
        let unread_s: String = row.get("unread_event")?;
        let pinned_i: i64 = row.get("pinned")?;
        Ok(Todo {
            id: row.get("id")?,
            title: row.get("title")?,
            project: row.get("project")?,
            note: row.get("note")?,
            pinned: pinned_i != 0,
            status: TodoStatus::from_str(&status_s),
            created_by: ActorKind::from_str(&created_by_s),
            created_source: row.get("created_source")?,
            completed_by: completed_by_s.as_deref().map(ActorKind::from_str),
            completed_reason: row.get("completed_reason")?,
            completed_source: row.get("completed_source")?,
            unread_event: UnreadEvent::from_str(&unread_s),
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
            completed_at: row.get("completed_at")?,
        })
    }

    pub fn get_todo(&self, id: &str) -> Result<Option<Todo>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare("SELECT * FROM todos WHERE id = ?1")?;
        let item = stmt.query_row(params![id], Self::row_to_todo).optional()?;
        Ok(item)
    }

    pub fn list_todos(&self, filter: &ListTodosFilter) -> Result<Vec<Todo>> {
        let conn = self.connect()?;
        let mut clauses: Vec<String> = Vec::new();
        let mut values: Vec<rusqlite::types::Value> = Vec::new();

        let status = filter.status.as_deref().unwrap_or("open");
        match status {
            "open" => {
                clauses.push("status = 'open'".to_string());
            }
            "done" => {
                clauses.push("status = 'done'".to_string());
            }
            "all" => {}
            other => {
                return Err(CoreError::InvalidInput(format!(
                    "无效的状态筛选值: {other}（仅支持 open / done / all）"
                )));
            }
        }

        if let Some(proj) = filter.project.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if proj == "__none__" {
                clauses.push("(project IS NULL OR TRIM(project) = '')".to_string());
            } else if proj != "__all__" {
                clauses.push("LOWER(project) = LOWER(?)".to_string());
                values.push(rusqlite::types::Value::Text(proj.to_string()));
            }
        }

        if let Some(q) = filter.query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let pattern = format!("%{}%", q.to_lowercase());
            clauses.push(
                "(LOWER(title) LIKE ? OR LOWER(COALESCE(note, '')) LIKE ? OR LOWER(COALESCE(project, '')) LIKE ? OR LOWER(COALESCE(completed_reason, '')) LIKE ?)".to_string(),
            );
            for _ in 0..4 {
                values.push(rusqlite::types::Value::Text(pattern.clone()));
            }
        }

        let mut sql = String::from("SELECT * FROM todos");
        if !clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&clauses.join(" AND "));
        }
        if status == "done" {
            sql.push_str(" ORDER BY completed_at DESC, updated_at DESC");
        } else {
            sql.push_str(" ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, pinned DESC, sort_order ASC, created_at DESC");
        }

        let limit = filter.limit.unwrap_or(200).clamp(1, 1000);
        sql.push_str(&format!(" LIMIT {limit}"));

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), Self::row_to_todo)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_projects(&self) -> Result<Vec<ProjectCount>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(
            "SELECT project, COUNT(*) AS cnt
             FROM todos
             WHERE status = 'open' AND project IS NOT NULL AND TRIM(project) != ''
             GROUP BY project
             ORDER BY cnt DESC, project ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ProjectCount {
                project: row.get(0)?,
                open_count: row.get::<_, i64>(1)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn snapshot(&self) -> Result<TodoSnapshot> {
        let conn = self.connect()?;
        let mut open_stmt = conn.prepare(
            "SELECT * FROM todos WHERE status = 'open' ORDER BY pinned DESC, sort_order ASC, created_at DESC",
        )?;
        let open: Vec<Todo> = open_stmt
            .query_map([], Self::row_to_todo)?
            .collect::<rusqlite::Result<_>>()?;

        let mut done_stmt = conn.prepare(
            "SELECT * FROM todos WHERE status = 'done' ORDER BY completed_at DESC, updated_at DESC LIMIT 300",
        )?;
        let all_done: Vec<Todo> = done_stmt
            .query_map([], Self::row_to_todo)?
            .collect::<rusqlite::Result<_>>()?;

        let today_start_utc = local_today_start_utc();
        let mut today_done = Vec::new();
        let mut history = Vec::new();
        for item in all_done {
            let is_today = item
                .completed_at
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc) >= today_start_utc)
                .unwrap_or(false);
            if is_today {
                today_done.push(item);
            } else {
                history.push(item);
            }
        }

        let unread_count: usize = conn.query_row(
            "SELECT COUNT(*) FROM todos WHERE unread_event != 'none'",
            [],
            |row| row.get::<_, i64>(0),
        )? as usize;

        let projects = self.list_projects()?;

        Ok(TodoSnapshot {
            open,
            today_done,
            history,
            projects,
            unread_count,
        })
    }

    pub fn add_todo(&self, input: NewTodoInput) -> Result<AddTodoResult> {
        let title = normalize_non_empty(&input.title, "待办标题")?;
        let project = clean_opt(input.project);
        let note = clean_opt(input.note);
        let source = clean_opt(input.created_source);

        let conn = self.connect()?;
        if !input.allow_duplicate {
            if let Some(dup) = find_similar_open_conn(&conn, &title, project.as_deref())? {
                return Ok(AddTodoResult {
                    created: false,
                    duplicate_note: Some(format!(
                        "检测到高度相似的未完成待办（id: {}，标题: {}），已跳过重复创建",
                        dup.id, dup.title
                    )),
                    todo: dup,
                });
            }
        }

        let todo = insert_todo_conn(
            &conn,
            &title,
            project,
            note,
            input.pinned,
            input.created_by,
            source,
        )?;
        Ok(AddTodoResult {
            created: true,
            todo,
            duplicate_note: None,
        })
    }

    pub fn batch_add_todos(
        &self,
        items: Vec<NewTodoInput>,
        created_by: ActorKind,
        default_source: Option<String>,
        allow_duplicate: bool,
    ) -> Result<BatchAddResult> {
        if items.is_empty() {
            return Err(CoreError::InvalidInput("批量待办列表不能为空".into()));
        }
        let mut conn = self.connect()?;
        let tx = conn.transaction()?;

        let mut created = Vec::new();
        let mut skipped_duplicates = Vec::new();
        let mut seen_norm: HashSet<(String, String)> = HashSet::new();

        for item in items {
            let title = normalize_non_empty(&item.title, "待办标题")?;
            let project = clean_opt(item.project);
            let note = clean_opt(item.note);
            let source = clean_opt(item.created_source).or_else(|| clean_opt(default_source.clone()));
            let key = (
                project.as_deref().unwrap_or("").to_lowercase(),
                normalize_for_match(&title),
            );

            if !allow_duplicate && !item.allow_duplicate {
                if seen_norm.contains(&key) {
                    continue;
                }
                if let Some(dup) = find_similar_open_conn(&tx, &title, project.as_deref())? {
                    skipped_duplicates.push(dup);
                    continue;
                }
            }
            seen_norm.insert(key);
            let todo = insert_todo_conn(&tx, &title, project, note, item.pinned, created_by, source)?;
            created.push(todo);
        }

        tx.commit()?;
        Ok(BatchAddResult {
            created,
            skipped_duplicates,
        })
    }

    pub fn update_todo(&self, input: UpdateTodoInput) -> Result<Todo> {
        let existing = self
            .get_todo(&input.id)?
            .ok_or_else(|| CoreError::NotFound(input.id.clone()))?;

        let next_title = match input.title {
            Some(t) => normalize_non_empty(&t, "待办标题")?,
            None => existing.title,
        };
        let next_project = match input.project {
            Some(p) => clean_opt(p),
            None => existing.project,
        };
        let next_note = match input.note {
            Some(n) => clean_opt(n),
            None => existing.note,
        };
        let next_pinned = input.pinned.unwrap_or(existing.pinned);
        let now = Utc::now().to_rfc3339();

        let conn = self.connect()?;
        if next_pinned != existing.pinned {
            let next_sort = next_top_sort_order(&conn, next_pinned)?;
            conn.execute(
                "UPDATE todos SET title = ?1, project = ?2, note = ?3, pinned = ?4, sort_order = ?5, updated_at = ?6 WHERE id = ?7",
                params![
                    next_title,
                    next_project,
                    next_note,
                    if next_pinned { 1 } else { 0 },
                    next_sort,
                    now,
                    input.id
                ],
            )?;
        } else {
            conn.execute(
                "UPDATE todos SET title = ?1, project = ?2, note = ?3, pinned = ?4, updated_at = ?5 WHERE id = ?6",
                params![
                    next_title,
                    next_project,
                    next_note,
                    if next_pinned { 1 } else { 0 },
                    now,
                    input.id
                ],
            )?;
        }

        self.get_todo(&input.id)?
            .ok_or_else(|| CoreError::NotFound(input.id))
    }

    /// Persist custom manual drag order for open todos (and optional cross-pin-boundary state update).
    pub fn reorder_open_todos(
        &self,
        ordered_ids: &[String],
        updated_pin: Option<(&str, bool)>,
    ) -> Result<()> {
        if ordered_ids.is_empty() && updated_pin.is_none() {
            return Ok(());
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.connect()?;
        let tx = conn.transaction()?;

        if let Some((pin_id, pin_val)) = updated_pin {
            tx.execute(
                "UPDATE todos SET pinned = ?1, updated_at = ?2 WHERE id = ?3 AND status = 'open'",
                params![if pin_val { 1 } else { 0 }, now, pin_id],
            )?;
        }

        // Preserve any open items not present in `ordered_ids` (e.g. when reordering within a filtered project tab)
        // by rewriting sort_order across the full merged open list, or spacing the provided subset cleanly.
        let mut stmt = tx.prepare(
            "SELECT id, sort_order FROM todos WHERE status = 'open' ORDER BY pinned DESC, sort_order ASC, created_at DESC",
        )?;
        let existing: Vec<(String, f64)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        drop(stmt);

        let id_set: HashSet<&str> = ordered_ids.iter().map(String::as_str).collect();
        let mut ordered_iter = ordered_ids.iter();
        let mut merged_ids: Vec<String> = Vec::with_capacity(existing.len());
        for (eid, _) in &existing {
            if id_set.contains(eid.as_str()) {
                if let Some(next_id) = ordered_iter.next() {
                    merged_ids.push(next_id.clone());
                }
            } else {
                merged_ids.push(eid.clone());
            }
        }
        for rest in ordered_iter {
            merged_ids.push(rest.clone());
        }

        for (idx, id) in merged_ids.iter().enumerate() {
            let order_val = (idx as f64) * 1000.0;
            tx.execute(
                "UPDATE todos SET sort_order = ?1 WHERE id = ?2 AND status = 'open'",
                params![order_val, id],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    pub fn complete_todo(
        &self,
        id: &str,
        by: ActorKind,
        reason: &str,
        source: Option<String>,
    ) -> Result<Todo> {
        let existing = self
            .get_todo(id)?
            .ok_or_else(|| CoreError::NotFound(id.to_string()))?;

        let clean_reason = reason.trim();
        if by == ActorKind::Ai && clean_reason.is_empty() {
            return Err(CoreError::InvalidInput(
                "AI 划掉待办时必须填写一句清晰的完结原因 (reason)".into(),
            ));
        }
        let final_reason = if clean_reason.is_empty() {
            "手动划掉".to_string()
        } else {
            clean_reason.to_string()
        };

        if existing.status == TodoStatus::Done {
            return Ok(existing);
        }

        let now = Utc::now().to_rfc3339();
        let unread = match by {
            ActorKind::Ai => UnreadEvent::AiCompleted,
            ActorKind::Manual => UnreadEvent::None,
        };

        let conn = self.connect()?;
        conn.execute(
            "UPDATE todos
             SET status = 'done',
                 completed_by = ?1,
                 completed_reason = ?2,
                 completed_source = ?3,
                 unread_event = ?4,
                 completed_at = ?5,
                 updated_at = ?5
             WHERE id = ?6",
            params![
                by.as_str(),
                final_reason,
                clean_opt(source),
                unread.as_str(),
                now,
                id
            ],
        )?;

        self.get_todo(id)?
            .ok_or_else(|| CoreError::NotFound(id.to_string()))
    }

    pub fn reopen_todo(&self, id: &str) -> Result<Todo> {
        let _existing = self
            .get_todo(id)?
            .ok_or_else(|| CoreError::NotFound(id.to_string()))?;
        let now = Utc::now().to_rfc3339();
        let conn = self.connect()?;
        conn.execute(
            "UPDATE todos
             SET status = 'open',
                 completed_by = NULL,
                 completed_reason = NULL,
                 completed_source = NULL,
                 completed_at = NULL,
                 unread_event = 'none',
                 updated_at = ?1
             WHERE id = ?2",
            params![now, id],
        )?;
        self.get_todo(id)?
            .ok_or_else(|| CoreError::NotFound(id.to_string()))
    }

    pub fn delete_todo(&self, id: &str) -> Result<bool> {
        let conn = self.connect()?;
        let affected = conn.execute("DELETE FROM todos WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn clear_unread(&self) -> Result<usize> {
        let conn = self.connect()?;
        let affected = conn.execute(
            "UPDATE todos SET unread_event = 'none' WHERE unread_event != 'none'",
            [],
        )?;
        Ok(affected)
    }

    pub fn clear_history(&self) -> Result<usize> {
        let cutoff = local_today_start_utc().to_rfc3339();
        let conn = self.connect()?;
        let affected = conn.execute(
            "DELETE FROM todos WHERE status = 'done' AND (completed_at IS NULL OR completed_at < ?1)",
            params![cutoff],
        )?;
        Ok(affected)
    }

    pub fn export_markdown(&self) -> Result<String> {
        let snap = self.snapshot()?;
        let mut md = String::new();
        let date = Local::now().format("%Y-%m-%d %H:%M");
        md.push_str(&format!("# EasyTodo 导出（{date}）\n\n"));

        md.push_str(&format!("## 未完成（{}）\n\n", snap.open.len()));
        if snap.open.is_empty() {
            md.push_str("_暂无未完成待办_\n\n");
        } else {
            for t in &snap.open {
                let pin = if t.pinned { "[置顶] " } else { "" };
                let proj = t
                    .project
                    .as_deref()
                    .map(|p| format!(" `#{p}`"))
                    .unwrap_or_default();
                md.push_str(&format!("- [ ] {pin}{}{proj}\n", t.title));
                if let Some(note) = t.note.as_deref() {
                    md.push_str(&format!("  - 备注：{note}\n"));
                }
            }
            md.push('\n');
        }

        md.push_str(&format!("## 今日已完结（{}）\n\n", snap.today_done.len()));
        for t in &snap.today_done {
            let tag = if t.completed_by == Some(ActorKind::Ai) {
                "[AI] "
            } else {
                ""
            };
            let reason = t.completed_reason.as_deref().unwrap_or("已完结");
            md.push_str(&format!("- [x] ~~{}~~ — {tag}{reason}\n", t.title));
        }
        md.push('\n');

        if !snap.history.is_empty() {
            md.push_str(&format!("## 历史已完结（{}）\n\n", snap.history.len()));
            for t in &snap.history {
                let tag = if t.completed_by == Some(ActorKind::Ai) {
                    "[AI] "
                } else {
                    ""
                };
                let reason = t.completed_reason.as_deref().unwrap_or("已完结");
                md.push_str(&format!("- [x] ~~{}~~ — {tag}{reason}\n", t.title));
            }
            md.push('\n');
        }

        Ok(md)
    }

    pub fn export_json(&self) -> Result<String> {
        let all = self.list_todos(&ListTodosFilter {
            status: Some("all".into()),
            limit: Some(1000),
            ..Default::default()
        })?;
        Ok(serde_json::to_string_pretty(&all)?)
    }
}

fn ensure_sort_order_column(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(todos)")?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<_>>()?;
    drop(stmt);

    if !cols.iter().any(|c| c == "sort_order") {
        conn.execute_batch("ALTER TABLE todos ADD COLUMN sort_order REAL NOT NULL DEFAULT 0;")?;
        // Backfill existing open todos in their current visual order so migration is seamless
        let mut q = conn.prepare(
            "SELECT id FROM todos WHERE status = 'open' ORDER BY pinned DESC, created_at DESC",
        )?;
        let ids: Vec<String> = q
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        drop(q);
        for (idx, id) in ids.iter().enumerate() {
            conn.execute(
                "UPDATE todos SET sort_order = ?1 WHERE id = ?2",
                params![(idx as f64) * 1000.0, id],
            )?;
        }
    }

    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_todos_status_pinned_sort
            ON todos(status, pinned DESC, sort_order ASC, created_at DESC);",
    )?;
    Ok(())
}

fn next_top_sort_order(conn: &Connection, pinned: bool) -> Result<f64> {
    let min_order: Option<f64> = conn.query_row(
        "SELECT MIN(sort_order) FROM todos WHERE status = 'open' AND pinned = ?1",
        params![if pinned { 1 } else { 0 }],
        |row| row.get(0),
    )?;
    Ok(min_order.unwrap_or(1000.0) - 1000.0)
}

fn insert_todo_conn(
    conn: &Connection,
    title: &str,
    project: Option<String>,
    note: Option<String>,
    pinned: bool,
    created_by: ActorKind,
    created_source: Option<String>,
) -> Result<Todo> {
    let id = ulid::Ulid::new().to_string();
    let now = Utc::now().to_rfc3339();
    let unread = match created_by {
        ActorKind::Ai => UnreadEvent::AiCreated,
        ActorKind::Manual => UnreadEvent::None,
    };
    let sort_order = next_top_sort_order(conn, pinned)?;

    conn.execute(
        "INSERT INTO todos (
            id, title, project, note, pinned, sort_order, status,
            created_by, created_source, unread_event, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7, ?8, ?9, ?10, ?10)",
        params![
            id,
            title,
            project,
            note,
            if pinned { 1 } else { 0 },
            sort_order,
            created_by.as_str(),
            created_source,
            unread.as_str(),
            now
        ],
    )?;

    Ok(Todo {
        id,
        title: title.to_string(),
        project,
        note,
        pinned,
        status: TodoStatus::Open,
        created_by,
        created_source,
        completed_by: None,
        completed_reason: None,
        completed_source: None,
        unread_event: unread,
        created_at: now.clone(),
        updated_at: now,
        completed_at: None,
    })
}

fn find_similar_open_conn(
    conn: &Connection,
    title: &str,
    project: Option<&str>,
) -> Result<Option<Todo>> {
    let norm_new = normalize_for_match(title);
    if norm_new.is_empty() {
        return Ok(None);
    }

    let mut stmt = conn.prepare(
        "SELECT * FROM todos WHERE status = 'open' ORDER BY created_at DESC LIMIT 200",
    )?;
    let candidates = stmt
        .query_map([], TodoStore::row_to_todo)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let proj_norm = project.unwrap_or("").trim().to_lowercase();
    for item in candidates {
        let item_proj = item.project.as_deref().unwrap_or("").trim().to_lowercase();
        if item_proj != proj_norm {
            continue;
        }
        let norm_old = normalize_for_match(&item.title);
        if norm_old == norm_new {
            return Ok(Some(item));
        }
        if similarity_ratio(&norm_old, &norm_new) >= 0.85 {
            return Ok(Some(item));
        }
    }
    Ok(None)
}

fn normalize_non_empty(raw: &str, field: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidInput(format!("{field}不能为空")));
    }
    Ok(trimmed.to_string())
}

fn clean_opt(opt: Option<String>) -> Option<String> {
    opt.and_then(|s| {
        let t = s.trim().to_string();
        if t.is_empty() { None } else { Some(t) }
    })
}

fn normalize_for_match(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation() && !"，。、！？：；（）【】《》“”‘’".contains(*c))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn similarity_ratio(a: &str, b: &str) -> f64 {
    let chars_a: Vec<char> = a.chars().collect();
    let chars_b: Vec<char> = b.chars().collect();
    if chars_a.len() < 4 || chars_b.len() < 4 {
        return if a == b { 1.0 } else { 0.0 };
    }
    let bigrams = |chars: &[char]| -> HashSet<(char, char)> {
        chars.windows(2).map(|w| (w[0], w[1])).collect()
    };
    let set_a = bigrams(&chars_a);
    let set_b = bigrams(&chars_b);
    let inter = set_a.intersection(&set_b).count();
    let union = set_a.union(&set_b).count();
    if union == 0 {
        0.0
    } else {
        inter as f64 / union as f64
    }
}

fn local_today_start_utc() -> DateTime<Utc> {
    let today = Local::now().date_naive();
    let naive = today.and_hms_opt(0, 0, 0).expect("valid midnight");
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(Utc::now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn crud_dedupe_and_complete_reopen() {
        let dir = tempdir().unwrap();
        let store = TodoStore::open(dir.path().join("easytodo.db")).unwrap();

        let r1 = store
            .add_todo(NewTodoInput {
                title: "修复登录超时自动重试逻辑".into(),
                project: Some("work-api".into()),
                note: Some("auth.rs 504 未退避".into()),
                pinned: true,
                created_by: ActorKind::Ai,
                created_source: Some("claude-code".into()),
                allow_duplicate: false,
            })
            .unwrap();
        assert!(r1.created);
        assert_eq!(r1.todo.unread_event, UnreadEvent::AiCreated);

        // Duplicate detection in same project
        let dup = store
            .add_todo(NewTodoInput {
                title: "修复登录超时自动重试逻辑！".into(),
                project: Some("work-api".into()),
                created_by: ActorKind::Ai,
                ..Default::default()
            })
            .unwrap();
        assert!(!dup.created);
        assert_eq!(dup.todo.id, r1.todo.id);

        // AI complete requires non-empty reason
        assert!(store
            .complete_todo(&r1.todo.id, ActorKind::Ai, "   ", None)
            .is_err());

        let done = store
            .complete_todo(
                &r1.todo.id,
                ActorKind::Ai,
                "已在 auth.rs 补齐指数退避重试并通过单测",
                Some("t3-code".into()),
            )
            .unwrap();
        assert_eq!(done.status, TodoStatus::Done);
        assert_eq!(done.completed_by, Some(ActorKind::Ai));
        assert_eq!(done.unread_event, UnreadEvent::AiCompleted);

        let snap = store.snapshot().unwrap();
        assert_eq!(snap.open.len(), 0);
        assert_eq!(snap.today_done.len(), 1);
        assert_eq!(snap.unread_count, 1);

        // Reopen restores to open
        let reopened = store.reopen_todo(&r1.todo.id).unwrap();
        assert_eq!(reopened.status, TodoStatus::Open);
        assert!(reopened.completed_reason.is_none());

        // Clear unread and export
        store.clear_unread().unwrap();
        let md = store.export_markdown().unwrap();
        assert!(md.contains("修复登录超时自动重试逻辑"));
    }

    #[test]
    fn batch_add_and_project_counts() {
        let dir = tempdir().unwrap();
        let store = TodoStore::open(dir.path().join("easytodo.db")).unwrap();
        let res = store
            .batch_add_todos(
                vec![
                    NewTodoInput {
                        title: "提供新分页接口字段".into(),
                        project: Some("work-api".into()),
                        ..Default::default()
                    },
                    NewTodoInput {
                        title: "提供新分页接口字段".into(),
                        project: Some("work-api".into()),
                        ..Default::default()
                    },
                    NewTodoInput {
                        title: "确认测试服务器续费".into(),
                        project: None,
                        ..Default::default()
                    },
                ],
                ActorKind::Ai,
                Some("screenshot".into()),
                false,
            )
            .unwrap();
        assert_eq!(res.created.len(), 2);
        let projects = store.list_projects().unwrap();
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].project, "work-api");
        assert_eq!(projects[0].open_count, 1);
    }

    #[test]
    fn reorder_and_pin_preserve_order() {
        let dir = tempdir().unwrap();
        let store = TodoStore::open(dir.path().join("reorder.db")).unwrap();

        let t1 = store
            .add_todo(NewTodoInput {
                title: "第一项".into(),
                ..Default::default()
            })
            .unwrap()
            .todo;
        let t2 = store
            .add_todo(NewTodoInput {
                title: "第二项".into(),
                ..Default::default()
            })
            .unwrap()
            .todo;
        let t3 = store
            .add_todo(NewTodoInput {
                title: "第三项".into(),
                ..Default::default()
            })
            .unwrap()
            .todo;

        // Default: newest on top (t3, t2, t1)
        let snap = store.snapshot().unwrap();
        assert_eq!(
            snap.open.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec![t3.id.as_str(), t2.id.as_str(), t1.id.as_str()]
        );

        // Drag reorder to (t1, t3, t2)
        store
            .reorder_open_todos(&[t1.id.clone(), t3.id.clone(), t2.id.clone()], None)
            .unwrap();
        let snap2 = store.snapshot().unwrap();
        assert_eq!(
            snap2.open.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec![t1.id.as_str(), t3.id.as_str(), t2.id.as_str()]
        );

        // Pin t2 -> rises to #1
        store
            .update_todo(UpdateTodoInput {
                id: t2.id.clone(),
                pinned: Some(true),
                ..Default::default()
            })
            .unwrap();
        let snap3 = store.snapshot().unwrap();
        assert_eq!(
            snap3.open.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec![t2.id.as_str(), t1.id.as_str(), t3.id.as_str()]
        );
        assert!(snap3.open[0].pinned);

        // Drag t3 above pinned t2 -> adopts pinned=true and stays at #1
        store
            .reorder_open_todos(
                &[t3.id.clone(), t2.id.clone(), t1.id.clone()],
                Some((&t3.id, true)),
            )
            .unwrap();
        let snap4 = store.snapshot().unwrap();
        assert_eq!(
            snap4.open.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec![t3.id.as_str(), t2.id.as_str(), t1.id.as_str()]
        );
        assert!(snap4.open[0].pinned);
        assert!(snap4.open[1].pinned);
        assert!(!snap4.open[2].pinned);
    }
}
