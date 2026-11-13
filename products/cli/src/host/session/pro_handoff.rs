use super::*;

impl Session {
    /// Publishing a result only links a verified, prepared Pro project. It never
    /// converts source or manufactures editing contracts on the Agent's behalf.
    pub(super) async fn prepare_pro_handoff(self: &Arc<Self>, input: &Value) -> Result<Value> {
        let handoff = &input["handoff"];
        let directory = PathBuf::from(domain::string(&handoff["project"])?);
        if !directory.is_absolute() { bail!("Pro handoff project must be an absolute directory"); }
        let directory = fs::canonicalize(directory).context("Pro destination is unavailable")?;
        let manager = self.manager.upgrade().context("Daemon is stopping")?;
        if directory != self.root { manager.open(&directory).await?; }
        let target = if directory == self.root { self.clone() } else {
            manager.sessions.lock().await.get(&directory).cloned().context("Pro destination did not open")?
        };
        let state = target.prepare_current().await?;
        if state["schema"]["projectType"] == "standard" || state["document"]["instances"].is_null() { bail!("Handoff destination must be a Pro project"); }
        if state["sourceCurrent"] != true || state["preparing"] == true || state.get("documentConflict").is_some() {
            bail!("Prepare and verify the Pro destination before completing its markers");
        }
        let ids = handoff["instanceIds"].as_array().filter(|ids| !ids.is_empty()).context("Provide the created editable instanceIds")?;
        let mut seen = HashSet::new();
        for id in ids {
            let id = domain::string(id)?;
            if !seen.insert(id) || state["document"]["instances"].get(id).is_none() { bail!("Unknown or duplicate Pro result instance: {id}"); }
        }
        let requests = input["completions"].as_array().filter(|items| !items.is_empty()).context("Provide the completed Pro marker requests")?;
        let source = self.active.read().await.clone().context("Source is preparing")?;
        for request in requests {
            let id = domain::string(&request["id"])?;
            let marker = source.state["document"]["timeMarkers"].get(id)
                .with_context(|| format!("Unknown Pro request marker: {id}. Read mh marker list and copy its exact id and requestVersion."))?;
            if marker["intent"]["kind"] != "pro-edit" {
                bail!("Marker {id} is not a Pro editing request. Read mh marker list and use a marker with intent.kind pro-edit.");
            }
            if marker["requestVersion"] != request["requestVersion"] { bail!("Pro request changed; read it again: {id}"); }
        }
        if let Some(previous) = crate::pro_handoff::read(&self.root, &source.state["document"])? {
            if previous["directory"] != json!(directory) { bail!("Continue editing the existing Pro destination instead of creating another fork"); }
        }
        let time = handoff.get("time").cloned().unwrap_or_else(|| {
            source.state["document"]["timeMarkers"][requests[0]["id"].as_str().unwrap()]["start"].as_f64().map_or(json!(0), |time|json!(time))
        });
        let time = domain::number(&time)?;
        if !time.is_finite() || time < 0.0 || time > domain::number(&state["document"]["settings"]["duration"])? { bail!("Pro handoff time is outside the destination"); }
        Ok(json!({"version":1,"sourceProject":self.root,"directory":directory,"instanceIds":ids,"time":time,
            "requests":requests.iter().map(|item|json!({"id":item["id"],"requestVersion":item["requestVersion"]})).collect::<Vec<_>>(),"targetBuildId":state["buildId"],"targetRevision":state["document"]["revision"]}))
    }
}
