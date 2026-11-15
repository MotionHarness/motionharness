//! JSON boundary used by browser bindings. Native callers use the same functions directly.
use crate::{bake, commands, component, document, number, string, table, undo, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};

/// Stateful undo histories owned by a browser host. Handles stay valid until
/// disposed; the WebAssembly instance is single-threaded.
static HISTORIES: Mutex<(u32, BTreeMap<u32, undo::History>)> = Mutex::new((0, BTreeMap::new()));

fn histories() -> MutexGuard<'static, (u32, BTreeMap<u32, undo::History>)> {
    HISTORIES.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
fn insert_history(history: undo::History) -> Value {
    let mut store = histories();
    store.0 = store.0.checked_add(1).expect("history handle space");
    let handle = store.0;
    store.1.insert(handle, history);
    json!(handle)
}
fn with_history<T>(input: &Value, run: impl FnOnce(&mut undo::History) -> Result<T>) -> Result<T> {
    let handle = input["handle"]
        .as_u64()
        .and_then(|handle| u32::try_from(handle).ok())
        .context("History handle must be a positive integer")?;
    let mut store = histories();
    run(store.1.get_mut(&handle).context("Unknown or disposed history handle")?)
}

fn history(input: &Value, operation: &str) -> Result<Value> {
    let schema = &input["schema"];
    let document = &input["document"];
    match operation {
        "historyCreate" => Ok(insert_history(undo::History::default())),
        "historyClone" => {
            let copy = with_history(input, |history| Ok(history.clone()))?;
            Ok(insert_history(copy))
        }
        "historyDispose" => {
            let handle = input["handle"].as_u64().context("History handle must be a positive integer")?;
            if let Ok(handle) = u32::try_from(handle) {
                histories().1.remove(&handle);
            }
            Ok(Value::Null)
        }
        "historyRecord" => with_history(input, |history| {
            history.record(&input["before"], &input["after"], schema, input["studio"].as_bool().unwrap_or(false))?;
            Ok(Value::Null)
        }),
        "historyRecordMarkerCompletion" => with_history(input, |history| {
            history.record_marker_completion(&input["before"], &input["after"], schema)?;
            Ok(Value::Null)
        }),
        // Prepare and commit run in one call, so the epoch cannot change between them.
        "historyStep" => with_history(input, |history| {
            let prepared = history.prepare(string(&input["direction"])?, document, schema)?;
            let next = prepared.document.clone();
            history.commit(prepared)?;
            Ok(next)
        }),
        "historySeek" => with_history(input, |history| {
            let id = input["id"].as_str().filter(|id| !id.is_empty()).context("History entry ID is required")?;
            history.seek(id, document, schema)
        }),
        "historyRead" => with_history(input, |history| Ok(json!({"undoHistory":history.read(),"editHistory":history.entries()}))),
        "historyClear" => with_history(input, |history| {
            history.clear();
            Ok(Value::Null)
        }),
        "historyRetainedAssets" => with_history(input, |history| Ok(json!(history.retained_assets()))),
        "historyEstimatedMemory" => with_history(input, |history| Ok(json!(history.estimated_memory_bytes()))),
        _ => bail!("Unknown editing kernel operation"),
    }
}

pub fn execute(input: &Value) -> Result<Value> {
    let schema = &input["schema"];
    let document = &input["document"];
    match string(&input["operation"])? {
        "create" => document::create(schema, &input["initial"]),
        "validate" => {
            document::validate(document, schema)?;
            Ok(Value::Null)
        }
        "validateParameter" => {
            values::parameter(&input["field"], &input["value"], string(&input["path"])?)?;
            Ok(Value::Null)
        }
        "parseTable" => Ok(json!(table::parse(
            string(&input["text"])?,
            string(&input["delimiter"])?.chars().next().unwrap_or(',')
        )?)),
        "localTime" => Ok(json!(crate::animation::local_time(
            document,
            schema,
            string(&input["instanceId"])?,
            number(&input["time"])?
        )?)),
        "timeBreakpoints" => Ok(json!(crate::time_remap::project_breaks(document,schema,string(&input["instanceId"])?)?)),
        "timeRemapInputRange" => Ok(crate::time_remap::input_domain(document,schema,string(&input["instanceId"])?)?.map(|r|json!({"start":r.start,"end":r.end})).unwrap_or(Value::Null)),
        "audioReparentCapabilities" => crate::audio::reparent_capabilities(document,schema,string(&input["instanceId"])?),
        "timeEditCapability" => Ok(match crate::retime::require_timing_editable(document, schema, string(&input["instanceId"])?) {
            Ok(()) => json!({"editable":true}),
            Err(error) => json!({"editable":false,"readOnlyReason":error.to_string()}),
        }),
        "retimeModel"=>crate::retime::model(document,schema,string(&input["instanceId"])?),
        "projectTimeIntervals" => Ok(crate::time_remap::intervals_json(crate::time_remap::project_intervals_window(
            document,schema,string(&input["instanceId"])?,
            crate::time_remap::Interval{start:number(&input["start"])?,end:number(&input["end"])?},
            input["inputSpace"].as_bool().unwrap_or(false),!input["includeInactive"].as_bool().unwrap_or(false),
        )?)),
        "projectTimeIntervalsBatch" => crate::time_remap::project_intervals_batch(document, schema, &input["requests"]),
        "selection" => Ok(json!(crate::selection::resolve(
            document,
            schema,
            &input["request"]
        )?)),
        "markers"=>crate::markers::list(document,schema,&input["request"]),
        "keyframes" => crate::selection::list(document, schema),
        "names" => Ok(Value::Object(crate::document::instance_names(
            document, schema,
        )?)),
        "validateLibrary" => {
            values::library(&input["library"])?;
            Ok(Value::Null)
        }
        "assetUsages" => Ok(json!(crate::library::usages(
            document,
            schema,
            input["sources"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(&[])
        )?)),
        "retainedAssets" => Ok(json!(crate::library::retained(
            document,
            schema,
            input["sources"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(&[])
        )?)),
        "validateLibraryRemoval" => {
            crate::library::validate_removal(
                &input["before"],
                &input["after"],
                input["sources"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(&[]),
            )?;
            Ok(Value::Null)
        }
        "mutateWithReceipt" => {
            let mut occurrences = Vec::new();
            let next = commands::apply_with_occurrences(document, schema, string(&input["command"])?, &input["request"], &mut occurrences)?;
            Ok(json!({"document":next,"keyframeOccurrences":occurrences}))
        }
        "componentApply" => component::apply(
            document,
            schema,
            &input["request"],
            &input["operations"],
            // A malformed control must not widen the edit to action scope.
            match &input["control"] {
                Value::Null => None,
                control => Some(string(control).context("A declared component control is required")?),
            },
        ),
        "bakePlan" => Ok(json!(bake::plan(document, schema, &input["request"])?)),
        "bakeApply" => bake::apply(document, schema, &input["request"], &input["samples"]),
        operation if operation.starts_with("history") => history(input, operation),
        "mutate" => commands::apply(
            document,
            schema,
            string(&input["command"])?,
            &input["request"],
        ),
        _ => bail!("Unknown editing kernel operation"),
    }
}

pub fn response(input: &[u8]) -> Vec<u8> {
    let result = serde_json::from_slice(input)
        .map_err(anyhow::Error::from)
        .and_then(|input| execute(&input));
    let mut response = match result {
        Ok(result) => json!({"result":result}),
        Err(error) => crate::errors::response(&error),
    };
    crate::normalize_numbers(&mut response);
    serde_json::to_vec(&response).expect("JSON kernel response")
}
