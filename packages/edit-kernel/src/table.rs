use super::{commands, document, number, object, string, uuid, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

pub fn parse(text: &str, delimiter: char) -> Result<Vec<Vec<String>>> {
    if ![',', '\t'].contains(&delimiter) {
        bail!("Expected CSV or TSV text");
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let mut chars = text.chars().peekable();
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let (mut quoted, mut closed) = (false, false);
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cell.push('"');
                    chars.next();
                } else {
                    quoted = false;
                    closed = true;
                }
            } else {
                cell.push(c);
            }
        } else if c == delimiter {
            row.push(std::mem::take(&mut cell));
            closed = false;
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut cell));
            rows.push(std::mem::take(&mut row));
            closed = false;
        } else if closed {
            bail!(
                "Unexpected text after quoted cell at row {}",
                rows.len() + 1
            );
        } else if c == '"' {
            if !cell.is_empty() {
                bail!("Unexpected quote at row {}", rows.len() + 1);
            }
            quoted = true;
        } else {
            cell.push(c);
        }
    }
    if quoted {
        bail!("Unterminated quoted cell");
    }
    if !row.is_empty() || !cell.is_empty() || closed || !text.ends_with(['\r', '\n']) {
        row.push(cell);
        rows.push(row);
    }
    Ok(rows)
}
pub(crate) fn identity_key(value: &Value) -> Result<String> {
    if let Some(text) = value.as_str() {
        Ok(format!("string:{text}"))
    } else {
        let value = number(value)?;
        Ok(format!("number:{}", if value == 0.0 { 0.0 } else { value }))
    }
}
fn parse_rows(
    field: &Value,
    columns: &Map<String, Value>,
    identity_name: &str,
    request: &Value,
) -> Result<Vec<(String, Map<String, Value>)>> {
    if request.get("rows").is_some() == request.get("text").is_some() {
        bail!("Provide exactly one of rows or text");
    }
    let mapping = request
        .get("columns")
        .filter(|value| !value.is_null())
        .map(object)
        .transpose()?;
    if let Some(mapping) = mapping {
        let mut seen = HashSet::new();
        for value in mapping.values() {
            if !seen.insert(string(value)?) {
                bail!("Column mapping must be one-to-one");
            }
        }
    }
    let column = |header: &str| -> Result<(String, &Value)> {
        let target = match mapping {
            Some(mapping) => string(
                mapping
                    .get(header)
                    .with_context(|| format!("Unknown or non-scalar table column: {header}"))?,
            )?,
            None => header,
        };
        let field = columns
            .get(target)
            .with_context(|| format!("Unknown or non-scalar table column: {header}"))?;
        if !matches!(
            field["kind"].as_str(),
            Some("text" | "color" | "number" | "boolean" | "select")
        ) {
            bail!("Unknown or non-scalar table column: {header}");
        }
        Ok((target.into(), field))
    };
    if let Some(mapping) = mapping {
        for header in mapping.keys() {
            column(header)?;
        }
    }
    let input = if let Some(text) = request.get("text") {
        let delimiter = request
            .get("delimiter")
            .map(string)
            .transpose()?
            .unwrap_or(",");
        if ![",", "\t"].contains(&delimiter) {
            bail!("Expected CSV or TSV text");
        }
        let parsed = parse(string(text)?, delimiter.chars().next().unwrap())?;
        let headers = parsed
            .first()
            .context("CSV/TSV requires unique nonempty column headers")?;
        let mut seen = HashSet::new();
        for header in headers {
            if header.trim().is_empty() || !seen.insert(header) {
                bail!("CSV/TSV requires unique nonempty column headers");
            }
            column(header)?;
        }
        parsed
            .iter()
            .skip(1)
            .enumerate()
            .map(|(index, cells)| {
                if cells.len() != headers.len() {
                    bail!(
                        "Row {} has {} cells; expected {}",
                        index + 1,
                        cells.len(),
                        headers.len()
                    );
                }
                Ok(Value::Object(
                    headers
                        .iter()
                        .zip(cells)
                        .map(|(name, value)| (name.clone(), json!(value)))
                        .collect(),
                ))
            })
            .collect::<Result<Vec<_>>>()?
    } else {
        request["rows"]
            .as_array()
            .context("Table rows must be an array")?
            .clone()
    };
    let mut identities = HashSet::new();
    let mut rows = Vec::new();
    for (index, row) in input.iter().enumerate() {
        let row = (|| -> Result<(String, Map<String, Value>)> {
            let mut values = Map::new();
            for (header, raw) in object(row)? {
                let (name, field) = column(header)?;
                let mut value = raw.clone();
                if request.get("text").is_some() {
                    if let Some(raw) = raw.as_str() {
                        if field["kind"] == "number" {
                            let number = raw
                                .trim()
                                .parse::<f64>()
                                .with_context(|| format!("Invalid numeric cell: {header}"))?;
                            if !number.is_finite() {
                                bail!("Invalid numeric cell: {header}");
                            }
                            value = json!(number);
                        }
                        if field["kind"] == "boolean" {
                            let raw = raw.trim().to_lowercase();
                            if !["true", "false"].contains(&raw.as_str()) {
                                bail!("Invalid boolean cell: {header}");
                            }
                            value = json!(raw == "true");
                        }
                    }
                }
                values::parameter(field, &value, header)?;
                values.insert(name, value);
            }
            let value = values.get(identity_name).context("Missing row identity")?;
            if value.as_str().is_some_and(|value| value.trim().is_empty()) {
                bail!("Missing row identity");
            }
            let key = identity_key(value)?;
            if !identities.insert(key.clone()) {
                bail!("Duplicate row identity");
            }
            Ok((key, values))
        })()
        .with_context(|| format!("Table row {}", index + 1))?;
        rows.push(row);
    }
    if (rows.len() as f64) < field["minItems"].as_f64().unwrap_or(0.0)
        || (rows.len() as f64) > field["maxItems"].as_f64().unwrap_or(f64::INFINITY)
    {
        bail!("Imported row count violates collection bounds");
    }
    Ok(rows)
}
pub(crate) fn import_standard(
    document: &mut Value,
    field: &Value,
    name: &str,
    request: &Value,
) -> Result<()> {
    if field["kind"] != "table" {
        bail!("Table import requires a table parameter");
    }
    let columns = object(&field["columns"])?;
    let identity_name = string(&field["identity"])?;
    if request
        .get("identity")
        .is_some_and(|value| value != identity_name)
    {
        bail!("A stable text/number identity column is required");
    }
    let rows = parse_rows(field, columns, identity_name, request)?;
    let original = document["values"][name]
        .as_array()
        .context("Invalid table value")?;
    let previous = original
        .iter()
        .map(|row| Ok((identity_key(&row[identity_name])?, row)))
        .collect::<Result<HashMap<_, _>>>()?;
    let mut result = Vec::with_capacity(rows.len());
    for (key, values) in rows {
        let mut merged = if let Some(old) = previous.get(&key) {
            object(old)?.clone()
        } else {
            columns
                .iter()
                .map(|(col_name, col_field)| (col_name.clone(), col_field["default"].clone()))
                .collect()
        };
        merged.extend(values);
        result.push(Value::Object(merged));
    }
    document["values"][name] = Value::Array(result);
    Ok(())
}
pub fn import(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let id = string(&request["instanceId"])?;
    let name = string(&request["parameter"])?;
    let field = commands::field(document, schema, id, name)?.clone();
    if !matches!(field["kind"].as_str(), Some("table" | "component-list")) {
        bail!("Table import requires a table or component-list parameter");
    }
    let columns = if field["kind"] == "table" {
        object(&field["columns"])?
    } else {
        object(&schema["components"][string(&field["componentId"])?]["parameters"])?
    };
    let identity_name = if field["kind"] == "table" {
        string(&field["identity"])?
    } else {
        string(&request["identity"])?
    };
    let identity_field = columns
        .get(identity_name)
        .context("A stable text/number identity column is required")?;
    if !matches!(identity_field["kind"].as_str(), Some("text" | "number"))
        || identity_field["animatable"] == true
        || field["kind"] == "table"
            && request
                .get("identity")
                .is_some_and(|value| value != identity_name)
    {
        bail!("A stable text/number identity column is required");
    }
    let rows = parse_rows(&field, columns, identity_name, request)?;
    if field["kind"] == "component-list" {
        document::initialize_names(document, schema)?;
    }
    let original = document["instances"][id]["values"][name]
        .as_array()
        .unwrap()
        .clone();
    let mut sibling_names = if field["kind"] == "component-list" {
        original
            .iter()
            .map(|reference| {
                document["instances"][reference["$instance"].as_str().unwrap()]["name"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let mut result = Vec::new();
    if field["kind"] == "table" {
        let previous = original
            .iter()
            .map(|row| Ok((identity_key(&row["values"][identity_name])?, row)))
            .collect::<Result<HashMap<_, _>>>()?;
        for (key, values) in rows {
            let old = previous.get(&key);
            let mut merged = if let Some(old) = old {
                object(&old["values"])?.clone()
            } else {
                columns
                    .iter()
                    .map(|(name, field)| (name.clone(), field["default"].clone()))
                    .collect()
            };
            merged.extend(values);
            result.push(
                json!({"id":old.map(|old|old["id"].clone()).unwrap_or_else(uuid),"values":merged}),
            );
        }
    } else {
        let mut previous = HashMap::new();
        for reference in &original {
            let child = string(&reference["$instance"])?;
            let cell = &document["instances"][child]["values"][identity_name];
            let key = identity_key(cell)?;
            if cell.as_str().is_some_and(|text| text.trim().is_empty())
                || previous.insert(key, child.to_owned()).is_some()
            {
                bail!("Existing list has missing or duplicate identities; repair before importing");
            }
        }
        let mut retained = HashSet::new();
        for (key, values) in rows {
            let child = if let Some(child) = previous.get(&key) {
                retained.insert(child.clone());
                for (name, value) in &values {
                    if document["instances"][child]["tracks"].get(name).is_some()
                        && document["instances"][child]["values"][name] != *value
                    {
                        bail!("Import cannot overwrite animated column {name}; edit its keys explicitly");
                    }
                }
                child.clone()
            } else {
                let (child, child_name) = commands::instantiate_list_item(
                    document,
                    schema,
                    &field,
                    &json!({}),
                    &sibling_names,
                )?;
                sibling_names.push(child_name);
                child
            };
            for (name, value) in &values {
                if document::computed(&document["instances"][&child], schema, name)
                    && document["instances"][&child]["values"][name] != *value
                {
                    bail!("Import cannot overwrite computed output: {name}");
                }
            }
            for col_name in values.keys() {
                document::unfollow_default(&mut document["instances"][&child], col_name);
            }
            document["instances"][&child]["values"]
                .as_object_mut()
                .unwrap()
                .extend(values);
            result.push(json!({"$instance":child}));
        }
        let removed = original
            .iter()
            .filter_map(|reference| {
                let id = reference["$instance"].as_str().unwrap();
                (!retained.contains(id)).then(|| id.to_owned())
            })
            .collect::<Vec<_>>();
        commands::remove_subtrees(document, schema, removed)?;
    }
    document["instances"][id]["values"][name] = json!(result);
    Ok(())
}
