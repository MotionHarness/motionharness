//! JSON boundary used by browser bindings. Native callers use the same functions directly.
use crate::{commands, document, number, string, table, values};
use anyhow::{bail, Result};
use serde_json::{json, Value};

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
