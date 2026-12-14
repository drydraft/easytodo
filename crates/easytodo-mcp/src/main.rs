use easytodo_core::{
    ActorKind, IpcEvent, ListTodosFilter, NewTodoInput, Todo, TodoStore, UpdateTodoInput,
};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

const SERVER_INSTRUCTIONS: &str = "EasyTodo 是用户的本地 Windows 桌面待办工具。\
在项目中开始实质性任务或完成一轮改动收尾前，可轻量调用 list_todos(status='open', project=<当前项目名>) 核对未完成待办；\
确认本轮确实解决并验证通过某条待办时，调用 complete_todo 自动划掉并附一句简洁明确的完结原因；\
用户发来消息截图或口头要求记待办时，先避免重复再使用 add_todo 或 batch_add_todos 写入（把背景细节放入 note）。";

fn main() {
    let store = match TodoStore::open_default() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("easytodo-mcp failed to open database: {e}");
            std::process::exit(1);
        }
    };

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line in stdin.lock().lines() {
        let Ok(raw) = line else {
            break;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {e}") }
                });
                let _ = writeln!(out, "{err_resp}");
                let _ = out.flush();
                continue;
            }
        };

        if let Some(resp) = handle_request(&store, &req, |event| {
            let _ = easytodo_core::ipc::notify_desktop(&event);
        }) {
            let _ = writeln!(out, "{resp}");
            let _ = out.flush();
        }
    }
}

// Only the stdio entry point connects mutations to the user's desktop.
fn handle_request(store: &TodoStore, req: &Value, notify: impl FnOnce(IpcEvent)) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or(Value::Null);

    // Notifications carry no id and expect no JSON-RPC response
    let is_notification = id.is_none();

    match method {
        "initialize" => {
            let req_ver = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2024-11-05");
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": {
                    "protocolVersion": req_ver,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "easytodo",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": SERVER_INSTRUCTIONS
                }
            }))
        }
        "notifications/initialized" | "notifications/cancelled" => None,
        "ping" => {
            if is_notification {
                return None;
            }
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap(),
                "result": {}
            }))
        }
        "tools/list" => {
            if is_notification {
                return None;
            }
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap(),
                "result": {
                    "tools": tool_definitions()
                }
            }))
        }
        "tools/call" => {
            if is_notification {
                return None;
            }
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            let result = match execute_tool(store, tool_name, &args, notify) {
                Ok(payload) => json!({
                    "content": [{
                        "type": "text",
                        "text": serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into())
                    }],
                    "isError": false
                }),
                Err(msg) => json!({
                    "content": [{
                        "type": "text",
                        "text": msg
                    }],
                    "isError": true
                }),
            };

            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap(),
                "result": result
            }))
        }
        _ => {
            if is_notification {
                return None;
            }
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap(),
                "error": {
                    "code": -32601,
                    "message": format!("Method not found: {method}")
                }
            }))
        }
    }
}

fn compact_todo(t: &Todo) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("id".into(), json!(t.id));
    obj.insert("title".into(), json!(t.title));
    if let Some(p) = &t.project {
        obj.insert("project".into(), json!(p));
    }
    if let Some(n) = &t.note {
        obj.insert("note".into(), json!(n));
    }
    if t.pinned {
        obj.insert("pinned".into(), json!(true));
    }
    obj.insert("status".into(), json!(t.status.as_str()));
    if let Some(r) = &t.completed_reason {
        obj.insert("completed_reason".into(), json!(r));
    }
    if let Some(at) = &t.completed_at {
        obj.insert("completed_at".into(), json!(at));
    }
    Value::Object(obj)
}

fn execute_tool(
    store: &TodoStore,
    name: &str,
    args: &Value,
    notify: impl FnOnce(IpcEvent),
) -> Result<Value, String> {
    match name {
        "list_todos" => {
            let filter = ListTodosFilter {
                status: args
                    .get("status")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                project: args
                    .get("project")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                query: args
                    .get("query")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                limit: args
                    .get("limit")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize),
            };
            let items = store.list_todos(&filter).map_err(|e| e.to_string())?;
            Ok(json!({
                "count": items.len(),
                "todos": items.iter().map(compact_todo).collect::<Vec<_>>()
            }))
        }
        "list_projects" => {
            let projects = store.list_projects().map_err(|e| e.to_string())?;
            Ok(json!({ "projects": projects }))
        }
        "add_todo" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少必填参数 title".to_string())?
                .to_string();
            let input = NewTodoInput {
                title,
                project: args
                    .get("project")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                note: args
                    .get("note")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                pinned: args.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false),
                created_by: ActorKind::Ai,
                created_source: args
                    .get("source")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                allow_duplicate: args
                    .get("allow_duplicate")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
            };
            let res = store.add_todo(input).map_err(|e| e.to_string())?;
            if res.created {
                notify(IpcEvent {
                    event_type: "todo_created".into(),
                    todo_ids: vec![res.todo.id.clone()],
                    summary: res.todo.title.clone(),
                    reason: res.todo.note.clone(),
                    project: res.todo.project.clone(),
                    source: res.todo.created_source.clone(),
                    count: 1,
                });
            }
            Ok(json!({
                "created": res.created,
                "duplicate_note": res.duplicate_note,
                "todo": compact_todo(&res.todo)
            }))
        }
        "batch_add_todos" => {
            let arr = args
                .get("items")
                .and_then(|v| v.as_array())
                .ok_or_else(|| "缺少必填数组参数 items".to_string())?;
            let default_source = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let allow_duplicate = args
                .get("allow_duplicate")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            let mut items = Vec::with_capacity(arr.len());
            for entry in arr {
                let title = entry
                    .get("title")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "items 中存在缺少 title 的条目".to_string())?
                    .to_string();
                items.push(NewTodoInput {
                    title,
                    project: entry
                        .get("project")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    note: entry
                        .get("note")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    pinned: entry.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false),
                    created_by: ActorKind::Ai,
                    created_source: default_source.clone(),
                    allow_duplicate,
                });
            }

            let res = store
                .batch_add_todos(items, ActorKind::Ai, default_source.clone(), allow_duplicate)
                .map_err(|e| e.to_string())?;

            if !res.created.is_empty() {
                let first = &res.created[0];
                let summary = if res.created.len() > 1 {
                    format!("新增 {} 条 · {}", res.created.len(), first.title)
                } else {
                    first.title.clone()
                };
                notify(IpcEvent {
                    event_type: "todo_created".into(),
                    todo_ids: res.created.iter().map(|t| t.id.clone()).collect(),
                    summary,
                    reason: first.note.clone(),
                    project: first.project.clone(),
                    source: default_source,
                    count: res.created.len(),
                });
            }

            Ok(json!({
                "created_count": res.created.len(),
                "skipped_duplicate_count": res.skipped_duplicates.len(),
                "created": res.created.iter().map(compact_todo).collect::<Vec<_>>(),
                "skipped_duplicates": res.skipped_duplicates.iter().map(compact_todo).collect::<Vec<_>>()
            }))
        }
        "complete_todo" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少必填参数 id".to_string())?;
            let reason = args
                .get("reason")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少必填参数 reason（请用一句话说明完结原因）".to_string())?;
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let done = store
                .complete_todo(id, ActorKind::Ai, reason, source.clone())
                .map_err(|e| e.to_string())?;

            notify(IpcEvent {
                event_type: "todo_completed".into(),
                todo_ids: vec![done.id.clone()],
                summary: done.title.clone(),
                reason: done.completed_reason.clone(),
                project: done.project.clone(),
                source,
                count: 1,
            });

            Ok(json!({
                "completed": true,
                "todo": compact_todo(&done)
            }))
        }
        "reopen_todo" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少必填参数 id".to_string())?;
            let todo = store.reopen_todo(id).map_err(|e| e.to_string())?;
            notify(IpcEvent {
                event_type: "todo_reopened".into(),
                todo_ids: vec![todo.id.clone()],
                summary: todo.title.clone(),
                reason: None,
                project: todo.project.clone(),
                source: None,
                count: 1,
            });
            Ok(json!({
                "reopened": true,
                "todo": compact_todo(&todo)
            }))
        }
        "update_todo" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少必填参数 id".to_string())?
                .to_string();
            let project = if args.get("project").is_some() {
                Some(args.get("project").and_then(|v| v.as_str()).map(|s| s.to_string()))
            } else {
                None
            };
            let note = if args.get("note").is_some() {
                Some(args.get("note").and_then(|v| v.as_str()).map(|s| s.to_string()))
            } else {
                None
            };
            let todo = store
                .update_todo(UpdateTodoInput {
                    id,
                    title: args
                        .get("title")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    project,
                    note,
                    pinned: args.get("pinned").and_then(|v| v.as_bool()),
                })
                .map_err(|e| e.to_string())?;

            notify(IpcEvent {
                event_type: "todo_updated".into(),
                todo_ids: vec![todo.id.clone()],
                summary: todo.title.clone(),
                reason: None,
                project: todo.project.clone(),
                source: None,
                count: 1,
            });
            Ok(json!({ "todo": compact_todo(&todo) }))
        }
        "delete_todo" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少必填参数 id".to_string())?;
            let deleted = store.delete_todo(id).map_err(|e| e.to_string())?;
            if deleted {
                notify(IpcEvent {
                    event_type: "todo_deleted".into(),
                    todo_ids: vec![id.to_string()],
                    summary: String::new(),
                    reason: None,
                    project: None,
                    source: None,
                    count: 1,
                });
            }
            Ok(json!({ "deleted": deleted, "id": id }))
        }
        other => Err(format!("未知工具: {other}")),
    }
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_todos",
            "description": "查询 EasyTodo 待办列表（默认返回未完成待办，按置顶和时间排序）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["open", "done", "all"],
                        "description": "筛选状态，默认 open"
                    },
                    "project": {
                        "type": "string",
                        "description": "按项目/标签筛选，传 __none__ 表示未分类"
                    },
                    "query": {
                        "type": "string",
                        "description": "按标题、备注、项目或完结原因模糊搜索"
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "description": "返回最大条数，默认 200"
                    }
                }
            }
        },
        {
            "name": "list_projects",
            "description": "列出当前存在未完成待办的项目标签及计数，便于保持项目命名统一",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "add_todo",
            "description": "新建单条待办；默认自动检测同项目高度相似的未完成项避免重复",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "title": { "type": "string", "description": "精简明确的待办标题" },
                    "project": { "type": "string", "description": "可选项目/标签名（建议填当前仓库名）" },
                    "note": { "type": "string", "description": "可选简短备注（如消息发送人、截图上下文或技术细节）" },
                    "pinned": { "type": "boolean", "description": "是否置顶，默认 false" },
                    "source": { "type": "string", "description": "可选来源标识（如 screenshot / claude-code / t3-code）" },
                    "allow_duplicate": { "type": "boolean", "description": "是否允许跳过重复检测强行新建，默认 false" }
                }
            }
        },
        {
            "name": "batch_add_todos",
            "description": "批量新建多条待办（专为消息截图/聊天记录拆解多条待办设计，合并触发 1 条桌面提醒不刷屏）",
            "inputSchema": {
                "type": "object",
                "required": ["items"],
                "properties": {
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "required": ["title"],
                            "properties": {
                                "title": { "type": "string" },
                                "project": { "type": "string" },
                                "note": { "type": "string" },
                                "pinned": { "type": "boolean" }
                            }
                        }
                    },
                    "source": { "type": "string", "description": "可选来源标识（如 screenshot）" },
                    "allow_duplicate": { "type": "boolean" }
                }
            }
        },
        {
            "name": "complete_todo",
            "description": "自动划掉（完结）已处理完成的待办；必须填写一句清晰的完结原因，桌面任务栏和提示条会即时反馈并支持一键撤销",
            "inputSchema": {
                "type": "object",
                "required": ["id", "reason"],
                "properties": {
                    "id": { "type": "string", "description": "待办 ID" },
                    "reason": { "type": "string", "description": "必填：一句简明清晰的完结原因（说明做了什么及验证结果）" },
                    "source": { "type": "string", "description": "可选完结来源会话/工具名" }
                }
            }
        },
        {
            "name": "reopen_todo",
            "description": "撤销完结，将已划掉的待办恢复为未完成",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string", "description": "待办 ID" }
                }
            }
        },
        {
            "name": "update_todo",
            "description": "局部更新待办标题、项目标签、备注或置顶状态",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" },
                    "title": { "type": "string" },
                    "project": { "type": ["string", "null"] },
                    "note": { "type": ["string", "null"] },
                    "pinned": { "type": "boolean" }
                }
            }
        },
        {
            "name": "delete_todo",
            "description": "永久删除指定待办（仅在用户明确要求删除时使用，普通完成请用 complete_todo）",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" }
                }
            }
        }
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn mcp_protocol_full_flow() {
        let dir = tempdir().unwrap();
        let store = TodoStore::open(dir.path().join("mcp.db")).unwrap();

        let mut events = Vec::new();
        let mut capture = |event| events.push(event);

        let init = handle_request(
            &store,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-03-26" }
            }),
            &mut capture,
        )
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "easytodo");

        // Notification returns None
        assert!(handle_request(
            &store,
            &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            &mut capture,
        )
        .is_none());

        // Tools list has exactly 8 tools
        let tools_resp = handle_request(
            &store,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            &mut capture,
        )
        .unwrap();
        assert_eq!(tools_resp["result"]["tools"].as_array().unwrap().len(), 8);

        // Add todo
        let add_resp = handle_request(
            &store,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "add_todo",
                    "arguments": {
                        "title": "验证 MCP 端到端协议",
                        "project": "easytodo",
                        "note": "含自动划掉与撤销"
                    }
                }
            }),
            &mut capture,
        )
        .unwrap();
        assert_eq!(add_resp["result"]["isError"], false);
        let added_json: Value =
            serde_json::from_str(add_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let todo_id = added_json["todo"]["id"].as_str().unwrap().to_string();

        // Complete todo without reason -> isError = true
        let bad_complete = handle_request(
            &store,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "complete_todo",
                    "arguments": { "id": todo_id, "reason": "  " }
                }
            }),
            &mut capture,
        )
        .unwrap();
        assert_eq!(bad_complete["result"]["isError"], true);

        // Complete todo with valid reason
        let ok_complete = handle_request(
            &store,
            &json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "complete_todo",
                    "arguments": {
                        "id": todo_id,
                        "reason": "已通过 MCP 集成测试校验全部 8 个工具"
                    }
                }
            }),
            &mut capture,
        )
        .unwrap();
        assert_eq!(ok_complete["result"]["isError"], false);

        // Reopen & delete
        let reopen = handle_request(
            &store,
            &json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": "reopen_todo", "arguments": { "id": todo_id } }
            }),
            &mut capture,
        )
        .unwrap();
        assert_eq!(reopen["result"]["isError"], false);

        let del = handle_request(
            &store,
            &json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": { "name": "delete_todo", "arguments": { "id": todo_id } }
            }),
            &mut capture,
        )
        .unwrap();
        assert_eq!(del["result"]["isError"], false);

        // Only successful mutations generate events, all for the temporary database.
        let kinds: Vec<_> = events.iter().map(|ev| ev.event_type.as_str()).collect();
        assert_eq!(
            kinds,
            [
                "todo_created",
                "todo_completed",
                "todo_reopened",
                "todo_deleted"
            ]
        );
        assert!(events.iter().all(|ev| ev.todo_ids == [todo_id.as_str()]));
    }
}
