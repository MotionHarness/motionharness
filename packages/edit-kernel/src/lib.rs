//! Shared editing semantics for the native daemon and browser WebAssembly.
pub mod project;
pub mod standard;
pub mod standard_audio;
pub mod animation;
pub mod attached;
pub mod elements;
pub mod bake;
pub mod collections;
pub mod color;
pub mod commands;
pub mod component;
pub mod document;
pub mod deletion;
pub mod effects;
pub mod export_plan;
pub mod geometry;
pub mod library;
pub mod migration;
pub mod markers;
pub mod selection;
pub mod table;
pub mod time_remap;
pub mod time_curve;
pub mod retime;
pub mod undo;
pub mod values;

use anyhow::{Context, Result};
use serde_json::{Map, Value};
pub fn object(value: &Value) -> Result<&Map<String, Value>> {
    value.as_object().context("Expected an object")
}
pub fn string(value: &Value) -> Result<&str> {
    value.as_str().context("Expected a string")
}
pub fn number(value: &Value) -> Result<f64> {
    value
        .as_f64()
        .filter(|n| n.is_finite())
        .context("Expected a finite number")
}
/// Read named request fields without losing the actionable field identity.
pub fn string_field<'a>(request: &'a Value, name: &str) -> Result<&'a str> {
    string(&request[name]).with_context(|| format!("Field '{name}' must be a string"))
}
pub fn number_field(request: &Value, name: &str) -> Result<f64> {
    number(&request[name]).with_context(|| format!("Field '{name}' must be a finite number"))
}
pub fn safe_integer(value: &Value) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)
}
pub fn identity(value: &Value) -> bool {
    value.as_str().is_some_and(|id| {
        !id.is_empty() && !["__proto__", "constructor", "prototype"].contains(&id)
    })
}
pub fn uuid() -> Value {
    #[cfg(not(target_arch = "wasm32"))]
    {
        Value::String(uuid::Uuid::new_v4().to_string())
    }
    #[cfg(target_arch = "wasm32")]
    {
        Value::String(wasm::new_id(false))
    }
}

/// JSON has one number type. Match JSON.stringify for exactly representable
/// integer results (including negative zero), rather than persisting `1.0`.
pub fn normalize_numbers(value: &mut Value) {
    match value {
        Value::Object(values) => values.values_mut().for_each(normalize_numbers),
        Value::Array(values) => values.iter_mut().for_each(normalize_numbers),
        Value::Number(number) if number.is_f64() => {
            let n = number.as_f64().unwrap();
            if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 {
                *value = serde_json::json!(n as i64);
            }
        }
        _ => {}
    }
}

pub mod api;
pub mod errors;
#[cfg(target_arch = "wasm32")]
mod wasm;

pub fn now() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }
    #[cfg(target_arch = "wasm32")]
    {
        wasm::now()
    }
}

pub fn instance_id() -> Value {
    #[cfg(not(target_arch = "wasm32"))]
    {
        uuid()
    }
    #[cfg(target_arch = "wasm32")]
    {
        Value::String(wasm::new_id(true))
    }
}

pub mod audio;
