//! Ephemeral Studio view state and acknowledged controls, independent of the
//! project document and its history. A control never holds the mutation lock.
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use tokio::sync::oneshot;

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
/// Wait for the existing page reports; this never launches a browser itself.
pub async fn wait_for_browser(studios: &tokio::sync::Mutex<Studios>, cancel: &tokio_util::sync::CancellationToken, url: &str, timeout: std::time::Duration) -> Result<Value> {
    let wait = async {
        loop {
            if cancel.is_cancelled() { bail!("Session closed while waiting for Studio at {url}"); }
            if let Some(state) = studios.lock().await.browser_state(now())? {
                if state["status"] != "opening" { return Ok(state); }
            }
            tokio::select! {
                _ = cancel.cancelled() => bail!("Session closed while waiting for Studio at {url}"),
                _ = tokio::time::sleep(std::time::Duration::from_millis(50)) => {},
            }
        }
    };
    tokio::time::timeout(timeout, wait).await
        .map_err(|_| super::errors::StudioOpenFailure::browser(
            format!("Browser was requested but no controllable Studio connected within {} seconds", timeout.as_secs()), url,
        ))?
}
pub type Completion = oneshot::Receiver<std::result::Result<Value, String>>;
pub const SESSION_RETENTION: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// Only operations that ask the renderer to present/start current work need
/// source preparation. View-only navigation remains usable on a saved preview.
pub fn needs_current_source(operation: &Value) -> bool {
    matches!(operation["type"].as_str(), Some("playback" | "timeline"))
        && matches!(operation["operation"]["type"].as_str(), Some("play" | "seek" | "step"))
}
/// The same work has a nested document revision in host state and a flat one
/// in a view receipt. Keep their field mapping and explicit conditions together.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct WorkVersion<'a> {
    build: &'a Value,
    generation: &'a Value,
    revision: &'a Value,
}
impl<'a> WorkVersion<'a> {
    pub fn project(state: &'a Value) -> Self {
        Self { build: &state["buildId"], generation: &state["generation"], revision: &state["document"]["revision"] }
    }
    pub fn view(state: &'a Value) -> Self {
        Self { build: &state["buildId"], generation: &state["generation"], revision: &state["documentRevision"] }
    }
    fn conditions(self) -> [(&'static str, &'a Value); 3] {
        [("expectedBuildId", self.build), ("expectedGeneration", self.generation), ("expectedDocumentRevision", self.revision)]
    }
    pub fn check(self, request: &Value, message: &str) -> Result<()> {
        for (name, actual) in self.conditions() {
            if request.get(name).is_some_and(|expected| expected != actual) { bail!("{message}"); }
        }
        Ok(())
    }
    pub fn pin(self, request: &mut Value) {
        for (name, value) in self.conditions() { request[name] = value.clone(); }
    }
}
struct Pending {
    command: Value,
    reply: oneshot::Sender<std::result::Result<Value, String>>,
    delivered_at: Option<u64>,
    progress: Option<String>,
}
struct View {
    id: String,
    attachment_id: Option<String>,
    seen: u64,
    state: Option<Value>,
    pending: Option<Pending>,
    resume_transition: bool,
    visibility: Option<String>,
}
#[derive(Default)]
pub struct Studios {
    views: BTreeMap<String, View>,
    last_seen: Option<u64>,
    capture_clients: BTreeSet<String>,
    browser_requested: Option<u64>,
    // Retain attachment fences after release so a delayed attach cannot revive
    // an unmounted view, nor replace its newer StrictMode/remount incarnation.
    attachments: BTreeMap<String, (u64, String)>,
    closed: bool,
}

impl View {
    fn snapshot(&self) -> Value {
        let mut value = json!({"clientId":self.id,"seen":self.seen});
        if let Some(state) = &self.state {
            value["state"] = state.clone();
        }
        if let Some(pending) = &self.pending {
            value["pending"] = pending.command["id"].clone();
        }
        value
    }
    fn finish(&mut self, error: Option<String>) {
        if let Some(pending) = self.pending.take() {
            let result = match error {
                Some(error) => Err(error),
                None => Ok(self.snapshot()),
            };
            let _ = pending.reply.send(result);
        }
    }
}
impl Studios {
    /// Reserve one browser launch while its page is loading. The caller holds
    /// the session's Studios lock, so concurrent opens share the same intent.
    pub fn request_browser(&mut self, time: u64) -> Result<Value> {
        self.active()?;
        if let Some(state) = self.browser_state(time)? {
            if state["status"] != "opening" { self.browser_requested = None; }
            return Ok(state);
        }
        if self.browser_requested.is_some_and(|requested| time.saturating_sub(requested) < 30_000) {
            return Ok(json!({"status":"opening"}));
        }
        self.browser_requested = Some(time);
        Ok(json!({"status":"opened"}))
    }
    pub fn browser_state(&self, time: u64) -> Result<Option<Value>> {
        self.active()?;
        let views: Vec<_> = self.views.values().filter(|view|
            !self.capture_clients.contains(&view.id) && time.saturating_sub(view.seen) <= 15_000
        ).collect();
        Ok(if views.len() > 1 {
            Some(json!({"status":"multiple","message":"Multiple Studios are connected; no additional browser page was opened"}))
        } else { views.first().map(|view| if view.state.is_some() {
            json!({"status":"reused","clientId":view.id,"visibility":view.visibility})
        } else { json!({"status":"opening"}) }) })
    }
    pub fn browser_open_failed(&mut self, time: u64) {
        if self.browser_requested == Some(time) { self.browser_requested = None; }
    }
    pub fn register_capture(&mut self, id: &str, time: u64) -> Result<()> {
        self.register(id, time)?;
        self.capture_clients.insert(id.into());
        Ok(())
    }
    pub fn resume_software_update(&mut self) {
        for view in self.views.values_mut() {
            // Keep resumption until acknowledged, including suspended tabs
            // and a prepare command that completed after its timeout.
            view.resume_transition = true;
            if view.pending.as_ref().is_some_and(|pending| pending.command["operation"]["type"] == "project-transition") {
                view.finish(Some("Software update preparation was cancelled".into()));
            }
        }
    }
    pub fn update_clients(&self, time: u64) -> Result<Vec<String>> {
        self.active()?;
        let mut clients = Vec::new();
        for view in self.views.values().filter(|view| view.attachment_id.is_some() || view.state.is_some()) {
            if view.state.is_none() || time.saturating_sub(view.seen) > 15000 { bail!("Activate all open Studio tabs before updating, or close tabs that are no longer needed"); }
            clients.push(view.id.clone());
        }
        Ok(clients)
    }
    fn valid_id(id: &str) -> Result<()> {
        if id.is_empty() || id.len() > 80 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            bail!("Invalid Studio client ID");
        }
        Ok(())
    }
    fn attachment(input: &Value) -> Result<(&str, u64, &str)> {
        let id = input["clientId"].as_str().context("Studio client ID required")?;
        Self::valid_id(id)?;
        let epoch = input["attachmentEpoch"].as_u64().filter(|epoch| *epoch > 0 && *epoch <= 9_007_199_254_740_991).context("Invalid Studio attachment epoch")?;
        let token = input["attachmentId"].as_str().context("Studio attachment ID required")?;
        uuid::Uuid::parse_str(token).context("Invalid Studio attachment ID")?;
        Ok((id, epoch, token))
    }
    pub fn connected(&self, time: u64) -> bool {
        !self.closed && self.views.values().any(|view| time.saturating_sub(view.seen) <= 15_000)
    }
    /// A fresh heartbeat keeps the entire session alive. Missing heartbeats
    /// receive one grace period, including tabs suspended without pagehide.
    pub fn retained(&self, time: u64) -> bool {
        !self.closed && self.remaining(time).is_some_and(|remaining| !remaining.is_zero())
    }
    /// Latest Studio heartbeat, including pages that have since been closed.
    pub fn last_seen(&self) -> Option<u64> { self.last_seen }
    /// A launched browser page that has not connected yet.
    pub fn awaiting_browser(&self, time: u64) -> bool {
        !self.closed && self.browser_requested.is_some_and(|requested| time.saturating_sub(requested) < 30_000)
    }
    pub fn remaining(&self, time: u64) -> Option<std::time::Duration> {
        self.last_seen.map(|seen| SESSION_RETENTION.saturating_sub(std::time::Duration::from_millis(time.saturating_sub(seen))))
    }
    fn active(&self) -> Result<()> {
        if self.closed {
            bail!("Studio session host is closed");
        }
        Ok(())
    }
    pub fn register(&mut self, id: &str, time: u64) -> Result<()> {
        self.active()?;
        Self::valid_id(id)?;
        if self.views.contains_key(id) {
            bail!("Studio client already registered");
        }
        self.views.insert(
            id.into(),
            View {
                id: id.into(),
                attachment_id: None,
                seen: time,
                state: None,
                pending: None,
                resume_transition: false,
                visibility: None,
            },
        );
        self.last_seen = Some(time);
        Ok(())
    }
    pub fn attach(&mut self, input: &Value, time: u64) -> Result<Value> {
        self.active()?;
        let (id, epoch, token) = Self::attachment(input)?;
        if let Some((current_epoch, current_token)) = self.attachments.get(id) {
            if epoch < *current_epoch || epoch == *current_epoch && token != current_token {
                bail!("Studio attachment changed; attach the current view before reporting");
            }
            if epoch == *current_epoch {
                let view = self.views.get_mut(id).context("Studio attachment was released")?;
                view.seen = time;
                self.last_seen = Some(time);
                return Ok(json!({"attached":true}));
            }
        }
        let resume_transition = self.views.get(id).is_some_and(|view| view.resume_transition);
        self.release(id);
        self.attachments.insert(id.into(), (epoch, token.into()));
        self.views.insert(id.into(), View {
            id: id.into(), attachment_id: Some(token.into()), seen: time,
            state: None, pending: None, resume_transition, visibility: None,
        });
        self.last_seen = Some(time);
        Ok(json!({"attached":true}))
    }
    /// Whether this request may also release the view's build/resource leases.
    pub fn release_request(&mut self, input: &Value) -> Result<bool> {
        self.active()?;
        let id = input["clientId"].as_str().context("Studio client ID required")?;
        Self::valid_id(id)?;
        if input.get("attachmentId").is_some() || input.get("attachmentEpoch").is_some() {
            let (_, epoch, token) = Self::attachment(input)?;
            if let Some((current_epoch, current_token)) = self.attachments.get(id) {
                if epoch < *current_epoch || epoch == *current_epoch && token != current_token {
                    return Ok(false);
                }
            }
            self.attachments.insert(id.into(), (epoch, token.into()));
        } else if self.attachments.contains_key(id) {
            // Legacy HTML clients can only release their own unclaimed view.
            return Ok(false);
        }
        self.release(id);
        Ok(true)
    }
    pub fn accepts_build_lease(&self, id: &str, attachment_id: Option<&str>) -> bool {
        match attachment_id {
            Some(token) => self.views.get(id).is_some_and(|view| view.attachment_id.as_deref() == Some(token)),
            None => !self.attachments.contains_key(id),
        }
    }
    pub fn list(&mut self, time: u64) -> Result<Value> {
        self.active()?;
        let mut values = Vec::new();
        for view in self.views.values_mut() {
            if time.saturating_sub(view.seen) > 15000 {
                view.finish(Some(
                    "Studio session disconnected; inspect before retrying".into(),
                ));
            }
            if view.state.is_some() {
                let mut snapshot = view.snapshot();
                snapshot["connected"] = json!(time.saturating_sub(view.seen) <= 15000);
                snapshot["heartbeatAgeMs"] = json!(time.saturating_sub(view.seen));
                snapshot["visibility"] = json!(view.visibility);
                snapshot["purpose"] = json!(if self.capture_clients.contains(&view.id) { "capture" } else { "interactive" });
                values.push(snapshot);
            }
        }
        Ok(json!(values))
    }
    pub fn report(
        &mut self,
        input: &Value,
        time: u64,
        guard: impl Fn(&Value, &Value) -> Result<()>,
    ) -> Result<Value> {
        self.active()?;
        let id = input["clientId"]
            .as_str()
            .context("Studio session is not connected")?;
        let view = self
            .views
            .get_mut(id)
            .context("Studio session is not connected")?;
        if view.attachment_id.as_deref() != input["attachmentId"].as_str() {
            bail!("Studio attachment changed; attach the current view before reporting");
        }
        if time.saturating_sub(view.seen) > 15000 {
            view.finish(Some(
                "Studio session disconnected; inspect before retrying".into(),
            ));
        }
        let state = &input["state"];
        if !state.is_object()
            || !super::domain::safe_integer(&state["revision"])
            || state["revision"].as_f64().unwrap() < 0.0
            || serde_json::to_string(state)?.encode_utf16().count() > 256 * 1024
        {
            bail!("Invalid Studio snapshot");
        }
        if view
            .state
            .as_ref()
            .is_some_and(|old| state["revision"].as_f64() < old["revision"].as_f64())
        {
            bail!("Stale Studio snapshot");
        }
        view.seen = time;
        self.last_seen = Some(time);
        view.state = Some(state.clone());
        view.visibility = input["visibility"].as_str()
            .filter(|value| matches!(*value, "visible" | "hidden" | "prerender"))
            .map(str::to_owned);
        if let Some(pending) = &mut view.pending {
            if input["control"]["id"] == pending.command["id"] {
                pending.progress = input["control"]["phase"].as_str()
                    .filter(|value| matches!(*value, "received" | "dispatching" | "waiting-frame" | "waiting-playback" | "acknowledging"))
                    .map(str::to_owned);
            }
        }
        if !self.capture_clients.contains(id) {
            self.browser_requested = None;
        }
        if view.pending.as_ref().is_some_and(|pending| {
            input["ack"]
                .get("id")
                .is_some_and(|id| *id == pending.command["id"])
        }) {
            if view.pending.as_ref().is_some_and(|pending| pending.command["operation"] == json!({"type":"project-transition","phase":"resume"}))
                && input["ack"]["error"].as_str().is_none_or(str::is_empty) {
                view.resume_transition = false;
            }
            let error = input["ack"]["error"]
                    .as_str()
                    .filter(|error| !error.is_empty())
                    .map(str::to_owned);
            // A delayed success still belongs to the admitted work. Validate it
            // before releasing the pending command, not only on heartbeats.
            let error = error.or_else(|| view.pending.as_ref().and_then(|pending| {
                if pending.command["operation"] == json!({"type":"project-transition","phase":"resume"}) { None }
                else { guard(&pending.command, state).err().map(|error| error.to_string()) }
            }));
            view.finish(error);
        }
        if let Some(pending) = &view.pending {
            // Resuming only releases the update lock. It must also work when
            // an export or a changed document caused preparation to fail.
            if pending.command["operation"] != json!({"type":"project-transition","phase":"resume"}) {
                if let Err(error) = guard(&pending.command, state) {
                    view.finish(Some(error.to_string()));
                }
            }
        }
        if view.resume_transition && view.pending.is_none() {
            let (reply, _) = oneshot::channel();
            view.pending = Some(Pending { reply, delivered_at: None, progress: None, command: json!({
                "id":uuid::Uuid::new_v4().to_string(),
                "operation":{"type":"project-transition","phase":"resume"},
                "expiresAt":time+10000,
            }) });
        }
        if let Some(pending) = &mut view.pending {
            pending.delivered_at.get_or_insert(time);
        }
        Ok(json!({"command":view.pending.as_ref().map(|pending|&pending.command)}))
    }
    pub fn selected_client(&mut self, input: &Value, time: u64) -> Result<String> {
        self.active()?;
        let id = match input["clientId"].as_str() {
            Some(id) if !id.is_empty() => id.to_owned(),
            _ => {
                let choices = self.list(time)?;
                let choices: Vec<_> = choices.as_array().unwrap().iter().filter(|view| view["purpose"] != "capture" && view["connected"] == true).collect();
                if choices.is_empty() { bail!("No Studio is connected; inspect mh studio sessions for inactive pages and activate the intended tab, or run mh open --browser to reopen it"); }
                if choices.len() != 1 { bail!("Multiple Studios are connected; specify clientId"); }
                choices[0]["clientId"].as_str().unwrap().to_owned()
            }
        };
        let view = self.views.get(&id).context("Studio session is not connected")?;
        if time.saturating_sub(view.seen) > 15000 { bail!("Studio session is not connected; activate its tab or run mh open --browser"); }
        Ok(id)
    }
    pub fn ready_for_work(&self, id: &str, current: &Value) -> Result<bool> {
        let view = self.views.get(id).context("Studio session is not connected")?;
        if view.pending.is_some() { bail!("Studio command is pending; inspect before retrying"); }
        Ok(view.state.as_ref().is_some_and(|state| WorkVersion::view(state) == WorkVersion::project(current)))
    }
    pub fn diagnostics(&self, id: &str, time: u64) -> Value {
        match self.views.get(id) {
            None => json!({"clientId":id,"connected":false}),
            Some(view) => json!({"clientId":id,"heartbeatAgeMs":time.saturating_sub(view.seen),
                "visibility":view.visibility,"buildId":view.state.as_ref().map(|state|&state["buildId"]),
                "generation":view.state.as_ref().map(|state|&state["generation"]),
                "time":view.state.as_ref().map(|state|&state["playback"]["time"]),
                "displayedTime":view.state.as_ref().map(|state|&state["preview"]["displayed"]["time"]),
                "previewError":view.state.as_ref().and_then(|state|state["preview"]["error"].as_str()).map(|error|error.chars().take(400).collect::<String>()),
                "delivered":view.pending.as_ref().is_some_and(|pending|pending.delivered_at.is_some()),
                "phase":view.pending.as_ref().and_then(|pending|pending.progress.as_deref()).unwrap_or(if view.pending.as_ref().is_some_and(|pending|pending.delivered_at.is_some()) { "delivered" } else { "awaiting-browser" })}),
        }
    }
    pub fn control(
        &mut self,
        input: &Value,
        time: u64,
        guard: impl Fn(&Value, &Value) -> Result<()>,
    ) -> Result<(String, String, Completion)> {
        self.active()?;
        let id = self.selected_client(input, time)?;
        let view = self
            .views
            .get_mut(&id)
            .context("Studio session is not connected")?;
        if time.saturating_sub(view.seen) > 15000 {
            view.finish(Some(
                "Studio session disconnected; inspect before retrying".into(),
            ));
            bail!("Studio session is not connected");
        }
        let state = view.state.as_ref().context("Studio is not ready")?;
        if view.pending.is_some() {
            bail!("Studio command is pending; inspect before retrying");
        }
        if !input["operation"].is_object()
            || serde_json::to_string(&input["operation"])?
                .encode_utf16()
                .count()
                > 64 * 1024
        {
            bail!("Invalid Studio operation");
        }
        if input
            .get("expectedRevision")
            .is_some_and(|revision| revision.as_f64() != state["revision"].as_f64())
        {
            bail!("Studio state changed; inspect before retrying");
        }
        let command_id = uuid::Uuid::new_v4().to_string();
        let mut command =
            json!({"id":command_id,"operation":input["operation"],"expiresAt":time+10000});
        for name in [
            "expectedRevision",
            "expectedBuildId",
            "expectedDocumentRevision",
            "expectedGeneration",
        ] {
            if let Some(value) = input.get(name) {
                command[name] = value.clone();
            }
        }
        guard(&command, state)?;
        let (reply, completion) = oneshot::channel();
        view.pending = Some(Pending { command, reply, delivered_at: None, progress: None });
        Ok((id, command_id, completion))
    }
    pub fn timeout(&mut self, id: &str, command: &str) -> String {
        let details = self.diagnostics(id, now());
        let message = format!("Studio acknowledgement timed out; execution may have occurred. Inspect before retrying. Activate a hidden Studio tab. Details: {details}");
        if let Some(view) = self.views.get_mut(id) {
            if view
                .pending
                .as_ref()
                .is_some_and(|pending| pending.command["id"] == command)
            {
                view.finish(Some(message.clone()));
            }
        }
        message
    }
    pub fn assert_idle(&self) -> Result<()> {
        self.active()?;
        if self.views.values().any(|view| view.pending.is_some()) {
            bail!(
                "Studio command is pending; wait for acknowledgement before locking the workspace"
            );
        }
        Ok(())
    }
    pub fn release(&mut self, id: &str) {
        if let Some(mut view) = self.views.remove(id) {
            view.finish(Some(
                "Studio session closed; inspect before retrying".into(),
            ));
        }
    }
    pub fn close(&mut self) {
        for view in self.views.values_mut() {
            view.finish(Some("Studio session host closed".into()));
        }
        self.views.clear();
        self.attachments.clear();
        self.capture_clients.clear();
        self.browser_requested = None;
        self.closed = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn work_conditions_keep_all_three_fields_and_the_view_revision_separate() -> Result<()> {
        let project = json!({"buildId":"source", "generation":"2", "document":{"revision":7}});
        let view = json!({"buildId":"source", "generation":"2", "documentRevision":7, "revision":99});
        let version = WorkVersion::project(&project);
        assert!(version == WorkVersion::view(&view));
        let mut request = json!({"expectedRevision":99,"operation":{"type":"playback"}});
        version.check(&request, "stale")?;
        version.pin(&mut request);
        assert_eq!(request["expectedRevision"], 99);
        version.check(&request, "stale")?;
        WorkVersion::view(&view).check(&request, "stale")?;
        for (field, stale) in [("expectedBuildId",json!("old")),("expectedGeneration",json!("1")),("expectedDocumentRevision",json!(6))] {
            let mut changed = request.clone();changed[field] = stale;
            assert!(version.check(&changed, "stale").is_err(), "{field}");
            assert!(WorkVersion::view(&view).check(&changed, "stale").is_err(), "{field}");
        }
        Ok(())
    }
    #[tokio::test]
    async fn successful_ack_must_still_match_the_current_work() -> Result<()> {
        let mut studios = Studios::default();
        studios.register("tab", 1)?;
        studios.report(&json!({"clientId":"tab","state":{"revision":1,"buildId":"old","generation":"1","documentRevision":0}}), 2, |_, _| Ok(()))?;
        let (_, id, done) = studios.control(&json!({"operation":{"type":"playback"},"expectedBuildId":"old","expectedGeneration":"1"}),3,|_,_|Ok(()))?;
        studios.report(&json!({"clientId":"tab","state":{"revision":2,"buildId":"new","generation":"2","documentRevision":0},"ack":{"id":id}}),4,|_,_|bail!("Work changed before acknowledgement"))?;
        assert_eq!(done.await?.unwrap_err(), "Work changed before acknowledgement");
        studios.assert_idle()?;
        Ok(())
    }
    #[test]
    fn control_admission_requires_view_generation_and_document_to_follow_prepared_work() -> Result<()> {
        let mut studios = Studios::default();
        studios.register("tab", 1)?;
        studios.report(&json!({"clientId":"tab","state":{"revision":1,"buildId":"same","generation":"1","documentRevision":0}}),2,|_,_|Ok(()))?;
        let prepared=json!({"buildId":"same","generation":"2","document":{"revision":0}});
        assert!(!studios.ready_for_work("tab",&prepared)?);
        studios.report(&json!({"clientId":"tab","state":{"revision":2,"buildId":"same","generation":"2","documentRevision":0}}),3,|_,_|Ok(()))?;
        assert!(studios.ready_for_work("tab",&prepared)?);
        assert!(!studios.ready_for_work("tab",&json!({"buildId":"same","generation":"2","document":{"revision":1}}))?);
        Ok(())
    }
    #[tokio::test]
    async fn timeout_diagnostics_distinguish_delivery_and_browser_progress() -> Result<()> {
        let mut studios = Studios::default();
        studios.register("tab", 1)?;
        studios.report(&json!({"clientId":"tab","state":{"revision":1,"buildId":"b","generation":"2","playback":{"time":1}}}),2,|_,_|Ok(()))?;
        let (_,id,done)=studios.control(&json!({"operation":{"type":"playback"}}),3,|_,_|Ok(()))?;
        assert_eq!(studios.diagnostics("tab",4)["delivered"],false);
        studios.report(&json!({"clientId":"tab","state":{"revision":2,"buildId":"b","generation":"2","playback":{"time":1}},"visibility":"hidden","control":{"id":id,"phase":"waiting-frame"}}),5,|_,_|Ok(()))?;
        let details=studios.diagnostics("tab",8);
        assert_eq!(details["phase"],"waiting-frame");assert_eq!(details["visibility"],"hidden");assert_eq!(details["delivered"],true);assert_eq!(details["heartbeatAgeMs"],3);
        let error=studios.timeout("tab",&id);
        assert!(error.contains("waiting-frame")&&error.contains("hidden"));
        assert_eq!(done.await?.unwrap_err(),error);
        Ok(())
    }
    #[tokio::test]
    async fn browser_readiness_wait_is_bounded_and_ignores_capture_reports() -> Result<()> {
        let studios = tokio::sync::Mutex::new(Studios::default());
        let cancel = tokio_util::sync::CancellationToken::new();
        let url = "http://127.0.0.1/studio/";
        studios.lock().await.register_capture("capture", now())?;
        studios.lock().await.report(&json!({"clientId":"capture","state":{"revision":0}}), now(), |_, _| Ok(()))?;
        let error = wait_for_browser(&studios, &cancel, url, std::time::Duration::from_millis(10)).await.unwrap_err();
        assert!(error.to_string().contains(url));
        assert!(error.to_string().contains("no controllable Studio"));
        assert_eq!(crate::host::errors::response(&error)["url"], url);
        studios.lock().await.register("work", now())?;
        let report = async {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            studios.lock().await.report(&json!({"clientId":"work","state":{"revision":0}}), now(), |_, _| Ok(()))
        };
        let (ready, reported) = tokio::join!(wait_for_browser(&studios, &cancel, url, std::time::Duration::from_secs(1)), report);
        reported?;
        assert_eq!(ready?["clientId"], "work");
        cancel.cancel();
        assert!(wait_for_browser(&studios, &cancel, url, std::time::Duration::from_secs(1)).await.unwrap_err().to_string().contains("Session closed"));
        Ok(())
    }
    #[test]
    fn browser_open_reuses_interactive_pages_and_preserves_ambiguity() -> Result<()> {
        let mut studios = Studios::default();
        studios.register_capture("capture", 1)?;
        studios.report(&json!({"clientId":"capture","state":{"revision":0}}), 2, |_, _| Ok(()))?;
        assert_eq!(studios.request_browser(3)?["status"], "opened");
        assert_eq!(studios.request_browser(4)?["status"], "opening");
        studios.browser_open_failed(3);
        assert_eq!(studios.request_browser(5)?["status"], "opened");
        assert_eq!(studios.request_browser(30_005)?["status"], "opened");
        studios.register("work", 30_006)?;
        assert_eq!(studios.request_browser(30_007)?["status"], "opening");
        studios.report(&json!({"clientId":"work","state":{"revision":0}}), 30_008, |_, _| Ok(()))?;
        assert_eq!(studios.request_browser(30_009)?, json!({"status":"reused","clientId":"work","visibility":null}));
        studios.register("second", 30_010)?;
        assert_eq!(studios.request_browser(30_011)?["status"], "multiple");
        studios.release("second");
        assert_eq!(studios.request_browser(30_012)?["status"], "reused");
        studios.release("work");
        assert_eq!(studios.request_browser(30_013)?["status"], "opened");
        studios.register("reopened", 30_014)?;
        studios.report(&json!({"clientId":"reopened","state":{"revision":0}}), 30_015, |_, _| Ok(()))?;
        studios.release("reopened");
        assert_eq!(studios.request_browser(30_016)?["status"], "opened", "a connected then closed page clears the launch reservation");
        Ok(())
    }
    #[test]
    fn capture_reattachment_does_not_become_an_implicit_control_target() -> Result<()> {
        let mut studios = Studios::default();
        studios.register_capture("capture", 1)?;
        let attachment = json!({"clientId":"capture","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        studios.attach(&attachment, 2)?;
        studios.report(&json!({"clientId":"capture","attachmentId":attachment["attachmentId"],"state":{"revision":0}}), 3, |_, _| Ok(()))?;
        let input = json!({"operation":{"type":"playback"}});
        assert!(studios.control(&input, 4, |_, _| Ok(())).is_err());
        studios.register("work", 4)?;
        studios.report(&json!({"clientId":"work","state":{"revision":0}}), 5, |_, _| Ok(()))?;
        assert_eq!(studios.control(&input, 6, |_, _| Ok(()))?.0, "work");
        let explicit = json!({"clientId":"capture","operation":{"type":"playback"}});
        assert_eq!(studios.control(&explicit, 7, |_, _| Ok(()))?.0, "capture");
        Ok(())
    }
    #[test]
    fn software_update_resumption_survives_suspension_expiry_and_reattachment() -> Result<()> {
        let mut studios = Studios::default();
        let mut attachment = json!({"clientId":"sleeping","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        studios.attach(&attachment, 1)?;
        studios.report(&json!({"clientId":"sleeping","attachmentId":attachment["attachmentId"],"state":{"revision":0,"locked":true}}), 2, |_, _| Ok(()))?;
        studios.resume_software_update();
        assert_eq!(studios.list(30000)?[0]["connected"], false);
        let report = json!({"clientId":"sleeping","attachmentId":attachment["attachmentId"],"state":{"revision":0,"locked":true}});
        let first = studios.report(&report, 30001, |_, _| bail!("Export is running"))?;
        assert_eq!(first["command"]["operation"]["phase"], "resume");
        let second = studios.report(&report, 60000, |_, _| bail!("Work changed"))?;
        assert_ne!(first["command"]["id"], second["command"]["id"]);
        assert_eq!(second["command"]["expiresAt"], 70000);
        attachment["attachmentEpoch"] = json!(2);
        attachment["attachmentId"] = json!(uuid::Uuid::new_v4().to_string());
        studios.attach(&attachment, 60001)?;
        let mut report = json!({"clientId":"sleeping","attachmentId":attachment["attachmentId"],"state":{"revision":0,"locked":true}});
        let resumed = studios.report(&report, 60002, |_, _| bail!("Work changed"))?;
        assert_eq!(resumed["command"]["operation"]["phase"], "resume");
        report["ack"] = json!({"id":resumed["command"]["id"]});
        report["state"]["locked"] = json!(false);
        assert!(studios.report(&report, 60003, |_, _| Ok(()))?["command"].is_null());
        Ok(())
    }
    #[test]
    fn updates_require_every_retained_view_to_be_ready_and_recent() -> Result<()> {
        let mut studios = Studios::default();
        let attachment = json!({"clientId":"first","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        studios.attach(&attachment, 0)?;
        assert!(studios.update_clients(1).is_err());
        studios.report(&json!({"clientId":"first","attachmentId":attachment["attachmentId"],"state":{"revision":0}}), 1, |_, _| Ok(()))?;
        assert_eq!(studios.update_clients(2)?, vec!["first"]);
        assert!(studios.update_clients(16000).is_err());
        studios.release_request(&attachment)?;
        assert!(studios.update_clients(16000)?.is_empty());
        Ok(())
    }
    #[test]
    fn any_live_tab_renews_one_grace_period_and_suspended_tabs_eventually_expire() -> Result<()> {
        let mut studios = Studios::default();
        let first = json!({"clientId":"first","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        let second = json!({"clientId":"second","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        studios.attach(&first, 0)?;
        studios.attach(&second, 0)?;
        let grace = SESSION_RETENTION.as_millis() as u64;
        let much_later = grace + 1;
        assert!(studios.retained(grace - 1));
        assert!(!studios.connected(much_later));
        assert!(!studios.retained(much_later));
        studios.report(&json!({"clientId":"second","attachmentId":second["attachmentId"],"state":{"revision":0}}), much_later, |_, _| Ok(()))?;
        studios.release_request(&first)?;
        assert!(studios.retained(much_later));
        studios.release_request(&second)?;
        assert!(studios.retained(much_later + grace - 1));
        assert!(!studios.retained(much_later + grace));
        // Fetching HTML without mounting a viewer must not retain it forever.
        let mut studios = Studios::default();
        studios.register("html-only", 0)?;
        assert!(!studios.retained(much_later));
        Ok(())
    }
    #[tokio::test]
    async fn control_completes_only_after_the_addressed_browser_acknowledges() -> Result<()> {
        let mut studios = Studios::default();
        studios.register("first", 0)?;
        studios.report(
            &json!({"clientId":"first","state":{"revision":1}}),
            1,
            |_, _| Ok(()),
        )?;
        let (_, id, mut completion) = studios.control(
            &json!({"operation":{"type":"playback"},"expectedRevision":1}),
            2,
            |_, _| Ok(()),
        )?;
        assert!(completion.try_recv().is_err());
        assert!(studios.assert_idle().is_err());
        let response = studios.report(
            &json!({"clientId":"first","state":{"revision":1}}),
            3,
            |_, _| Ok(()),
        )?;
        assert_eq!(response["command"]["id"], id);
        studios.report(
            &json!({"clientId":"first","state":{"revision":2},"ack":{"id":id}}),
            4,
            |_, _| Ok(()),
        )?;
        assert_eq!(completion.await?.unwrap()["state"]["revision"], 2);
        studios.assert_idle()?;
        Ok(())
    }
    #[tokio::test]
    async fn ambiguous_targets_stale_views_and_close_do_not_silently_run_commands() -> Result<()> {
        let mut studios = Studios::default();
        for id in ["first", "second"] {
            studios.register(id, 0)?;
            studios.report(&json!({"clientId":id,"state":{"revision":1}}), 1, |_, _| {
                Ok(())
            })?;
        }
        assert!(studios
            .control(&json!({"operation":{}}), 2, |_, _| Ok(()))
            .is_err());
        let (_, _, completion) = studios.control(
            &json!({"clientId":"first","operation":{}}),
            2,
            |_, _| Ok(()),
        )?;
        studios.release("first");
        assert!(completion.await?.is_err());
        assert!(studios
            .control(
                &json!({"clientId":"second","operation":{}}),
                16002,
                |_, _| Ok(())
            )
            .is_err());
        studios.close();
        assert!(studios.list(16003).is_err());
        Ok(())
    }
    #[test]
    fn inactive_views_remain_identifiable_without_becoming_control_targets() -> Result<()> {
        let mut studios=Studios::default();
        studios.register("old",0)?;
        studios.report(&json!({"clientId":"old","visibility":"hidden","state":{"revision":0,"playback":{"error":"audio not started"}}}),1,|_,_|Ok(()))?;
        let reused=studios.request_browser(2)?;
        assert_eq!(reused["visibility"],"hidden");
        let listed=studios.list(16002)?;
        assert_eq!(listed[0]["connected"],false);assert_eq!(listed[0]["visibility"],"hidden");
        assert_eq!(listed[0]["heartbeatAgeMs"],16001);assert_eq!(listed[0]["state"]["playback"]["error"],"audio not started");
        assert!(studios.selected_client(&json!({}),16002).is_err());
        studios.register("new",16002)?;
        studios.report(&json!({"clientId":"new","visibility":"visible","state":{"revision":0}}),16003,|_,_|Ok(()))?;
        assert_eq!(studios.selected_client(&json!({}),16004)?,"new");
        assert!(studios.selected_client(&json!({"clientId":"old"}),16004).is_err());
        Ok(())
    }
    #[tokio::test]
    async fn attachments_register_multiple_views_and_fence_reconnected_commands() -> Result<()> {
        let mut studios = Studios::default();
        let first = json!({"clientId":"first","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        let second = json!({"clientId":"second","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        for input in [&first, &second] {
            studios.attach(input, 0)?;
            studios.report(&json!({"clientId":input["clientId"],"attachmentId":input["attachmentId"],"state":{"revision":2}}), 1, |_, _| Ok(()))?;
        }
        assert_eq!(studios.list(2)?.as_array().unwrap().len(), 2);
        let (_, _, old_command) = studios.control(&json!({"clientId":"first","operation":{}}), 2, |_, _| Ok(()))?;
        let next = json!({"clientId":"first","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":2});
        studios.attach(&next, 3)?;
        assert!(!studios.accepts_build_lease("first", first["attachmentId"].as_str()));
        assert!(!studios.accepts_build_lease("first", None));
        assert!(studios.accepts_build_lease("first", next["attachmentId"].as_str()));
        assert!(old_command.await?.is_err());
        // New views legitimately restart their transient revision at zero.
        studios.report(&json!({"clientId":"first","attachmentId":next["attachmentId"],"state":{"revision":0}}), 4, |_, _| Ok(()))?;
        let (_, command, mut completion) = studios.control(&json!({"clientId":"first","operation":{}}), 5, |_, _| Ok(()))?;
        assert!(!studios.release_request(&first)?);
        assert!(studios.attach(&first, 6).is_err());
        assert!(studios.report(&json!({"clientId":"first","attachmentId":first["attachmentId"],"state":{"revision":99},"ack":{"id":command}}), 6, |_, _| Ok(())).is_err());
        assert!(completion.try_recv().is_err());
        // Retrying the active attach is idempotent and preserves its command.
        studios.attach(&next, 6)?;
        let result = studios.report(&json!({"clientId":"first","attachmentId":next["attachmentId"],"state":{"revision":1},"ack":{"id":command}}), 7, |_, _| Ok(()))?;
        assert!(result["command"].is_null());
        assert_eq!(completion.await?.unwrap()["state"]["revision"], 1);
        assert!(studios.release_request(&next)?);
        assert_eq!(studios.list(8)?.as_array().unwrap().len(), 1);
        assert!(studios.release_request(&next)?);
        assert!(studios.attach(&next, 9).is_err());
        Ok(())
    }
    #[test]
    fn release_before_attach_prevents_a_delayed_request_from_reviving_a_view() -> Result<()> {
        let mut studios = Studios::default();
        let request = json!({"clientId":"detached","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        assert!(studios.release_request(&request)?);
        assert!(studios.attach(&request, 0).is_err());
        let mut next = request.clone();
        next["attachmentEpoch"] = json!(2);
        next["attachmentId"] = json!(uuid::Uuid::new_v4().to_string());
        studios.attach(&next, 1)?;
        assert!(studios.connected(1));
        assert!(!studios.release_request(&request)?);
        assert!(studios.connected(1));
        Ok(())
    }
    #[test]
    fn legacy_resource_only_clients_can_release_without_a_registered_view() -> Result<()> {
        let mut studios = Studios::default();
        assert!(studios.accepts_build_lease("resource-only", None));
        assert!(studios.release_request(&json!({"clientId":"resource-only"}))?);
        Ok(())
    }
}
