use serde_json::{json, Value};

/// Structured compatibility fields survive anyhow context without parsing text.
#[derive(Debug)]
pub enum Detail {
    Batch(usize),
}
impl std::fmt::Display for Detail {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Batch(index) => write!(f, "Batch operation {index} failed"),
        }
    }
}
impl std::error::Error for Detail {}

pub fn response(error: &anyhow::Error) -> Value {
    let mut value = json!({"error":format!("{error:#}")});
    if let Some(detail) = error.downcast_ref::<Detail>() {
        match detail {
            Detail::Batch(index) => value["operationIndex"] = json!(index),
        }
    }
    value
}
