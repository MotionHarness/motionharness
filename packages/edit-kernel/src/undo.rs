use super::{document, library, number, object, string};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone)]
struct Patch {
    path: Vec<String>,
    before: Option<Value>,
    after: Option<Value>,
}
#[derive(Clone)]
struct Entry {
    patches: Vec<Patch>,
    assets: Vec<Value>,
    summary: Value,
}
#[derive(Default, Clone)]
pub struct History {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
    epoch: u64,
}
pub struct Prepared {
    pub document: Value,
    direction: String,
    epoch: u64,
}

fn default_binding(path: &[String]) -> bool {
    (path.len() == 2 && path[0] == "followDefaults")
        || (path.len() == 4 && path[0] == "instances" && path[2] == "followDefaults")
}

fn diff(before: &Value, after: &Value, path: &[String]) -> Result<Vec<Patch>> {
    let (before, after) = (object(before)?, object(after)?);
    let mut keys = before.keys().cloned().collect::<Vec<_>>();
    keys.extend(
        after
            .keys()
            .filter(|key| !before.contains_key(*key))
            .cloned(),
    );
    let mut patches = Vec::new();
    for key in keys {
        if path.is_empty() && key == "revision" {
            continue;
        }
        let (a, b) = (before.get(&key), after.get(&key));
        if a == b {
            continue;
        }
        let mut next = path.to_vec();
        next.push(key);
        if next.last().is_some_and(|key| key == "followDefaults")
            && (path.is_empty() || path.len() == 2 && path[0] == "instances")
            && a.is_some_and(Value::is_array) && b.is_some_and(Value::is_array)
        {
            let bindings = |keys: &Value| Value::Object(keys.as_array().unwrap().iter()
                .filter_map(|key| Some((key.as_str()?.to_owned(), key.clone()))).collect());
            patches.extend(diff(&bindings(a.unwrap()), &bindings(b.unwrap()), &next)?);
        } else if a.is_some_and(Value::is_object) && b.is_some_and(Value::is_object) {
            patches.extend(diff(a.unwrap(), b.unwrap(), &next)?);
        } else {
            patches.push(Patch {
                path: next,
                before: a.cloned(),
                after: b.cloned(),
            });
        }
    }
    Ok(patches)
}
fn read<'a>(value: &'a Value, path: &[String]) -> Option<&'a Value> {
    if default_binding(path) {
        let (key, owner) = path.split_last()?;
        return read(value, owner)?.as_array()?.iter().find(|item| *item == key);
    }
    let mut value = value;
    for name in path {
        value = value.as_object()?.get(name)?;
    }
    Some(value)
}
fn logical(path: &[String]) -> Vec<String> {
    if path.len() >= 2 && path[0] == "timeMarkers" {
        path[..2].to_vec()
    } else if path.len() == 2 && path[0] == "followDefaults" {
        vec!["values".into(), path[1].clone()]
    } else if path.len() >= 4
        && path[0] == "instances"
        && ["values", "tracks", "drivers", "followDefaults"].contains(&path[2].as_str())
    {
        vec![
            path[0].clone(),
            path[1].clone(),
            "parameter".into(),
            path[3].clone(),
        ]
    } else {
        path.to_vec()
    }
}
fn overlaps(a: &[String], b: &[String]) -> bool {
    let (a, b) = (logical(a), logical(b));
    a.iter().zip(&b).all(|(a, b)| a == b)
}
fn linearize(document: &Value, schema: &Value) -> Value {
    let mut copy = document.clone();
    for instance in copy["instances"].as_object_mut().unwrap().values_mut() {
        for track in instance["tracks"].as_object_mut().unwrap().values_mut() {
            for key in track["keyframes"].as_array_mut().unwrap() {
                key["easing"] = json!("linear");
            }
        }
        let component = instance["componentId"].as_str().unwrap().to_owned();
        for (name, field) in schema["components"][&component]["parameters"]
            .as_object()
            .unwrap()
        {
            if field["kind"] == "effects" {
                for effect in instance["values"][name].as_array_mut().unwrap() {
                    if let Some(tracks) = effect.get_mut("tracks").and_then(Value::as_object_mut) {
                        for track in tracks.values_mut() {
                            for key in track["keyframes"].as_array_mut().unwrap() {
                                key["easing"] = json!("linear");
                            }
                        }
                    }
                }
            }
        }
    }
    copy
}
fn frame_state(document: &Value, schema: &Value) -> Result<Value> {
    if crate::standard::is_standard(document) { return Ok(json!({})); }
    let mut frames = serde_json::Map::new();
    for (id, instance) in object(&document["instances"])? {
        for (name, track) in object(&instance["tracks"])? {
            frames.insert(json!([id, name]).to_string(), track["keyframes"].clone());
        }
        for (name, field) in
            object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
        {
            if field["kind"] == "effects" {
                for effect in instance["values"][name].as_array().unwrap() {
                    if let Some(tracks) = effect.get("tracks") {
                        for (key, track) in object(tracks)? {
                            frames.insert(
                                json!([id, name, effect["id"], key]).to_string(),
                                track["keyframes"].clone(),
                            );
                        }
                    }
                }
            }
        }
    }
    Ok(Value::Object(frames))
}
fn validate_history(document: &Value, schema: &Value) -> Result<()> {
    if crate::standard::is_standard(document) { crate::standard::audio_config(schema, document)?; Ok(()) }
    else { document::validate(document, schema) }
}
impl History {
    pub fn estimated_memory_bytes(&self) -> usize {
        fn heap(value: &Value) -> usize {
            match value {
                Value::String(text) => text.capacity(),
                Value::Array(items) => items.capacity() * std::mem::size_of::<Value>()
                    + items.iter().map(heap).sum::<usize>(),
                Value::Object(fields) => fields.len()
                    * (2 * std::mem::size_of::<(String, Value)>() + 24)
                    + fields.iter().map(|(key, value)| key.capacity() + heap(value)).sum::<usize>(),
                _ => 0,
            }
        }
        std::mem::size_of::<Self>()
            + (self.undo.capacity() + self.redo.capacity()) * std::mem::size_of::<Entry>()
            + self.undo.iter().chain(&self.redo).map(|entry| {
                entry.patches.capacity() * std::mem::size_of::<Patch>()
                    + entry.patches.iter().map(|patch| {
                        patch.path.capacity() * std::mem::size_of::<String>()
                            + patch.path.iter().map(String::capacity).sum::<usize>()
                            + patch.before.iter().chain(&patch.after).map(heap).sum::<usize>()
                    }).sum::<usize>()
                    + entry.assets.capacity() * std::mem::size_of::<Value>()
                    + entry.assets.iter().map(heap).sum::<usize>()
                    + heap(&entry.summary)
            }).sum::<usize>()
    }
    pub fn read(&self) -> Value {
        json!({"undo":self.undo.len(),"redo":self.redo.len()})
    }
    pub fn entries(&self) -> Value {
        let mut entries = Vec::new();
        for (index, entry) in self.undo.iter().enumerate() {
            let mut item = entry.summary.clone();
            item["undone"] = json!(false);
            item["current"] = json!(index + 1 == self.undo.len());
            entries.push(item);
        }
        for entry in self.redo.iter().rev() {
            let mut item = entry.summary.clone();
            item["undone"] = json!(true);
            item["current"] = json!(false);
            entries.push(item);
        }
        json!(entries)
    }
    pub fn clear(&mut self) {
        self.undo.clear();
        self.redo.clear();
        self.epoch += 1;
    }
    pub fn retained_assets(&self) -> Vec<Value> {
        let mut assets = serde_json::Map::new();
        for entry in self.undo.iter().chain(&self.redo) {
            for asset in &entry.assets {
                assets.insert(asset["$asset"].as_str().unwrap().into(), asset.clone());
            }
        }
        assets.into_values().collect()
    }
    pub fn record(
        &mut self,
        before: &Value,
        after: &Value,
        schema: &Value,
        studio: bool,
    ) -> Result<()> {
        self.record_edit(before, after, schema, studio, false)
    }
    pub fn record_marker_completion(&mut self, before: &Value, after: &Value, schema: &Value) -> Result<()> {
        self.record_edit(before, after, schema, false, true)
    }
    fn record_edit(&mut self, before: &Value, after: &Value, schema: &Value, studio: bool, confirmation: bool) -> Result<()> {
        let patches = diff(before, after, &[])?;
        if patches.is_empty() {
            return Ok(());
        }
        self.epoch += 1;
        let confirmation = confirmation && !studio
            && patches.iter().all(|patch| matches!(patch.path[0].as_str(), "timeMarkers" | "markerTypes" | "version"));
        if studio || confirmation {
            let mut seen = HashSet::new();
            let mut parameters = Vec::new();
            for patch in &patches {
                let path = &patch.path;
                if crate::standard::is_standard(after) && path.len() >= 2 && matches!(path[0].as_str(), "values" | "followDefaults") {
                    if let Some(field) = schema["parameters"].get(&path[1]) {
                        let label = field["label"].as_str().unwrap_or(&path[1]);
                        if seen.insert(label.to_owned()) {
                            parameters.push(json!(label));
                        }
                    }
                    continue;
                }
                if path.len() < 4 || path[0] != "instances" {
                    continue;
                }
                let instance = after["instances"]
                    .get(&path[1])
                    .unwrap_or(&before["instances"][&path[1]]);
                let field = &schema["components"][string(&instance["componentId"])?]["parameters"]
                    [&path[3]];
                if !field.is_null() && seen.insert(field["label"].to_string()) {
                    parameters.push(field["label"].clone());
                }
            }
            let curves_only =
                patches.iter().all(|patch| {
                    patch.path.len() > 2
                        && patch.path[0] == "instances"
                        && ["tracks", "values"].contains(&patch.path[2].as_str())
                }) && diff(&linearize(before, schema), &linearize(after, schema), &[])?.is_empty();
            let before_names = document::instance_names(before, schema)?;
            let after_names = document::instance_names(after, schema)?;
            let renamed = patches.iter().any(|patch| {
                patch.path.len() > 2
                    && patch.path[0] == "instances"
                    && patch.path[2] == "name"
                    && before_names.get(&patch.path[1]) != after_names.get(&patch.path[1])
            });
            if renamed {
                for patch in &patches {
                    if patch.path.len() > 2
                        && patch.path[0] == "instances"
                        && patch.path[2] == "name"
                        && before_names.get(&patch.path[1]) != after_names.get(&patch.path[1])
                    {
                        if let Some(name) = after_names.get(&patch.path[1]).and_then(Value::as_str)
                        {
                            if seen.insert(name.to_owned()) {
                                parameters.push(json!(name));
                            }
                        }
                    }
                }
            }
            let reordered = patches.iter().any(|patch| {
                if patch.path.len() < 4 || patch.path[0] != "instances" || patch.path[2] != "values"
                {
                    return false;
                }
                let component = before["instances"][&patch.path[1]]["componentId"]
                    .as_str()
                    .unwrap_or("");
                if schema["components"][component]["parameters"][&patch.path[3]]["kind"]
                    != "component-list"
                {
                    return false;
                }
                let ids = |value: &Option<Value>| {
                    value.as_ref().and_then(Value::as_array).map(|items| {
                        let mut ids = items
                            .iter()
                            .map(|item| item["$instance"].as_str().unwrap_or("").to_owned())
                            .collect::<Vec<_>>();
                        ids.sort();
                        ids
                    })
                };
                let old = ids(&patch.before);
                old.is_some() && old == ids(&patch.after)
            });
            let label = if confirmation {
                "Agent 确认 AI 标记"
            } else if curves_only {
                "调整关键帧曲线"
            } else if patches.iter().any(|patch| patch.path[0] == "title") {
                "重命名工程"
            } else if renamed {
                "重命名图层"
            } else if reordered {
                "调整排列顺序"
            } else if patches.iter().any(|patch| patch.path[0] == "layerOrder") {
                "调整前后遮挡"
            } else if patches.iter().any(|patch| patch.path[0] == "audio") {
                "编辑音频片段"
            } else if patches.iter().any(|patch| patch.path[0] == "settings") {
                "修改工程设置"
            } else if patches
                .iter()
                .any(|patch| patch.path.get(2).is_some_and(|key| key == "timing"))
            {
                "调整图层时间范围"
            } else if patches
                .iter()
                .any(|patch| patch.path.get(2).is_some_and(|key| key == "visible"))
            {
                "切换画面可见性"
            } else if patches
                .iter()
                .any(|patch| patch.path.get(2).is_some_and(|key| key == "tracks"))
                || frame_state(before, schema)? != frame_state(after, schema)?
            {
                "修改关键帧"
            } else if patches
                .iter()
                .any(|patch| patch.path[0] == "instances" && patch.path.len() == 2)
            {
                "调整组件"
            } else if patches.iter().any(|patch| patch.path[0] == "assetLibrary") {
                "整理素材"
            } else {
                "修改参数"
            };
            let mut assets = library::retained(before, schema, &[])?;
            assets.extend(library::retained(after, schema, &[])?);
            self.undo.push(Entry{patches,assets,summary:json!({"id":self.epoch.to_string(),"timestamp":crate::now(),"source":if studio {"ui"} else {"agent"},"label":label,"parameters":parameters})});
            if self.undo.len() > 100 {
                self.undo.remove(0);
            }
            self.redo.clear();
        } else {
            let keep = |entry: &Entry| {
                !entry.patches.iter().any(|old| {
                    patches
                        .iter()
                        .any(|change| overlaps(&old.path, &change.path))
                })
            };
            self.undo.retain(keep);
            self.redo.retain(keep);
        }
        Ok(())
    }
    pub fn prepare(&self, direction: &str, document: &Value, schema: &Value) -> Result<Prepared> {
        let stack = match direction {
            "undo" => &self.undo,
            "redo" => &self.redo,
            _ => bail!("Invalid undo direction"),
        };
        let entry = stack
            .last()
            .with_context(|| format!("Nothing to {direction}"))?;
        validate_history(document, schema)?;
        let mut next = document.clone();
        for patch in &entry.patches {
            let (expected, replacement) = if direction == "undo" {
                (&patch.after, &patch.before)
            } else {
                (&patch.before, &patch.after)
            };
            if read(document, &patch.path) != expected.as_ref() {
                bail!("Undo target changed; history cannot overwrite current work");
            }
            if default_binding(&patch.path) {
                let name = patch.path.last().unwrap();
                let (owner, fields) = if patch.path.len() == 2 {
                    (&mut next, &schema["parameters"])
                } else {
                    let instance = &mut next["instances"][&patch.path[1]];
                    let fields = &schema["components"][string(&instance["componentId"])?]["parameters"];
                    (instance, fields)
                };
                if replacement.is_some() {
                    document::link_default(owner, object(fields)?, name);
                } else {
                    document::unfollow_default(owner, name);
                }
                continue;
            }
            let mut target = &mut next;
            for name in &patch.path[..patch.path.len() - 1] {
                target = target
                    .get_mut(name)
                    .filter(|value| value.is_object())
                    .context("Undo target no longer exists")?;
            }
            let target = target
                .as_object_mut()
                .context("Undo target no longer exists")?;
            let name = patch.path.last().unwrap();
            if let Some(value) = replacement {
                target.insert(name.clone(), value.clone());
            } else {
                target.shift_remove(name);
            }
        }
        next["revision"] = json!((number(&document["revision"])? + 1.0) as u64);
        validate_history(&next, schema)?;
        Ok(Prepared {
            document: next,
            direction: direction.into(),
            epoch: self.epoch,
        })
    }
    pub fn seek(&mut self, id: &str, document: &Value, schema: &Value) -> Result<Value> {
        let mut target = self.clone();
        let in_undo = target.undo.iter().any(|entry| entry.summary["id"] == id);
        let in_redo = target.redo.iter().any(|entry| entry.summary["id"] == id);
        if !in_undo && !in_redo {
            bail!("History entry changed; inspect the latest edits before restoring");
        }
        let mut next = document.clone();
        if in_undo {
            while target.undo.last().is_some_and(|entry| entry.summary["id"] != id) {
                let prepared = target.prepare("undo", &next, schema)?;
                next = prepared.document.clone();
                target.commit(prepared)?;
            }
        } else {
            while target.undo.last().is_none_or(|entry| entry.summary["id"] != id) {
                let prepared = target.prepare("redo", &next, schema)?;
                next = prepared.document.clone();
                target.commit(prepared)?;
            }
        }
        if next != *document {
            next["revision"] = json!((number(&document["revision"])? + 1.0) as u64);
            validate_history(&next, schema)?;
        }
        *self = target;
        Ok(next)
    }
    pub fn commit(&mut self, prepared: Prepared) -> Result<()> {
        if self.epoch != prepared.epoch {
            bail!("Undo history changed before commit");
        }
        let (source, destination) = if prepared.direction == "undo" {
            (&mut self.undo, &mut self.redo)
        } else {
            (&mut self.redo, &mut self.undo)
        };
        let entry = source.pop().context("Undo history changed before commit")?;
        destination.push(entry);
        self.epoch += 1;
        Ok(())
    }
}
