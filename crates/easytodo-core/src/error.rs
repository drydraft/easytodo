use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("数据库错误: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("文件读写错误: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON 解析错误: {0}")]
    Json(#[from] serde_json::Error),
    #[error("TOML 解析错误: {0}")]
    Toml(#[from] toml_edit::TomlError),
    #[error("参数无效: {0}")]
    InvalidInput(String),
    #[error("未找到目标记录: {0}")]
    NotFound(String),
    #[error("集成操作失败: {0}")]
    Integration(String),
}

pub type Result<T> = std::result::Result<T, CoreError>;
