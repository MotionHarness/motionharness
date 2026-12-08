use super::*;
use anyhow::Result;
use serde_json::{json, Value};
use std::collections::HashMap;

fn normalize(document: Value) -> Value {
    let mut ids = HashMap::new();
    if let Some(instances) = document["instances"].as_object() {
        for (index, id) in instances.keys().enumerate() {
            ids.insert(id.clone(), format!("instance-{index}"));
        }
    }
    fn visit(value: Value, ids: &mut HashMap<String, String>) -> Value {
        match value {
            Value::String(value) => {
                if let Some(mapped) = ids.get(&value) {
                    return json!(mapped);
                }
                if uuid::Uuid::parse_str(&value).is_ok() {
                    let next = format!("generated-{}", ids.len());
                    ids.insert(value, next.clone());
                    return json!(next);
                }
                json!(value)
            }
            Value::Object(object) => {
                let mut sorted = object.into_iter().collect::<Vec<_>>();
                sorted.sort_by(|a, b| {
                    ids.get(&a.0)
                        .unwrap_or(&a.0)
                        .cmp(ids.get(&b.0).unwrap_or(&b.0))
                });
                Value::Object(
                    sorted
                        .into_iter()
                        .map(|(key, value)| {
                            let key = ids.get(&key).cloned().unwrap_or(key);
                            (key, visit(value, ids))
                        })
                        .collect(),
                )
            }
            Value::Array(array) => {
                Value::Array(array.into_iter().map(|value| visit(value, ids)).collect())
            }
            value => value,
        }
    }
    visit(document, &mut ids)
}

#[test]
fn ignores_legacy_validation_metadata_in_stored_schema() -> Result<()> {
    let vectors: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/domain-contract.json"))?;
    let mut schema = vectors["schema"].clone();
    schema["components"]["root"]["validation"] = json!(true);
    let document = &vectors["document"];
    document::validate(document, &schema)?;
    let edited = commands::apply(document, &schema, "edit", &json!({
        "instanceId": document["rootInstanceId"], "parameter":"title",
        "value":"Legacy schema edit", "expectedRevision":document["revision"]
    }))?;
    document::validate(&edited, &schema)?;
    assert_eq!(edited["instances"][document["rootInstanceId"].as_str().unwrap()]["values"]["title"], "Legacy schema edit");
    assert_eq!(schema["components"]["root"]["outputs"], vectors["schema"]["components"]["root"]["outputs"]);
    Ok(())
}

#[test]
fn preserves_document_and_animation_contract() -> Result<()> {
    let vectors: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/domain-contract.json"))?;
    let (schema, document) = (&vectors["schema"], &vectors["document"]);
    document::validate(document, schema)?;
    let created = document::create(schema, &json!({}))?;
    document::validate(&created, schema)?;
    assert_eq!(
        created["instances"].as_object().unwrap().len(),
        document["instances"].as_object().unwrap().len()
    );
    assert_eq!(
        *values::effect_definitions(),
        vectors["effects"],
        "shared effect declarations drifted"
    );
    for case in vectors["cases"].as_array().unwrap() {
        let result = commands::apply(
            case.get("document").unwrap_or(document),
            schema,
            case["operation"].as_str().unwrap(),
            &case["request"],
        );
        if case.get("error").is_some() {
            assert!(result.is_err(), "expected rejection: {case}");
        } else {
            assert_eq!(
                normalize(result.unwrap_or_else(|error| panic!("{case}: {error:#}"))),
                normalize(case["result"].clone()),
                "operation {}",
                case["operation"]
            );
        }
    }
    for case in vectors["easing"].as_array().unwrap() {
        let result = animation::easing(&case["curve"], number(&case["time"])?)?;
        assert!(
            (result - number(&case["result"])?).abs() < 1e-12,
            "easing mismatch: {case}"
        );
    }
    for case in vectors["loops"].as_array().unwrap() {
        assert_eq!(
            animation::map_time(number(&case["time"])?, Some(&case["loop"]))?,
            number(&case["result"])?
        );
    }
    let mut history = undo::History::default();
    let mut current = document.clone();
    for case in vectors["historyCases"].as_array().unwrap() {
        if let Some(direction) = case["direction"].as_str() {
            let prepared = history.prepare(direction, &current, schema)?;
            current = prepared.document.clone();
            history.commit(prepared)?;
        } else {
            let next = commands::apply(
                &current,
                schema,
                case["operation"].as_str().unwrap(),
                &case["request"],
            )?;
            history.record(&current, &next, schema, case["origin"] == "studio")?;
            current = next;
        }
        assert_eq!(
            normalize(current.clone()),
            normalize(case["result"].clone()),
            "undo document parity"
        );
        assert_eq!(history.read(), case["counts"], "undo counts parity");
        let mut entries = history.entries();
        for entry in entries.as_array_mut().unwrap() {
            entry.as_object_mut().unwrap().shift_remove("timestamp");
        }
        assert_eq!(entries, case["entries"], "undo summary parity");
        assert_eq!(
            json!(history.retained_assets()),
            case["assets"],
            "undo retains originals"
        );
    }
    for case in vectors["exportCases"].as_array().unwrap() {
        let result = export_plan::plan(&schema["settings"], &case["options"]);
        if case.get("error").is_some() {
            assert!(result.is_err(), "export rejection: {case}");
        } else {
            assert_eq!(result?, case["result"], "export plan: {case}");
        }
    }
    for case in vectors["migrationCases"].as_array().unwrap() {
        let result = migration::reconcile(
            document,
            schema,
            &case["next"],
            case["operations"].as_array().unwrap(),
        );
        if case.get("error").is_some() {
            assert!(result.is_err(), "migration rejection: {case}");
        } else {
            assert_eq!(
                normalize(result.unwrap_or_else(|error| panic!("migration {case}: {error:#}"))),
                normalize(case["result"].clone()),
                "migration result"
            );
        }
    }
    eprintln!(
        "Compared {} migration scenarios",
        vectors["migrationCases"].as_array().unwrap().len()
    );
    assert_eq!(selection::list(document, schema)?, vectors["keyframeList"]);
    for case in vectors["capabilityCases"].as_array().unwrap() {
        let mut actual = super::super::capabilities::catalog(
            (!case["state"].is_null()).then_some(&case["state"])
        )?;
        let mut expected = case["result"].clone();
        let actions = actual.as_object_mut().unwrap().shift_remove("actions").unwrap();
        let expected_actions = expected.as_object_mut().unwrap().shift_remove("actions").unwrap();
        assert_eq!(actions.as_array().unwrap().len(), expected_actions.as_array().unwrap().len(), "capability count");
        for (action, expected) in actions.as_array().unwrap().iter().zip(expected_actions.as_array().unwrap()) {
            assert_eq!(action, expected, "capability {}", action["id"]);
        }
        assert_eq!(actual, expected, "capability catalog metadata");
    }
    for case in vectors["descriptions"].as_array().unwrap() {
        assert_eq!(
            super::super::capabilities::describe(
                case["id"].as_str().unwrap(),
                Some(&case["state"]),
                &case["target"]
            )?,
            case["result"],
            "target description {}",
            case["id"]
        );
    }
    for case in vectors["componentCases"].as_array().unwrap() {
        let result = component::apply(
            document,
            schema,
            &case["request"],
            &case["commands"],
            case["control"].as_str(),
        );
        if case.get("error").is_some() {
            assert!(result.is_err(), "component scope rejection: {case}");
        } else {
            assert_eq!(
                normalize(result?),
                normalize(case["result"].clone()),
                "component: {case}"
            );
        }
    }
    for case in vectors["bakeCases"].as_array().unwrap() {
        let result = bake::apply(document, schema, &case["request"], &case["samples"]);
        if case.get("error").is_some() {
            assert!(result.is_err(), "bake rejection: {case}");
        } else {
            let mut times = json!(bake::plan(document, schema, &case["request"])?);
            normalize_numbers(&mut times);
            assert_eq!(times, case["times"]);
            assert_eq!(
                normalize(result?),
                normalize(case["result"].clone()),
                "bake: {case}"
            );
        }
    }
    eprintln!("Compared {} document cases, {} easing samples, {} loop samples, {} undo steps and {} export plans",vectors["cases"].as_array().unwrap().len(),vectors["easing"].as_array().unwrap().len(),vectors["loops"].as_array().unwrap().len(),vectors["historyCases"].as_array().unwrap().len(),vectors["exportCases"].as_array().unwrap().len());
    Ok(())
}

#[test]
fn upstream_layer_names_offsets_and_pixel_anchors() -> Result<()> {
    let vectors: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/domain-contract.json"))?;
    let mut schema = vectors["schema"].clone();
    schema["components"]["root"]["parameters"]["child"].as_object_mut().unwrap().shift_remove("editableTiming");
    let document = document::create(&schema, &json!({}))?;
    let root = document["rootInstanceId"].as_str().unwrap();
    let child = document["instances"][root]["values"]["child"]["$instance"].as_str().unwrap();
    let renamed = commands::apply(&document, &schema, "instance/rename", &json!({"expectedRevision":0,"instanceId":child,"name":"  Layer A  "}))?;
    let mut history = undo::History::default();
    history.record(&document, &renamed, &schema, true)?;
    assert_eq!(history.entries()[0]["label"], "重命名图层");
    assert_eq!(history.entries()[0]["parameters"], json!(["Layer A"]));
    assert_eq!(history.prepare("undo", &renamed, &schema)?.document["instances"], document["instances"]);
    let mut next_schema = schema.clone();
    next_schema["components"]["root"]["parameters"]["child"]["label"] = json!("New source label");
    assert_eq!(migration::reconcile(&renamed, &schema, &next_schema, &[])?["instances"][child]["name"], "Layer A");
    let timed = commands::apply(&document, &schema, "timing", &json!({"expectedRevision":0,"instanceId":child,"timing":{"start":1,"offset":0.5,"duration":1}}))?;
    assert_eq!(animation::local_time(&timed, &schema, child, 1.25)?, 0.75);
    let mut history = undo::History::default();
    history.record(&document, &timed, &schema, true)?;
    assert_eq!(history.entries()[0]["label"], "调整图层时间范围");
    assert_eq!(history.prepare("undo", &timed, &schema)?.document["instances"], document["instances"]);
    assert_eq!(super::super::capabilities::describe("timing", Some(&json!({"document":document,"schema":schema})), &json!({"instanceId":child}))?["available"], true);
    let mut geometry_document = document.clone();
    geometry_document["instances"][root]["tracks"].as_object_mut().unwrap().shift_remove("placement");
    geometry_document["instances"][root]["values"]["placement"] = json!({"x":20,"y":30,"width":100,"height":60,"anchorX":0,"anchorY":0,"rotation":0,"scaleX":1,"scaleY":1,"unit":"px","aspectLocked":false});
    let anchored = geometry::edit(&geometry_document, &schema, &json!({"expectedRevision":0,"instanceId":root,"parameter":"placement","operation":"anchor","anchor":{"x":40,"y":20}}))?;
    assert_eq!(anchored["instances"][root]["values"]["placement"]["x"].as_f64(), Some(20.0));
    assert_eq!(anchored["instances"][root]["values"]["placement"]["y"].as_f64(), Some(30.0));
    Ok(())
}
