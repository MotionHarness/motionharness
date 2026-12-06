use super::*;
impl Session {
    pub(super) async fn bridge_route(self: &Arc<Self>, path: &str, request: Request<Body>) -> Result<Response> {
        let operation = path.strip_prefix("/api/bridge/davinci/").context("Invalid bridge route")?.to_owned();
        if !matches!(operation.as_str(), "status" | "send" | "update" | "task" | "cancel" | "edit" | "inspect" | "action-prepare" | "sidebar-guide") {
            return Ok((StatusCode::NOT_FOUND, Json(json!({"code":"BRIDGE_ROUTE_MISSING","message":"Unknown DaVinci bridge operation"}))).into_response());
        }
        if request.method() != "POST" && !(request.method() == "GET" && operation == "status") {
            return Ok((StatusCode::METHOD_NOT_ALLOWED, Json(json!({"message":"Use POST for this bridge operation"}))).into_response());
        }
        let mut input = if request.method() == "GET" { json!({}) } else {
            let bytes = to_bytes(request.into_body(), 1024 * 1024).await?;
            if bytes.is_empty() { json!({}) } else { serde_json::from_slice::<Value>(&bytes)? }
        };
        let object = input.as_object_mut().context("Bridge request must be an object")?;
        // The shared Studio transport adds caller metadata to every request.
        // It is host context, not part of the optional component's strict schema.
        if let Some(origin) = object.remove("origin") {
            if origin != "studio" { bail!("Bridge browser origin must be studio"); }
        }
        // A browser acts only for its host session. Machine installation paths
        // and unrelated source directories are CLI-only parameters.
        for key in ["workspace", "projectPath", "packagePath", "configRoot", "cliPath"] {
            if object.contains_key(key) { bail!("{key} is controlled by the local host"); }
        }
        if operation == "send" { object.insert("projectPath".into(), json!(self.root)); }
        let project = self.root.clone();
        let result = tokio::task::spawn_blocking(move || crate::bridge::request(&operation, Some(&project), input)).await?;
        match result {
            Ok(value) => Ok(Json(value).into_response()),
            Err(error) => {
                if let Some(failure) = error.downcast_ref::<crate::bridge::Failure>() {
                    let code = failure.0["code"].as_str().unwrap_or("");
                    let status = match code { "TASK_MISSING"|"OBJECT_MISSING" => StatusCode::NOT_FOUND, "VERSION_CONFLICT"|"TARGET_OCCUPIED"|"TASK_BUSY" => StatusCode::CONFLICT,
                        "INVALID_REQUEST"|"OUTPUT_SPEC_MISMATCH" => StatusCode::BAD_REQUEST, "CAPABILITY_UNAVAILABLE"|"RESOLVE_UNAVAILABLE" => StatusCode::SERVICE_UNAVAILABLE, _ => StatusCode::INTERNAL_SERVER_ERROR };
                    let mut body = failure.0.clone();
                    body["error"] = failure.0["message"].clone();
                    body["hint"] = failure.0["nextStep"].clone();
                    return Ok((status, Json(body)).into_response());
                }
                Err(error)
            }
        }
    }
}
