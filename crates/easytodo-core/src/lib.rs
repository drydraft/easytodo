pub mod db;
pub mod error;
pub mod integrators;
pub mod ipc;
pub mod model;
pub mod paths;

pub const EMBEDDED_SKILL_MD: &str = include_str!("../../../skills/easytodo/SKILL.md");

pub use db::TodoStore;
pub use error::{CoreError, Result};
pub use model::*;
