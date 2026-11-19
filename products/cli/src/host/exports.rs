//! Export state is owned by Rust. A browser may report cleanup, but only the
//! supervisor can release the export slot after its Chrome process has exited.
use super::{domain, files, export_performance::ExportPerformance};
use anyhow::{bail, Context, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use tokio::sync::{mpsc, oneshot};

/// Upper bound on concurrent export capture workers (one browser each).
pub const MAX_CAPTURE_CONCURRENCY: usize = 4;
/// Encoder working folders inside `.mh/exports`; leftovers are removed on open.
pub const ENCODE_PREFIX: &str = ".encode-";
/// Frames in flight per worker. A queued next frame lets each worker start
/// rendering while the coordinator still transfers/decodes its previous one.
pub const CAPTURE_DEPTH_PER_WORKER: usize = 2;
/// Bound queued complete frames independently of worker count. The native
/// encoder applies pipe backpressure; the retained browser renderer also uses
/// this cap to leave HTTP connections available for worker resource loads.
pub const MAX_CAPTURE_QUEUE_DEPTH: usize = 4;
// Every worker needs at least one frame in flight.
const _: () = assert!(MAX_CAPTURE_CONCURRENCY <= MAX_CAPTURE_QUEUE_DEPTH);
/// Frames in flight for `workers`: two per worker, within the total cap.
pub fn capture_queue_depth(workers: usize) -> usize {
    (workers * CAPTURE_DEPTH_PER_WORKER).min(MAX_CAPTURE_QUEUE_DEPTH).max(workers)
}

pub type CapturedFrame = (Vec<u8>, Value);
pub type FrameCapture = (u64, oneshot::Sender<Result<CapturedFrame>>);

/// A receipt describes the completed job, never the workspace's later settings.
pub fn receipt(job: &Value, output: &Path) -> Value {
    let mut receipt=json!({"id":job["id"],"rendered":job["rendered"],"saved":job["saved"],
        "output":output,"format":job["request"]["format"],"progress":job["progress"],
        "buildId":job["buildId"],"revision":job["revision"],
        "start":job["request"]["start"],
        "duration":job["plan"]["encodedDuration"],
        "audio":job.get("audio").cloned().unwrap_or(json!("unknown"))});
    // Rendering time, capture workers and encoder, so slow exports explain themselves.
    if job["stats"].is_object() { receipt["stats"] = job["stats"].clone(); }
    if job["request"]["format"]=="wav" {
        receipt["sampleRate"]=json!(48000);receipt["channels"]=json!(2);receipt["bitDepth"]=json!(24);receipt["sampleCount"]=job["plan"]["sampleCount"].clone();
    } else {
        for key in ["width","height","fps","alpha","codec"] {if let Some(value)=job["request"].get(key){receipt[key]=value.clone();}}
        if job["request"]["format"]=="mp4" && receipt.get("codec").is_none(){receipt["codec"]=json!("h264");}
    }
    receipt
}

/// Browser previews remain in host state; CLI status carries their timing, not image bytes.
pub fn cli_status(job: &Value) -> Value {
    let mut status = job.clone();
    if let Some(preview) = status.get_mut("preview").and_then(Value::as_object_mut) {
        preview.shift_remove("base64");
    }
    status
}

#[cfg(test)]
mod capture_tests {
    use super::*;

    #[test]
    fn cli_status_keeps_progress_and_diagnostics_without_copying_image_payload() {
        for phase in ["rendering", "completed", "failed", "cancelled"] {
            let job = json!({"id":"export", "phase":phase, "locked":phase=="rendering",
                "rendered":phase=="completed", "saved":phase=="completed", "audio":"included",
                "progress":{"completed":3,"total":10}, "error":"original failure details",
                "cleanup":"browser-exited", "preview":{"frame":3,"time":0.3,"base64":"x".repeat(500_000)}});
            let status = cli_status(&job);
            assert!(serde_json::to_vec(&status).unwrap().len() < 1024);
            assert!(status["preview"].get("base64").is_none());
            assert_eq!(status["preview"]["time"], 0.3);
            assert_eq!(status["preview"]["frame"], 3);
            for name in ["id", "phase", "locked", "rendered", "saved", "audio", "progress", "error", "cleanup"] {
                assert_eq!(status[name], job[name]);
            }
            assert_eq!(job["preview"]["base64"].as_str().unwrap().len(), 500_000);
        }
        assert_eq!(cli_status(&Value::Null), Value::Null);
    }

    #[test]
    fn export_retains_its_generation_and_assets_until_its_workers_finish() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let reference = json!({"$asset":"a".repeat(64),"kind":"image","name":"original.png"});
        let snapshot = json!({"generation":"old-build","buildId":"old-source","sourceAssets":[reference],
            "schema":{"components":{}},"document":{"revision":7,"instances":{},"settings":{"width":64,"height":48,"fps":10,"duration":1}}});
        let state = exports.begin(snapshot, &json!({"format":"png"}), &json!("custom-owner"),
            &json!({"kind":"agent","name":"codex"}), ExportInputs::default())?;
        let id = state["id"].as_str().unwrap();
        assert_eq!(state["initiator"]["kind"], "agent");
        assert!(state["startedAt"].as_u64().unwrap() > 0);
        assert_eq!(exports.retained_generations(), HashSet::from(["old-build".into()]));
        assert_eq!(exports.retained_assets()?, vec![reference.clone()]);
        exports.cancel(id, None)?;
        assert_eq!(exports.retained_assets()?, vec![reference], "cancellation still owns resources until worker exit");
        exports.finish(id, &json!({"status":"cancelled","cleaned":true}), Ok(()))?;
        assert!(exports.retained_generations().is_empty() && exports.retained_assets()?.is_empty());
        assert_eq!(Exports::open(root.path(), root.path())?.current()["initiator"], state["initiator"]);
        Ok(())
    }

    #[test]
    fn previews_share_the_lock_but_keep_only_one_temporary_result_and_never_replace_delivery() -> Result<()> {
        let root = tempfile::tempdir()?;
        let scratch = tempfile::tempdir()?;
        let mut exports = Exports::open(root.path(), scratch.path())?;
        let snapshot = json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}});
        let request = json!({"format":"png"});
        let mut preview = snapshot.clone();
        preview["exportPreview"] = json!({"kind":"frame"});
        let start = |exports: &mut Exports, snapshot: &Value| -> Result<String> {
            Ok(exports.begin(snapshot.clone(), &request, &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?["id"].as_str().unwrap().to_owned())
        };
        let complete = |exports: &mut Exports, id: &str| -> Result<PathBuf> {
            exports.claim(id, "runner")?;
            let (path, _) = exports.begin_upload(id, "runner")?;
            fs::write(&path, id)?;
            exports.end_upload(id, Some(path.clone()))?;
            exports.finish(id, &json!({"status":"completed","cleaned":true}), Ok(()))?;
            Ok(path)
        };
        let real = start(&mut exports, &snapshot)?;
        let file = complete(&mut exports, &real)?;
        let journal = root.path().join(".mh/export-state.json");
        let persisted = fs::read(&journal)?;
        let first = start(&mut exports, &preview)?;
        assert_eq!(exports.current()["id"], first);
        assert!(start(&mut exports, &snapshot).is_err());
        assert_eq!(fs::read(&journal)?, persisted);
        let first_path = complete(&mut exports, &first)?;
        assert!(first_path.starts_with(scratch.path()));
        assert_eq!(exports.current()["id"], real);
        assert_eq!(exports.artifact(&first)?.0, first_path);
        let next = start(&mut exports, &preview)?;
        assert!(!first_path.exists() && exports.read(&first).is_err());
        exports.cancel(&next, None)?;
        exports.finish(&next, &json!({"status":"cancelled","cleaned":true}), Ok(()))?;
        assert_eq!(exports.current()["id"], real);
        assert_eq!(fs::read(&journal)?, persisted);
        drop(exports);
        assert_eq!(fs::read_dir(scratch.path())?.count(), 0);
        let reopened = Exports::open(root.path(), scratch.path())?;
        assert_eq!(reopened.artifact(&real)?.0, file);
        assert_eq!(reopened.current()["id"], real);
        Ok(())
    }

    #[test]
    fn reopen_discards_identifiable_legacy_preview_but_never_guesses_about_other_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let scratch = tempfile::tempdir()?;
        let dir = root.path().join(".mh/exports");
        fs::create_dir_all(&dir)?;
        let id = uuid::Uuid::new_v4().to_string();
        let kept = dir.join(format!("{}.png", uuid::Uuid::new_v4()));
        fs::write(&kept, b"delivery")?;
        fs::write(dir.join(format!("{id}.png")), b"preview")?;
        fs::write(dir.join(format!("{id}.png.tmp")), b"unfinished")?;
        let journal = root.path().join(".mh/export-state.json");
        files::atomic_json(&journal, &json!({"version":1,"state":{"id":id,"previewOnly":true,
            "locked":true,"request":{"format":"png"}},"snapshot":{}}))?;
        let exports = Exports::open(root.path(), scratch.path())?;
        assert!(exports.current().is_null() && !exports.locked());
        assert!(!journal.exists());
        assert_eq!(fs::read_dir(dir)?.count(), 1);
        assert_eq!(fs::read(kept)?, b"delivery");
        Ok(())
    }

    #[test]
    fn capture_requires_the_active_runner_and_ordered_bounded_frames() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let state = exports.begin(
            json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}}),
            &json!({"format":"mp4","duration":0.2}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default(),
        )?;
        let id = state["id"].as_str().unwrap();
        let (sender, mut captures) = mpsc::channel(1);
        exports.attach_capture(id, sender)?;
        exports.claim(id, "runner")?;
        assert!(exports.capture_frame(id, "other", &json!(0)).is_err());
        assert!(exports.capture_frame(id, "runner", &json!(1)).is_err());
        assert!(exports.capture_frame(id, "runner", &json!(-1)).is_err());
        let mut first = exports.capture_frame(id, "runner", &json!(0))?;
        captures.try_recv()?.1.send(Ok((vec![1, 2, 3], json!({})))).unwrap();
        assert_eq!(first.try_recv()??.0, vec![1, 2, 3]);
        assert!(exports.capture_frame(id, "runner", &json!(0)).is_err());
        assert!(exports.capture_frame(id, "runner", &json!(2)).is_err());
        exports.cancel(id, None)?;
        assert!(exports.capture_frame(id, "runner", &json!(1)).is_err());
        Ok(())
    }
    #[test]
    fn parallel_capture_accepts_a_bounded_reorder_window_and_rejects_duplicates() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let state = exports.begin(json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}}), &json!({"format":"mp4","duration":0.4}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?;
        let id = state["id"].as_str().unwrap();
        // One worker with two frames in flight: a reorder window of two.
        exports.configure_capture(id, 1)?;
        assert_eq!(exports.job(id)?.snapshot["captureQueueDepth"], 2);
        assert_eq!((capture_queue_depth(2), capture_queue_depth(4)), (4, 4));
        let (sender, mut captures) = mpsc::channel(2);
        exports.attach_capture(id, sender)?;
        exports.claim(id, "runner")?;
        assert!(exports.capture_frame(id, "runner", &json!(2)).is_err());
        let second = exports.capture_frame(id, "runner", &json!(1))?;
        assert!(exports.capture_frame(id, "runner", &json!(1)).is_err());
        let first = exports.capture_frame(id, "runner", &json!(0))?;
        assert!(exports.capture_frame(id, "runner", &json!(2)).is_err(), "queue must apply backpressure");
        assert_eq!(captures.try_recv()?.0, 1);
        assert_eq!(captures.try_recv()?.0, 0);
        assert!(exports.capture_frame(id, "runner", &json!(0)).is_err());
        let third = exports.capture_frame(id, "runner", &json!(2))?;
        assert!(exports.capture_frame(id, "runner", &json!(4)).is_err());
        drop((first, second, third));
        Ok(())
    }

    #[test]
    fn queue_depth_is_two_per_worker_within_the_connection_cap() {
        let depths: Vec<_> = (1..=MAX_CAPTURE_CONCURRENCY).map(capture_queue_depth).collect();
        assert_eq!(depths, [2, 4, 4, 4]);
    }

    #[test]
    fn two_workers_get_a_four_frame_reorder_window() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let state = exports.begin(json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}}), &json!({"format":"mp4","duration":1}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?;
        let id = state["id"].as_str().unwrap();
        exports.configure_capture(id, 2)?;
        assert_eq!(exports.job(id)?.snapshot["captureQueueDepth"], 4);
        let (sender, mut captures) = mpsc::channel(4);
        exports.attach_capture(id, sender)?;
        exports.claim(id, "runner")?;
        assert!(exports.capture_frame(id, "runner", &json!(4)).is_err(), "frame 4 is outside the window");
        let held: Vec<_> = [3, 1, 2, 0].iter().map(|frame| exports.capture_frame(id, "runner", &json!(frame))).collect::<Result<_>>()?;
        assert!(exports.capture_frame(id, "runner", &json!(4)).is_err(), "a full channel applies backpressure");
        for expected in [3, 1, 2, 0] { assert_eq!(captures.try_recv()?.0, expected); }
        let next = exports.capture_frame(id, "runner", &json!(4))?;
        assert!(exports.capture_frame(id, "runner", &json!(9)).is_err(), "window slides to frames 5..=8");
        drop((held, next));
        Ok(())
    }

    #[test]
    fn late_progress_cannot_regress_artifact_saving() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let state = exports.begin(json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}}), &json!({"format":"mp4","duration":0.2}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?;
        let id = state["id"].as_str().unwrap();
        exports.claim(id, "runner")?;
        exports.begin_upload(id, "runner")?;
        let state = exports.update(id, "runner", &json!({"phase":"rendering","progress":{"completed":1,"total":2}}))?;
        assert_eq!(state["phase"], "saving");
        assert_eq!(state["progress"]["completed"], 2);
        Ok(())
    }

    #[test]
    fn saving_preserves_an_output_created_after_render_started() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/export-output-tests");
        fs::create_dir_all(&temporary)?;
        for move_artifact in [false, true] {
            let root = tempfile::tempdir_in(&temporary)?;
            let artifact = root.path().join("artifact.png");
            fs::write(&artifact, b"new rendered artifact")?;
            let output = root.path().join("output.png");
            // Another writer can create the destination after the CLI's preflight.
            fs::write(&output, b"other writer's output")?;
            assert!(save_artifact(&artifact, "image/png", &output, move_artifact).unwrap_err().to_string().contains("Output already exists"));
            assert_eq!(fs::read(&output)?, b"other writer's output");
            assert_eq!(fs::read(&artifact)?, b"new rendered artifact");
            assert_eq!(fs::read_dir(root.path())?.count(), 2, "failed saving leaves no temporary output");
        }
        Ok(())
    }

    fn completed(exports: &mut Exports, kind: &str) -> Result<(String, PathBuf)> {
        let state = exports.begin(json!({"document":{"settings":{"width":64,"height":48,"fps":30,"duration":1}}}), &json!({"format":"mp4"}), &Value::Null, &json!({"kind":kind}), ExportInputs::default())?;
        let id = state["id"].as_str().unwrap().to_owned();
        exports.claim(&id, "native")?;
        let (path, _) = exports.begin_upload(&id, "native")?;
        fs::write(&path, b"rendered")?;
        exports.end_upload(&id, Some(path.clone()))?;
        exports.finish(&id, &json!({"status":"completed","cleaned":true}), Ok(()))?;
        Ok((id, path))
    }

    #[test]
    fn saved_artifacts_move_out_and_unreachable_ones_go_on_reopen() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/export-retention-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(&temporary)?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let (studio, studio_artifact) = completed(&mut exports, "user")?;
        let (cli, cli_artifact) = completed(&mut exports, "cli")?;
        let (saved, saved_artifact) = completed(&mut exports, "agent")?;
        // Studio may still deliver the export it accepted after other exports start.
        assert!(studio_artifact.exists() && exports.artifact(&studio).is_ok());
        assert!(cli_artifact.exists(), "an unsaved CLI render keeps its artifact for its caller");
        let output = root.path().join("delivered.mp4");
        save_artifact(&saved_artifact, "video/mp4", &output, true)?;
        assert!(!saved_artifact.exists() && output.exists(), "saving moves the artifact");
        exports.delivered(&saved, &output)?;
        assert_eq!(exports.artifact(&saved)?.0, output, "the saved output still serves this job");
        assert_eq!(exports.read(&saved)?["output"], json!(output));
        let (current, current_artifact) = completed(&mut exports, "cli")?;
        assert!(output.exists());
        let exports_directory = root.path().join(".mh/exports");
        let stray = exports_directory.join(format!("{}.mov", uuid::Uuid::new_v4()));
        fs::write(&stray, b"orphan")?;
        let report = exports_directory.join(format!("{cli}.performance.json"));
        fs::write(&report, b"{}")?;
        let encoder = exports_directory.join(format!("{ENCODE_PREFIX}interrupted"));
        fs::create_dir_all(&encoder)?;
        fs::write(encoder.join("encoded.mp4"), b"partial")?;
        fs::write(exports_directory.join("notes.txt"), b"not ours")?;
        drop(exports);
        let reopened = Exports::open(root.path(), root.path())?;
        assert!(!stray.exists() && !cli_artifact.exists() && !studio_artifact.exists() && !encoder.exists(),
            "unreachable media and encoder folders are removed");
        assert!(output.exists(), "a saved output is never part of the cleanup");
        assert!(current_artifact.exists() && reopened.artifact(&current).is_ok(), "the journaled job keeps its artifact");
        assert!(report.exists() && exports_directory.join("notes.txt").exists());
        Ok(())
    }

    #[test]
    fn mov_recovery_keeps_the_container_and_late_cancel_removes_the_owned_artifact() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/export-state-tests");
        fs::create_dir_all(&temporary)?;
        for cancel in [false, true] {
            let root = tempfile::tempdir_in(&temporary)?;
            let mut exports = Exports::open(root.path(), root.path())?;
            let state = exports.begin(json!({"document":{"settings":{"width":64,"height":48,"fps":30,"duration":1}}}), &json!({"format":"mov"}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?;
            let id = state["id"].as_str().unwrap();
            exports.claim(id, "native")?;
            let (path, _) = exports.begin_upload(id, "native")?;
            fs::write(&path, b"owned test artifact")?;
            exports.end_upload(id, Some(path.clone()))?;
            if cancel { exports.cancel(id, None)?; }
            let state = exports.finish(id, &json!({"status":"completed","cleaned":true}), Ok(()))?;
            assert_eq!(state["locked"], false);
            assert_eq!(state["phase"], if cancel {"cancelled"} else {"completed"});
            assert_eq!(path.exists(), !cancel);
            let restored = Exports::open(root.path(), root.path())?;
            if cancel { assert!(restored.artifact(id).is_err()); }
            else {
                let (source, mime, _) = restored.artifact(id)?;
                assert_eq!(mime, "video/quicktime");
                assert!(save_artifact(&source, mime, &root.path().join("wrong.mp4"), true).is_err());
                assert!(source.exists(), "a rejected output keeps the artifact");
                save_artifact(&source, mime, &root.path().join("saved.mov"), true)?;
                assert_eq!(fs::read(root.path().join("saved.mov"))?, b"owned test artifact");
            }
        }
        Ok(())
    }

    #[test]
    fn cancelled_artifact_cleanup_failure_unlocks_and_survives_the_next_export() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/export-cleanup-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(&temporary)?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let snapshot = json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}});
        let state = exports.begin(snapshot.clone(), &json!({"format":"png"}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?;
        let id = state["id"].as_str().unwrap();
        exports.claim(id, "runner")?;
        let (path, _) = exports.begin_upload(id, "runner")?;
        // A directory at the owned destination makes remove_file fail on all
        // supported platforms, without relying on permissions or a root UID.
        fs::create_dir(&path)?;
        exports.end_upload(id, Some(path.clone()))?;
        exports.cancel(id, None)?;
        let state = exports.finish(id, &json!({"status":"completed","cleaned":true}), Ok(()))?;
        assert_eq!(state["phase"], "cancelled");
        assert_eq!(state["locked"], false);
        assert_eq!(state["saved"], false);
        assert!(state["cleanupError"].as_str().is_some());
        assert_eq!(exports.job(id)?.artifact.as_ref(), Some(&path));
        assert!(exports.artifact(id).is_err(), "cancelled leftovers are never deliverable");
        assert!(exports.pending_cleanup.contains_key(id));

        let next = exports.begin(snapshot, &json!({"format":"png"}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?;
        assert_ne!(next["id"], id);
        let reopened = Exports::open(root.path(), root.path())?;
        assert!(reopened.pending_cleanup.contains_key(id), "replacing the visible job retains cleanup ownership");
        drop(reopened);
        fs::remove_dir(&path)?;
        fs::write(&path, b"owned leftover")?;
        let recovered = Exports::open(root.path(), root.path())?;
        assert!(!path.exists());
        assert!(recovered.pending_cleanup.is_empty());
        Ok(())
    }

    #[test]
    fn finalization_waits_for_upload_and_cleanup_and_accepts_a_missing_cancelled_file() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/export-cleanup-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(&temporary)?;
        let mut exports = Exports::open(root.path(), root.path())?;
        let state = exports.begin(json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}}), &json!({"format":"png"}), &Value::Null, &json!({"kind":"user"}), ExportInputs::default())?;
        let id = state["id"].as_str().unwrap();
        exports.claim(id, "runner")?;
        let (path, _) = exports.begin_upload(id, "runner")?;
        exports.cancel(id, None)?;
        assert!(exports.finish(id, &json!({"status":"cancelled","cleaned":true}), Ok(())).is_err());
        assert!(exports.locked());
        exports.end_upload(id, Some(path))?;
        assert!(exports.finish(id, &json!({"status":"cancelled","cleaned":false}), Ok(())).is_err());
        assert!(exports.locked());
        let state = exports.finish(id, &json!({"status":"cancelled","cleaned":true}), Ok(()))?;
        assert_eq!(state["locked"], false);
        assert!(state.get("cleanupError").is_none());
        assert!(exports.job(id)?.artifact.is_none());
        assert!(exports.pending_cleanup.is_empty());
        Ok(())
    }
}

#[derive(Default)]
pub struct ExportInputs {
    pub originals: Vec<Value>,
}

pub struct Job {
    pub performance: Option<ExportPerformance>,
    pub snapshot: Value,
    pub inputs: ExportInputs,
    pub state: Value,
    pub runner: Option<String>,
    pub reported: Option<Value>,
    pub artifact: Option<PathBuf>,
    pub uploading: bool,
    pub worker_started: bool,
    capture: Option<mpsc::Sender<FrameCapture>>,
    next_frame: u64,
    requested_frames: BTreeSet<u64>,
}
pub struct Exports {
    root: PathBuf,
    jobs: HashMap<String, Job>,
    // Only ordinary exports are journaled. A preview shares the export slot but
    // owns a short-lived directory until the next preview or session teardown.
    current: Option<String>,
    scratch: PathBuf,
    preview: Option<(String, tempfile::TempDir)>,
    // Failed file removal must not keep the export slot busy once renderers exit.
    // Persist identities independently of `current`, so starting another job
    // cannot forget an owned artifact that still needs cleanup.
    pending_cleanup: HashMap<String, Value>,
}
impl Exports {
    pub fn open(root: &Path, scratch: &Path) -> Result<Self> {
        let mut exports = Self {
            root: root.into(),
            jobs: HashMap::new(),
            current: None,
            scratch: scratch.into(),
            preview: None,
            pending_cleanup: HashMap::new(),
        };
        let path = root.join(".mh/export-state.json");
        match fs::read(&path) {
            Ok(bytes) => {
                let mut record: Value = serde_json::from_slice(&bytes)?;
                let id = record["state"]["id"]
                    .as_str()
                    .context("Invalid export journal")?
                    .to_owned();
                uuid::Uuid::parse_str(&id)?;
                if record["version"] != 1 {
                    bail!("Invalid export journal");
                }
                if let Some(pending) = record.get("pendingCleanup") {
                    for (id, request) in pending.as_object().context("Invalid export cleanup journal")? {
                        uuid::Uuid::parse_str(id)?;
                        artifact_extension(request)?;
                        exports.pending_cleanup.insert(id.clone(), request.clone());
                    }
                }
                if record["state"]["previewOnly"] == true {
                    // Older versions journaled previews in the ordinary export slot.
                    // Only this UUID is known to belong to a preview; do not guess
                    // which of the other existing files were real deliveries.
                    let dir = root.join(".mh/exports");
                    let ext = artifact_extension(&record["state"]["request"])?;
                    for name in [format!("{id}.{ext}"), format!("{id}.{ext}.tmp"), format!("{id}.performance.json")] {
                        match fs::remove_file(dir.join(name)) {
                            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
                            _ => {},
                        }
                    }
                    fs::remove_file(&path)?;
                    return Ok(exports);
                }
                if record["state"]["locked"] == true {
                    record["state"]["phase"] = json!("failed");
                    record["state"]["locked"] = json!(false);
                    record["state"]["error"] =
                        json!("Daemon interrupted the export; start a new export explicitly");
                    record["state"]["cleanup"] = json!("daemon-interrupted");
                    record["state"]["saved"] = json!(false);
                    // A completion write may have failed after rendering. The
                    // previous active journal still owns this exact job's file.
                    artifact_extension(&record["state"]["request"])?;
                    exports.pending_cleanup.insert(id.clone(), record["state"]["request"].clone());
                    for extension in ARTIFACTS.iter().flat_map(|&(_, ext, _)| [ext.to_owned(), format!("{ext}.tmp")]) {
                        let _ = fs::remove_file(
                            root.join(".mh/exports").join(format!("{id}.{extension}")),
                        );
                    }
                }
                let artifact = if record["state"]["phase"] == "completed" {
                    let extension = artifact_extension(&record["state"]["request"])?;
                    let path = root.join(".mh/exports").join(format!("{id}.{extension}"));
                    // A CLI render moves its artifact to the saved output.
                    let output = record["state"]["output"].as_str().map(PathBuf::from);
                    path.is_file().then_some(path)
                        .or_else(|| output.filter(|output| output.is_file()))
                } else {
                    None
                };
                exports.current = Some(id.clone());
                exports.jobs.insert(
                    id,
                    Job {
                        performance: None,
                        snapshot: record["snapshot"].clone(),
                        inputs: ExportInputs::default(),
                        state: record["state"].clone(),
                        runner: None,
                        reported: None,
                        artifact,
                        uploading: false,
                        worker_started: false,
                        capture: None,
                        next_frame: 0,
                        requested_frames: BTreeSet::new(),
                    },
                );
                exports.retry_artifact_cleanup();
                exports.persist()?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        exports.remove_orphans();
        Ok(exports)
    }
    /// After a restart only the journaled job is reachable. Remove other export
    /// media (and encoder folders of an interrupted export); performance
    /// reports are small and stay readable by id.
    fn remove_orphans(&self) {
        let directory = self.root.join(".mh/exports");
        let Ok(entries) = fs::read_dir(&directory) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.starts_with(ENCODE_PREFIX) {
                if entry.file_type().is_ok_and(|kind| kind.is_dir()) { let _ = fs::remove_dir_all(entry.path()); }
                continue;
            }
            let Some((stem, extension)) = name.split_once('.') else { continue };
            let extension = extension.strip_suffix(".tmp").unwrap_or(extension);
            if uuid::Uuid::parse_str(stem).is_err() || self.current.as_deref() == Some(stem)
                || self.pending_cleanup.contains_key(stem)
                || !ARTIFACTS.iter().any(|&(_, artifact, _)| artifact == extension) {
                continue;
            }
            let _ = fs::remove_file(entry.path());
        }
    }
    /// The CLI saved this job's artifact to `output`, which now holds it.
    pub fn delivered(&mut self, id: &str, output: &Path) -> Result<()> {
        let job = self.job_mut(id)?;
        job.artifact = Some(output.to_owned());
        job.state["output"] = json!(output);
        if self.current.as_deref() == Some(id) { self.persist()?; }
        Ok(())
    }
    fn persist(&self) -> Result<()> {
        if let Some(id) = &self.current {
            let job = &self.jobs[id];
            files::atomic_json(
                &self.root.join(".mh/export-state.json"),
                &json!({"version":1,"state":job.state,"snapshot":job.snapshot,"pendingCleanup":self.pending_cleanup}),
            )?;
        }
        Ok(())
    }
    fn retry_artifact_cleanup(&mut self) {
        for (id, request) in self.pending_cleanup.clone() {
            let Ok(extension) = artifact_extension(&request) else { continue; };
            let path = self.root.join(".mh/exports").join(format!("{id}.{extension}"));
            match fs::remove_file(&path) {
                Ok(()) => {},
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
                Err(error) => {
                    if let Some(job) = self.jobs.get_mut(&id) {
                        job.artifact = Some(path);
                        job.state["cleanupError"] = json!(format!("Could not remove export artifact: {error}"));
                    }
                    continue;
                },
            }
            self.pending_cleanup.remove(&id);
            if let Some(job) = self.jobs.get_mut(&id) {
                job.artifact = None;
                job.state.as_object_mut().unwrap().remove("cleanupError");
            }
        }
    }
    pub fn job(&self, id: &str) -> Result<&Job> {
        self.jobs.get(id).context("Unknown export task")
    }
    fn job_mut(&mut self, id: &str) -> Result<&mut Job> {
        self.jobs.get_mut(id).context("Unknown export task")
    }
    fn owned(&mut self, id: &str, runner: &str) -> Result<&mut Job> {
        let job = self.job_mut(id)?;
        if runner.is_empty() || job.runner.as_deref() != Some(runner) {
            bail!("Renderer ownership differs");
        }
        Ok(job)
    }
    pub fn discard_preview(&mut self) {
        if let Some((id, _dir)) = self.preview.take() {
            self.jobs.remove(&id);
        }
    }
    /// An active export owns these versions even when the editor moves on.
    pub fn retained_generations(&self) -> HashSet<String> {
        self.jobs.values().filter(|job| job.state["locked"] == true)
            .filter_map(|job| job.snapshot["generation"].as_str().map(str::to_owned)).collect()
    }
    pub fn retained_assets(&self) -> Result<Vec<Value>> {
        let mut retained = Vec::new();
        for job in self.jobs.values().filter(|job| job.state["locked"] == true) {
            retained.extend(domain::library::runtime_references(&job.snapshot["document"], &job.snapshot["schema"],
                job.snapshot["sourceAssets"].as_array().context("Missing export source assets")?)?);
        }
        Ok(retained)
    }
    fn visible_job(&self) -> Option<&Job> {
        self.preview.as_ref().and_then(|(id, _)| self.jobs.get(id))
            .filter(|job| job.state["locked"] == true)
            .or_else(|| self.current.as_ref().and_then(|id| self.jobs.get(id)))
    }
    pub fn current(&self) -> Value {
        self.visible_job().map(|job| job.state.clone()).unwrap_or(Value::Null)
    }
    pub fn locked(&self) -> bool {
        self.visible_job().is_some_and(|job| job.state["locked"] == true)
    }
    pub fn read(&self, id: &str) -> Result<Value> {
        Ok(self.job(id)?.state.clone())
    }
    pub fn begin(&mut self, snapshot: Value, request: &Value, owner: &Value, initiator: &Value, inputs: ExportInputs) -> Result<Value> {
        if self.locked() {
            bail!("An export is already running");
        }
        if !matches!(initiator["kind"].as_str(), Some("user" | "agent" | "cli")) {
            bail!("Export initiator must be user, agent or cli");
        }
        if initiator.get("name").is_some_and(|name| name.as_str().is_none_or(|name| name.len() > 100 || name.chars().any(char::is_control))) {
            bail!("Invalid export initiator name");
        }
        let plan = domain::export_plan::plan(&snapshot["document"]["settings"], request)?;
        self.retry_artifact_cleanup();
        let id = uuid::Uuid::new_v4().to_string();
        let mut state = json!({"id":id,"phase":"preparing","locked":true,"request":plan["request"],"plan":plan,"cancelRequested":false,"rendered":false,"saved":false,"sceneClaimed":false,"recordPerformance":snapshot["recordPerformance"]==true,
            "buildId":snapshot["buildId"],"revision":snapshot["document"]["revision"],"startedAt":super::studio::now(),"initiator":initiator});
        if !owner.is_null() {
            state["owner"] = owner.clone();
        }
        let preview_dir = if snapshot["exportPreview"].is_object() {
            state["previewOnly"] = json!(true);
            Some(tempfile::Builder::new().prefix("effect-preview-").tempdir_in(&self.scratch)?)
        } else { None };
        self.jobs.insert(
            id.clone(),
            Job {
                performance: if snapshot["recordPerformance"] == true { Some(ExportPerformance::new(&id, &snapshot, &plan, json!({}), std::time::Instant::now())) } else { None },
                snapshot,
                inputs,
                state: state.clone(),
                runner: None,
                reported: None,
                artifact: None,
                uploading: false,
                worker_started: true,
                capture: None,
                next_frame: 0,
                requested_frames: BTreeSet::new(),
            },
        );
        if let Some(dir) = preview_dir {
            self.discard_preview();
            self.preview = Some((id, dir));
            return Ok(state);
        }
        let previous = self.current.replace(id.clone());
        if let Err(error) = self.persist() {
            self.jobs.remove(&id);
            self.current = previous;
            return Err(error);
        }
        if let Some(previous) = previous {
            // Completed reports are on disk; do not retain every run's frame array.
            self.job_mut(&previous)?.performance = None;
            self.job_mut(&previous)?
                .state
                .as_object_mut()
                .unwrap()
                .shift_remove("preview");
        }
        Ok(state)
    }
    pub fn claim(&mut self, id: &str, runner: &str) -> Result<Value> {
        let job = self.job_mut(id)?;
        if job.state["locked"] != true || job.state["cancelRequested"] == true {
            bail!("Export is no longer active");
        }
        if runner.is_empty() || job.runner.as_deref().is_some_and(|owner| owner != runner) {
            bail!("Export already has a renderer");
        }
        job.runner = Some(runner.into());
        job.state["sceneClaimed"] = json!(true);
        let mut snapshot = job.snapshot.clone();
        snapshot["id"] = json!(id);
        snapshot["request"] = job.state["request"].clone();
        Ok(snapshot)
    }
    pub fn configure_capture(&mut self, id: &str, concurrency: usize) -> Result<()> {
        if !(1..=MAX_CAPTURE_CONCURRENCY).contains(&concurrency) { bail!("Invalid capture concurrency"); }
        let job = self.job_mut(id)?;
        if job.capture.is_some() || job.runner.is_some() { bail!("Export renderer already initialized"); }
        job.snapshot["captureConcurrency"] = json!(concurrency);
        job.snapshot["captureQueueDepth"] = json!(capture_queue_depth(concurrency));
        Ok(())
    }
    pub fn attach_capture(&mut self, id: &str, sender: mpsc::Sender<FrameCapture>) -> Result<()> {
        let job = self.job_mut(id)?;
        if job.capture.is_some() || job.state["locked"] != true {
            bail!("Export capture is already attached or inactive");
        }
        job.capture = Some(sender);
        Ok(())
    }
    pub fn capture_frame(&mut self, id: &str, runner: &str, frame: &Value) -> Result<oneshot::Receiver<Result<CapturedFrame>>> {
        let job = self.owned(id, runner)?;
        if job.state["locked"] != true || job.state["cancelRequested"] == true {
            bail!("Export is no longer active");
        }
        let frame = frame.as_u64().context("Frame index must be a non-negative integer")?;
        let depth = job.snapshot["captureQueueDepth"].as_u64().unwrap_or(1);
        if frame < job.next_frame || frame >= job.next_frame + depth || job.requested_frames.contains(&frame) || frame >= domain::number(&job.state["plan"]["frameCount"])? as u64 {
            bail!("Export frame is out of order or outside the requested range");
        }
        let (send, receive) = oneshot::channel();
        job.capture.as_ref().context("Export capture is not attached")?.try_send((frame, send)).context("Export capture is unavailable")?;
        job.requested_frames.insert(frame);
        while job.requested_frames.remove(&job.next_frame) { job.next_frame += 1; }
        Ok(receive)
    }
    /// The PCM mixer resolves clips (including linked video and computed mute)
    /// before returning its first block. Bind the actual inputs to this job for
    /// subsequent integrity checks; never trust a filename supplied by a page.
    pub fn bind_audio_inputs(&mut self, id: &str, runner: &str, hashes: &Value) -> Result<()> {
        let job = self.owned(id, runner)?;
        if job.state["request"]["format"] != "wav" || job.state["locked"] != true { bail!("Not an active WAV job"); }
        let hashes = hashes.as_array().context("Audio mixer did not report its inputs")?;
        let allowed = domain::library::runtime_references(&job.snapshot["document"], &job.snapshot["schema"],
            job.snapshot["sourceAssets"].as_array().context("Missing source assets")?)?;
        let media: HashMap<_, _> = allowed.into_iter().filter(|r| matches!(r["kind"].as_str(), Some("audio" | "video")))
            .map(|r| (r["$asset"].as_str().unwrap().to_owned(), r)).collect();
        job.inputs.originals = hashes.iter().map(|hash| media.get(hash.as_str().unwrap_or("")).cloned()
            .context("Audio mixer referenced an original outside the export snapshot")).collect::<Result<_>>()?;
        Ok(())
    }
    pub fn performance(&self, id: &str) -> Result<Value> {
        let job=self.job(id)?;
        if let Some(perf)=&job.performance {return Ok(perf.read());}
        files::json(&self.root.join(".mh/exports").join(format!("{id}.performance.json")))
    }
    pub fn performance_stage(&mut self, id:&str, name:&str, start:std::time::Instant) {
        if let Ok(job)=self.job_mut(id) {if let Some(perf)=&mut job.performance {perf.stage(name,start);}}
    }
    pub fn performance_mut(&mut self, id:&str) -> Option<&mut ExportPerformance> {self.job_mut(id).ok()?.performance.as_mut()}
    pub fn record_performance(&mut self, id:&str, runner:&str, batch:&Value) -> Result<()> {
        let job=self.owned(id,runner)?;
        if job.state["locked"]!=true {bail!("Export has finished");}
        let perf=job.performance.as_mut().context("Performance recording is disabled")?;
        perf.merge(batch)?;
        if let Some(browser)=batch["browser"].as_str().filter(|v|v.len()<1024) {perf.report["environment"]["browser"]=json!(browser);}
        Ok(())
    }
    pub fn update(&mut self, id: &str, runner: &str, update: &Value) -> Result<Value> {
        let job = self.owned(id, runner)?;
        if job.state["locked"] != true || job.state["rendered"] == true {
            return Ok(job.state.clone());
        }
        if !matches!(
            update["phase"].as_str(),
            Some(
                "preparing"
                    | "awaiting-action"
                    | "rendering"
                    | "paused"
                    | "resuming"
                    | "finalizing"
                    | "cancelling"
                    | "saving"
            )
        ) {
            bail!("Invalid export phase");
        }
        job.state["phase"] = if job.state["cancelRequested"] == true {
            json!("cancelling")
        } else {
            update["phase"].clone()
        };
        if domain::number(&update["progress"]["completed"]).is_ok()
            && domain::number(&update["progress"]["total"]).is_ok()
        {
            job.state["progress"] = update["progress"].clone();
        }
        Ok(job.state.clone())
    }
    pub fn preview(&mut self, id: &str, runner: &str, update: &Value) -> Result<Value> {
        let job = self.owned(id, runner)?;
        if job.state["locked"] != true || job.state["cancelRequested"] == true {
            return Ok(job.state.clone());
        }
        if !domain::safe_integer(&update["frame"])
            || domain::number(&update["frame"])? < 1.0
            || domain::number(&update["frame"])? > domain::number(&job.state["plan"]["frameCount"])?
        {
            bail!("Invalid export preview");
        }
        let encoded = update["base64"]
            .as_str()
            .filter(|text| text.len() <= 700000)
            .context("Invalid export preview")?;
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded)?;
        if bytes.len() > 512000 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            bail!("Invalid preview PNG");
        }
        if job.state["preview"]["frame"]
            .as_f64()
            .is_none_or(|frame| frame < update["frame"].as_f64().unwrap())
        {
            let time = domain::number(&job.state["request"]["start"])?
                + (domain::number(&update["frame"])? - 1.0)
                    / domain::number(&job.state["request"]["fps"])?;
            job.state["preview"] = json!({"frame":update["frame"],"time":time,"base64":encoded});
        }
        Ok(job.state.clone())
    }
    pub fn cancel(&mut self, id: &str, reason: Option<&str>) -> Result<Value> {
        let job = self.job_mut(id)?;
        if job.state["locked"] != true {
            return Ok(job.state.clone());
        }
        job.state["cancelRequested"] = json!(true);
        job.state["phase"] = json!("cancelling");
        if let Some(reason) = reason {
            job.state["error"] = json!(reason);
        } else {
            job.state.as_object_mut().unwrap().shift_remove("error");
        }
        if job.runner.is_none() && !job.worker_started {
            job.state["phase"] = json!(if reason.is_some() {
                "failed"
            } else {
                "cancelled"
            });
            job.state["locked"] = json!(false);
        }
        let result = job.state.clone();
        if result["previewOnly"] != true { self.persist()?; }
        Ok(result)
    }
    pub fn report(&mut self, id: &str, runner: &str, result: &Value) -> Result<Value> {
        let job = self.owned(id, runner)?;
        if job.state["locked"] != true {
            return Ok(job.state.clone());
        }
        if result["cleaned"] != true {
            bail!("Renderer cleanup has not finished");
        }
        job.reported = Some(result.clone());
        job.state["phase"] = json!(if job.state["cancelRequested"] == true {
            "cancelling"
        } else {
            "finalizing"
        });
        Ok(job.state.clone())
    }
    pub fn begin_upload(&mut self, id: &str, runner: &str) -> Result<(PathBuf, PathBuf)> {
        let directory = self.preview.as_ref().filter(|(preview, _)| preview == id)
            .map(|(_, dir)| dir.path().to_owned()).unwrap_or_else(|| self.root.join(".mh/exports"));
        let job = self.owned(id, runner)?;
        if job.state["locked"] != true
            || job.state["cancelRequested"] == true
            || job.uploading
            || job.artifact.is_some()
        {
            bail!("Export cannot accept an artifact");
        }
        let extension = artifact_extension(&job.state["request"])?;
        fs::create_dir_all(&directory)?;
        let path = directory.join(format!("{id}.{extension}"));
        let temporary = directory.join(format!("{id}.{extension}.tmp"));
        job.uploading = true;
        job.state["rendered"] = json!(true);
        job.state["phase"] = json!("saving");
        let total=job.state["plan"].get("sampleCount").unwrap_or(&job.state["plan"]["frameCount"]);
        job.state["progress"] = json!({"completed":total,"total":total});
        Ok((path, temporary))
    }
    pub fn end_upload(&mut self, id: &str, path: Option<PathBuf>) -> Result<Value> {
        let job = self.job_mut(id)?;
        job.uploading = false;
        job.artifact = path;
        job.state["saved"] = json!(job.artifact.is_some());
        Ok(job.state.clone())
    }
    pub fn finish(&mut self, id: &str, result: &Value, verification: Result<()>) -> Result<Value> {
        let job = self.job_mut(id)?;
        if job.state["locked"] != true {
            return Ok(job.state.clone());
        }
        if result["cleaned"] != true || job.uploading {
            bail!("The export Scene and upload must be cleaned before unlocking");
        }
        job.capture = None;
        job.state["cleanup"] = json!(if result["forcedTermination"] == true {
            "browser-terminated"
        } else {
            "scene-complete"
        });
        if result["status"] == "completed"
            && job.state["cancelRequested"] != true
            && job.artifact.is_some()
        {
            match verification {
                Ok(()) => {
                    job.state["phase"] = json!("completed");
                    if result["stats"].is_object() { job.state["stats"] = result["stats"].clone(); }
                    // The encoder reports whether it actually included a track;
                    // configured audio alone does not prove that a track exists.
                    if matches!(result["audio"].as_str(), Some("included" | "none" | "silent" | "not-applicable")) {
                        job.state["audio"] = result["audio"].clone();
                    }
                },
                Err(error) => {
                    job.state["phase"] = json!("failed");
                    job.state["error"] = json!(format!("{error:#}"));
                }
            }
        } else {
            job.state["phase"] = json!(if job.state["cancelRequested"] == true && job.state.get("error").is_none() {
                "cancelled"
            } else if job.state.get("error").is_some()
                || matches!(result["status"].as_str(), Some("failed" | "completed"))
            {
                "failed"
            } else {
                "cancelled"
            });
            if job.state.get("error").is_none() {
                if let Some(error) = result.get("error") {
                    job.state["error"] = error.clone();
                } else if result["status"] == "completed" && job.state["cancelRequested"] != true {
                    job.state["error"] = json!("Rendering finished without a saved artifact");
                }
            }
        }
        if job.state["phase"] != "completed" {
            if let Some(path) = job.artifact.as_ref() {
                match fs::remove_file(path) {
                    Ok(()) => job.artifact = None,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => job.artifact = None,
                    Err(error) => {
                        job.state["cleanupError"] = json!(format!("Could not remove export artifact: {error}"));
                    }
                }
            }
            job.state["saved"] = json!(false);
        }
        job.state["locked"] = json!(false);
        let preview = job.state["previewOnly"] == true;
        let pending_cleanup = (!preview && job.state.get("cleanupError").is_some()).then(|| job.state["request"].clone());
        if let Some(request) = pending_cleanup {
            self.pending_cleanup.insert(id.to_owned(), request);
        }
        // All of finish, including this synchronous write, holds the caller's
        // export mutex. Publish success only if its completion journal is durable.
        let persisted = if preview { Ok(()) } else { self.persist() };
        if let Err(error) = &persisted {
            let job = self.job_mut(id)?;
            let previous = job.state["error"].as_str().map(str::to_owned);
            job.state["phase"] = json!("failed");
            job.state["saved"] = json!(false);
            job.state["error"] = json!(format!("Export completion journal could not be saved: {error:#}{}",
                previous.map(|message| format!("; {message}")).unwrap_or_default()));
            // Keep ownership without exposing an unjournaled success. A later
            // export can retry cleanup; after a crash the old active journal
            // identifies the same file and follows interrupted-export cleanup.
            let request = job.artifact.as_ref().map(|_| job.state["request"].clone());
            if let Some(request) = request { self.pending_cleanup.insert(id.to_owned(), request); }
        }
        let job = self.job_mut(id)?;
        if let Some(perf)=&mut job.performance {perf.finish(&job.state,job.artifact.as_deref());}
        let state = job.state.clone();
        if preview { return Ok(state); }
        let report=job.performance.as_ref().map(|p|p.read());
        if let Some(report)=report {
            let path=self.root.join(".mh/exports").join(format!("{id}.performance.json"));
            if let Err(error)=fs::create_dir_all(path.parent().unwrap()).and_then(|_|files::atomic_json(&path,&report).map_err(std::io::Error::other)) {
                eprintln!("Could not persist export performance: {error}");
            }
        }
        persisted?;
        Ok(state)
    }
    pub fn artifact(&self, id: &str) -> Result<(PathBuf, &'static str, u64)> {
        let job = self.job(id)?;
        if job.state["phase"] != "completed" {
            bail!("No saved artifact");
        }
        let path = job.artifact.clone().context("No saved artifact")?;
        let size = fs::metadata(&path)?.len();
        let (_,_,mime) = artifact_type(&job.state["request"])?;
        Ok((path, mime, size))
    }
}
const ARTIFACTS: &[(&str,&str,&str)] = &[
    ("png","png","image/png"), ("mp4","mp4","video/mp4"), ("mov","mov","video/quicktime"),
    ("gif","gif","image/gif"), ("webp","webp","image/webp"), ("apng","apng","image/apng"),
    ("png-sequence","zip","application/zip"), ("wav","wav","audio/wav"),
];
fn artifact_type(request:&Value)->Result<(&'static str,&'static str,&'static str)> {
    ARTIFACTS.iter().copied().find(|&(format,_,_)|request["format"]==format).context("Unsupported artifact format")
}
fn artifact_extension(request:&Value)->Result<&'static str> { Ok(artifact_type(request)?.1) }
pub fn format_for_output(path:&Path)->Result<&'static str>{
    ARTIFACTS.iter().find(|&&(_,ext,_)|path.extension().and_then(|e|e.to_str()).is_some_and(|e|e.eq_ignore_ascii_case(ext)))
        .map(|&(format,_,_)|format).context("Unsupported output extension; use .mp4, .mov, .gif, .webp, .apng, .png, .zip or .wav")
}
/// Publish `path` at `output` without replacing an existing file. With
/// `move_artifact` the cached artifact moves there (a rename on the same
/// volume), so a multi-gigabyte export is neither copied nor kept twice.
pub fn save_artifact(path: &Path, mime: &str, output: &Path, move_artifact: bool) -> Result<Value> {
    let extension=ARTIFACTS.iter().find(|&&(_,_,ty)|ty==mime).map(|&(_,ext,_)|ext).context("Unsupported artifact format")?;
    if !output.is_absolute()
        || output
            .extension()
            .and_then(|extension| extension.to_str())
            .is_none_or(|value| value.to_lowercase() != extension)
    {
        bail!("Choose an absolute output path ending in .{extension}");
    }
    let parent = output.parent().context("Output directory required")?;
    if move_artifact && crate::platform::move_new_file(path, output)? {
        crate::platform::sync_directory(parent)?;
        return Ok(json!({"output":output,"bytes":fs::metadata(output)?.len()}));
    }
    let temporary = tempfile::NamedTempFile::new_in(parent)?;
    let bytes = fs::copy(path, temporary.path())?;
    temporary.as_file().sync_all()?;
    crate::platform::persist_new_file(temporary, output)?;
    crate::platform::sync_directory(parent)?;
    // Another volume: the output is a complete copy, so drop the cached one.
    if move_artifact { let _ = fs::remove_file(path); }
    Ok(json!({"output":output,"bytes":bytes}))
}
