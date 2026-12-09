use anyhow::{Context, Result};
use mh_frame_runtime::session::{FrameOutcome, RenderSession, SessionConfig};
use mh_project_store::{
    build_cache::{BuildCoordinator, BuildPolicy, RolldownDylibBackend, ViteCompatBackend},
    files,
    protocol::{AlphaMode, BuilderKind, EditOperation, FrameRequest, SubprojectId},
    store::ProjectStore,
    workspace::Snapshot,
};
use serde_json::json;
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio_util::sync::CancellationToken;

struct EnvPaths {
    browser: PathBuf,
    dylib: PathBuf,
    core_dist: PathBuf,
    typechecker: PathBuf,
    compat_cli: PathBuf,
    scratch_root: PathBuf,
}

impl EnvPaths {
    fn from_env() -> Result<Self> {
        Ok(Self {
            browser: PathBuf::from(env::var("MH_BROWSER_PATH").context("Set MH_BROWSER_PATH")?),
            dylib: PathBuf::from(
                env::var("MH_SCENE_BUILDER_DYLIB").context("Set MH_SCENE_BUILDER_DYLIB")?,
            ),
            core_dist: PathBuf::from(env::var("MH_CORE_DIST").context("Set MH_CORE_DIST")?),
            typechecker: PathBuf::from(
                env::var("MH_TYPECHECKER_PATH").context("Set MH_TYPECHECKER_PATH")?,
            ),
            compat_cli: PathBuf::from(
                env::var("MH_BUILDER_COMPAT_CLI").context("Set MH_BUILDER_COMPAT_CLI")?,
            ),
            scratch_root: PathBuf::from(
                env::var("MH_E2E_SCRATCH").context("Set MH_E2E_SCRATCH under .tmp/")?,
            ),
        })
    }

    fn coordinator(&self, subproject_id: SubprojectId, cache: &Path, policy: BuildPolicy) -> Result<BuildCoordinator> {
        Ok(BuildCoordinator::new(subproject_id, cache, policy)?
            .with_rust_backend(Box::new(
                RolldownDylibBackend::new(&self.dylib, &self.core_dist)?
                    .with_typechecker(&self.typechecker)?,
            ))
            .with_vite_backend(Box::new(ViteCompatBackend::new("node", &self.compat_cli)?)))
    }
}

fn decode_rgba(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info()?;
    let mut buf = vec![0; reader.output_buffer_size().context("Missing PNG buffer size")?];
    let info = reader.next_frame(&mut buf)?;
    buf.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => buf,
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
            for pixel in buf.chunks_exact(3) {
                out.extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]);
            }
            out
        }
        other => anyhow::bail!("Unexpected PNG color type: {other:?}"),
    };
    Ok((info.width, info.height, rgba))
}

fn diff_pixels(left: &[u8], right: &[u8]) -> (usize, u8) {
    assert_eq!(left.len(), right.len());
    let mut diff = 0;
    let mut max_delta = 0u8;
    for (a, b) in left.chunks_exact(4).zip(right.chunks_exact(4)) {
        let mut delta = 0u8;
        for c in 0..4 {
            delta = delta.max(a[c].abs_diff(b[c]));
        }
        if delta > 0 {
            diff += 1;
            max_delta = max_delta.max(delta);
        }
    }
    (diff, max_delta)
}

#[tokio::test]
#[ignore = "requires Headless Shell and built scene-builder; run explicitly"]
async fn transparent_canvas_matches_across_rust_and_vite_builders() -> Result<()> {
    let paths = EnvPaths::from_env()?;
    fs::create_dir_all(&paths.scratch_root)?;
    let run = tempfile::Builder::new()
        .prefix("alpha-")
        .tempdir_in(&paths.scratch_root)?;
    let project = run.path().join("project");
    fs::create_dir_all(&project)?;
    files::atomic_json(
        &project.join("mh.json"),
        &json!({
            "version": 3,
            "projectType": "standard",
            "runtimeVersion": 1,
            "entry": "scene.js",
            "width": 64,
            "height": 64,
            "duration": 2,
            "fps": 30,
        }),
    )?;
    fs::write(
        project.join("scene.js"),
        r#"export default function({ root }) {
  const box = document.createElement('div');
  Object.assign(box.style, { position: 'absolute', left: '16px', top: '16px', width: '32px', height: '32px', background: 'rgba(255, 0, 0, 0.5)' });
  root.append(box);
  return { prepareFrame() {}, dispose() {} };
}
"#,
    )?;
    let subproject = SubprojectId::new("alpha-check")?;
    let snapshot = Snapshot::read(&project)?;
    let config = snapshot.config()?;
    let document = mh_edit_kernel::standard::create(&config)?;

    let rust_coord = paths.coordinator(subproject.clone(), &run.path().join("cache-rust"), BuildPolicy::ForceRust)?;
    let vite_coord = paths.coordinator(subproject.clone(), &run.path().join("cache-vite"), BuildPolicy::ForceVite)?;
    let rust_build = rust_coord.ensure_build(&project, &snapshot, &config)?;
    let vite_build = vite_coord.ensure_build(&project, &snapshot, &config)?;
    assert_eq!(rust_build.manifest.builder, BuilderKind::RustRolldown);
    assert_eq!(vite_build.manifest.builder, BuilderKind::ViteCompat);

    let cancel = CancellationToken::new();
    let session = RenderSession::start(SessionConfig::new(&paths.browser, run.path()), &cancel).await?;

    session
        .mount_artifact(subproject.clone(), &rust_build.manifest, None, &cancel)
        .await?;
    let FrameOutcome::Rendered(rust_straight) = session
        .render_frame(
            &document,
            FrameRequest {
                subproject_id: subproject.clone(),
                build_id: rust_build.manifest.build_id.clone(),
                revision: 0,
                request_id: 1,
                playhead_id: "motion".into(),
                time: 0.0,
                width: 64,
                height: 64,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected rendered frame");
    };
    let FrameOutcome::Rendered(rust_opaque) = session
        .render_frame(
            &document,
            FrameRequest {
                subproject_id: subproject.clone(),
                build_id: rust_build.manifest.build_id.clone(),
                revision: 0,
                request_id: 2,
                playhead_id: "motion".into(),
                time: 0.0,
                width: 64,
                height: 64,
                alpha: AlphaMode::None,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected opaque frame");
    };

    session
        .mount_artifact(subproject.clone(), &vite_build.manifest, None, &cancel)
        .await?;
    let FrameOutcome::Rendered(vite_straight) = session
        .render_frame(
            &document,
            FrameRequest {
                subproject_id: subproject.clone(),
                build_id: vite_build.manifest.build_id.clone(),
                revision: 0,
                request_id: 1,
                playhead_id: "motion".into(),
                time: 0.0,
                width: 64,
                height: 64,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected vite frame");
    };

    session.close().await?;

    let (_, _, rust_rgba) = decode_rgba(&rust_straight.png)?;
    let (_, _, vite_rgba) = decode_rgba(&vite_straight.png)?;
    let (_, _, opaque_rgba) = decode_rgba(&rust_opaque.png)?;
    assert_eq!(diff_pixels(&rust_rgba, &vite_rgba), (0, 0));

    let corner = &rust_rgba[0..4];
    assert_eq!(corner[3], 0, "straight alpha background pixel must be fully transparent");
    let center_offset = (32 * 64 + 32) * 4;
    let center = &rust_rgba[center_offset..center_offset + 4];
    assert!(center[0] > 200 && center[1] == 0 && center[2] == 0 && (120..=136).contains(&center[3]),
        "expected semi-transparent red pixel, got {center:?}");
    assert_eq!(opaque_rgba[3], 255, "opaque alpha mode must produce alpha 255 background");
    Ok(())
}

#[tokio::test]
#[ignore = "requires Headless Shell, scene-builder, and real fixtures; run explicitly"]
async fn persistent_session_reuses_browser_handles_scrub_reverse_dual_playhead_cancel_and_teardown(
) -> Result<()> {
    let paths = EnvPaths::from_env()?;
    let standard_src = PathBuf::from(
        env::var("MH_E2E_STANDARD_PROJECT").context("Set MH_E2E_STANDARD_PROJECT")?,
    );
    let pro_src = PathBuf::from(env::var("MH_E2E_PRO_PROJECT").context("Set MH_E2E_PRO_PROJECT")?);
    fs::create_dir_all(&paths.scratch_root)?;
    let run = tempfile::Builder::new()
        .prefix("session-")
        .tempdir_in(&paths.scratch_root)?;
    let cache = run.path().join("cache");
    let cancel = CancellationToken::new();

    let session = Arc::new(
        RenderSession::start(SessionConfig::new(&paths.browser, run.path()), &cancel).await?,
    );
    let browser_pid = session.browser_pid().await.context("Missing browser pid")?;
    let profile_dir = session.profile_dir().await.context("Missing profile dir")?;
    assert!(profile_dir.is_dir());

    let std_id = SubprojectId::new("std-session")?;
    let mut std_store = ProjectStore::open(&standard_src, std_id.clone())?;
    let std_coord = paths.coordinator(std_id.clone(), &cache, BuildPolicy::Auto)?;
    let std_build_1 = std_coord.ensure_build(std_store.root(), std_store.snapshot(), std_store.config())?;
    assert!(!std_build_1.cache_hit);
    assert_eq!(std_build_1.manifest.builder, BuilderKind::RustRolldown);

    let std_mounted = session
        .mount_artifact(std_id.clone(), &std_build_1.manifest, Some(std_store.root()), &cancel)
        .await?;
    let std_doc_0 = std_store.ensure_document(&std_mounted.schema)?;

    let FrameOutcome::Rendered(std_first) = session
        .render_frame(
            &std_doc_0.document,
            FrameRequest {
                subproject_id: std_id.clone(),
                build_id: std_build_1.manifest.build_id.clone(),
                revision: std_doc_0.revision,
                request_id: 1,
                playhead_id: "motion".into(),
                time: 0.6,
                width: 480,
                height: 270,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected first standard frame");
    };
    assert!(!std_first.metadata.session_reused);
    assert!(!std_first.metadata.scene_reused);

    let std_edit = std_store.apply_edit(
        &std_mounted.schema,
        &EditOperation {
            subproject_id: std_id.clone(),
            expected_revision: std_doc_0.revision,
            command: "markers".into(),
            request: json!({
                "operation": "upsert",
                "markers": [{"id": "sess1", "start": 0.6, "label": "Cache check", "onResolve": "keep"}],
            }),
        },
    )?;
    let std_build_2 = std_coord.ensure_build(std_store.root(), std_store.snapshot(), std_store.config())?;
    assert!(std_build_2.cache_hit, "marker edit must reuse build artifact");
    assert_eq!(std_build_2.manifest.build_id, std_build_1.manifest.build_id);

    let FrameOutcome::Rendered(std_forward) = session
        .render_frame(
            &std_edit.document,
            FrameRequest {
                subproject_id: std_id.clone(),
                build_id: std_build_2.manifest.build_id.clone(),
                revision: std_edit.revision,
                request_id: 2,
                playhead_id: "motion".into(),
                time: 1.5,
                width: 480,
                height: 270,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected forward standard frame");
    };
    assert!(std_forward.metadata.session_reused);
    assert!(std_forward.metadata.scene_reused);

    let FrameOutcome::Rendered(std_reverse) = session
        .render_frame(
            &std_edit.document,
            FrameRequest {
                subproject_id: std_id.clone(),
                build_id: std_build_2.manifest.build_id.clone(),
                revision: std_edit.revision,
                request_id: 3,
                playhead_id: "motion".into(),
                time: 0.6,
                width: 480,
                height: 270,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected reverse-seek standard frame");
    };
    assert!(std_reverse.metadata.scene_reused);
    assert_eq!(
        diff_pixels(&decode_rgba(&std_first.png)?.2, &decode_rgba(&std_reverse.png)?.2),
        (0, 0),
        "reverse seek must produce identical frame"
    );

    let FrameOutcome::Rendered(timeline_frame) = session
        .render_frame(
            &std_edit.document,
            FrameRequest {
                subproject_id: std_id.clone(),
                build_id: std_build_2.manifest.build_id.clone(),
                revision: std_edit.revision,
                request_id: 1,
                playhead_id: "timeline".into(),
                time: 1.5,
                width: 480,
                height: 270,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected timeline playhead frame");
    };
    assert_eq!(
        diff_pixels(
            &decode_rgba(&std_forward.png)?.2,
            &decode_rgba(&timeline_frame.png)?.2
        ),
        (0, 0),
        "dual playhead must return exact frame for its time"
    );

    let mut handles = Vec::new();
    for (req_id, time) in [(10u64, 0.2), (11, 0.8), (12, 1.2)] {
        let s = session.clone();
        let doc = std_edit.document.clone();
        let req = FrameRequest {
            subproject_id: std_id.clone(),
            build_id: std_build_2.manifest.build_id.clone(),
            revision: std_edit.revision,
            request_id: req_id,
            playhead_id: "motion".into(),
            time,
            width: 480,
            height: 270,
            alpha: AlphaMode::Straight,
        };
        let c = cancel.clone();
        handles.push(tokio::spawn(async move { (req_id, s.render_frame(&doc, req, &c).await) }));
    }
    let mut rendered_ids = Vec::new();
    let mut superseded_ids = Vec::new();
    for handle in handles {
        let (req_id, outcome) = handle.await?;
        match outcome? {
            FrameOutcome::Rendered(r) => rendered_ids.push(r.metadata.request_id),
            FrameOutcome::Superseded { request_id, .. } => superseded_ids.push(request_id),
            FrameOutcome::Cancelled { .. } => panic!("unexpected cancel for {req_id}"),
        }
    }
    assert!(rendered_ids.contains(&12), "latest request 12 must render");
    assert!(
        !superseded_ids.is_empty() || rendered_ids.last() == Some(&12),
        "older requests must never supersede latest"
    );

    let pre_cancelled = CancellationToken::new();
    pre_cancelled.cancel();
    let cancelled = session
        .render_frame(
            &std_edit.document,
            FrameRequest {
                subproject_id: std_id.clone(),
                build_id: std_build_2.manifest.build_id.clone(),
                revision: std_edit.revision,
                request_id: 20,
                playhead_id: "motion".into(),
                time: 0.6,
                width: 480,
                height: 270,
                alpha: AlphaMode::Straight,
            },
            &pre_cancelled,
        )
        .await?;
    assert!(matches!(cancelled, FrameOutcome::Cancelled { request_id: 20 }));

    let pro_id = SubprojectId::new("pro-session")?;
    let mut pro_store = ProjectStore::open(&pro_src, pro_id.clone())?;
    let pro_coord = paths.coordinator(pro_id.clone(), &cache, BuildPolicy::Auto)?;
    let pro_build = pro_coord.ensure_build(pro_store.root(), pro_store.snapshot(), pro_store.config())?;
    assert_eq!(pro_build.manifest.builder, BuilderKind::RustRolldown);
    let pro_mounted = session
        .mount_artifact(pro_id.clone(), &pro_build.manifest, Some(pro_store.root()), &cancel)
        .await?;
    assert_eq!(session.browser_pid().await, Some(browser_pid), "browser process must stay reused across projects");

    let pro_doc_0 = pro_store.ensure_document(&pro_mounted.schema)?;
    let title_id = pro_doc_0.document["instances"]
        .as_object()
        .context("Missing instances")?
        .iter()
        .find(|(_, item)| item["values"]["text"] == "MAKE IT MOVE")
        .map(|(id, _)| id.clone())
        .context("Missing MAKE IT MOVE instance")?;

    let FrameOutcome::Rendered(pro_before) = session
        .render_frame(
            &pro_doc_0.document,
            FrameRequest {
                subproject_id: pro_id.clone(),
                build_id: pro_build.manifest.build_id.clone(),
                revision: pro_doc_0.revision,
                request_id: 1,
                playhead_id: "motion".into(),
                time: 0.6,
                width: 480,
                height: 270,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected initial pro frame");
    };

    let pro_edited = pro_store.apply_edit(
        &pro_mounted.schema,
        &EditOperation {
            subproject_id: pro_id.clone(),
            expected_revision: pro_doc_0.revision,
            command: "edit".into(),
            request: json!({
                "expectedRevision": pro_doc_0.revision,
                "instanceId": title_id,
                "parameter": "text",
                "value": "SESSION FRAME",
            }),
        },
    )?;
    let pro_build_cached = pro_coord.ensure_build(pro_store.root(), pro_store.snapshot(), pro_store.config())?;
    assert!(pro_build_cached.cache_hit, "Pro parameter edit must reuse build");

    let FrameOutcome::Rendered(pro_after) = session
        .render_frame(
            &pro_edited.document,
            FrameRequest {
                subproject_id: pro_id.clone(),
                build_id: pro_build.manifest.build_id.clone(),
                revision: pro_edited.revision,
                request_id: 2,
                playhead_id: "motion".into(),
                time: 0.6,
                width: 480,
                height: 270,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected updated pro frame");
    };
    assert!(pro_after.metadata.scene_reused, "Pro revision update must reuse mounted scene");
    assert_eq!(pro_after.metadata.revision, pro_edited.revision);
    let (changed_pixels, _) = diff_pixels(
        &decode_rgba(&pro_before.png)?.2,
        &decode_rgba(&pro_after.png)?.2,
    );
    assert!(changed_pixels > 0, "Pro title update must change rendered pixels");

    let entry_path = pro_store
        .root()
        .join(pro_store.config()["entry"].as_str().unwrap());
    let original_entry = fs::read(&entry_path)?;
    fs::write(
        &entry_path,
        [original_entry.as_slice(), b"\nconst brokenCheck: string = 12;\n"].concat(),
    )?;
    assert!(pro_store.refresh_snapshot()?);
    let build_err = pro_coord
        .ensure_build(pro_store.root(), pro_store.snapshot(), pro_store.config())
        .unwrap_err();
    assert!(
        build_err.message.contains("TS2322"),
        "Expected TS2322 diagnostic in failed Pro build error, got: {}",
        build_err.message
    );
    let retained = build_err.last_valid.context("Failed rebuild must retain last valid artifact")?;
    assert_eq!(retained.build_id, pro_build.manifest.build_id);
    fs::write(&entry_path, &original_entry)?;
    assert!(pro_store.refresh_snapshot()?);
    let restored = pro_coord.ensure_build(pro_store.root(), pro_store.snapshot(), pro_store.config())?;
    assert!(restored.cache_hit);

    eprintln!(
        "SESSION_METRICS={}",
        json!({
            "standardFirstMs": std_first.metadata.total_ms,
            "standardForwardMs": std_forward.metadata.total_ms,
            "standardReverseMs": std_reverse.metadata.total_ms,
            "proBeforeMs": pro_before.metadata.total_ms,
            "proAfterMs": pro_after.metadata.total_ms,
            "proChangedPixels": changed_pixels,
            "supersededCount": superseded_ids.len(),
        })
    );

    session.close().await?;
    assert!(session.is_closed().await);
    #[cfg(unix)]
    assert_ne!(unsafe { libc::kill(browser_pid as i32, 0) }, 0, "Headless Shell process must be reaped after close");
    assert!(!profile_dir.exists(), "Temporary Chrome profile must be removed after close");
    Ok(())
}

#[tokio::test]
#[ignore = "requires Headless Shell, scene-builder, and compat Vite builder; run explicitly"]
async fn custom_vite_config_routes_to_compat_and_old_sdk_reports_clear_error() -> Result<()> {
    let paths = EnvPaths::from_env()?;
    fs::create_dir_all(&paths.scratch_root)?;
    let run = tempfile::Builder::new()
        .prefix("compat-")
        .tempdir_in(&paths.scratch_root)?;
    let project = run.path().join("custom-vite");
    fs::create_dir_all(&project)?;
    files::atomic_json(
        &project.join("mh.json"),
        &json!({
            "version": 3,
            "projectType": "standard",
            "runtimeVersion": 1,
            "entry": "scene.js",
            "width": 160,
            "height": 90,
            "duration": 2,
            "fps": 30,
        }),
    )?;
    fs::write(
        project.join("vite.config.mjs"),
        "export default { define: { __CUSTOM_BANNER__: JSON.stringify('rgb(0, 180, 90)') } };\n",
    )?;
    fs::write(
        project.join("scene.js"),
        r#"export default function({ root }) {
  root.style.background = __CUSTOM_BANNER__;
  return { prepareFrame() {}, dispose() {} };
}
"#,
    )?;

    let subproject = SubprojectId::new("custom-vite")?;
    let snapshot = Snapshot::read(&project)?;
    let config = snapshot.config()?;
    let document = mh_edit_kernel::standard::create(&config)?;
    let coord = paths.coordinator(subproject.clone(), &run.path().join("cache"), BuildPolicy::Auto)?;
    let built = coord.ensure_build(&project, &snapshot, &config)?;
    assert_eq!(built.manifest.builder, BuilderKind::ViteCompat);

    let cancel = CancellationToken::new();
    let session = RenderSession::start(SessionConfig::new(&paths.browser, run.path()), &cancel).await?;
    session
        .mount_artifact(subproject.clone(), &built.manifest, None, &cancel)
        .await?;
    let FrameOutcome::Rendered(frame) = session
        .render_frame(
            &document,
            FrameRequest {
                subproject_id: subproject,
                build_id: built.manifest.build_id.clone(),
                revision: 0,
                request_id: 1,
                playhead_id: "motion".into(),
                time: 0.0,
                width: 160,
                height: 90,
                alpha: AlphaMode::Straight,
            },
            &cancel,
        )
        .await?
    else {
        panic!("expected custom vite frame");
    };
    session.close().await?;
    let (_, _, rgba) = decode_rgba(&frame.png)?;
    assert_eq!(&rgba[0..4], &[0, 180, 90, 255]);

    if let Ok(old_sdk_project) = env::var("MH_E2E_OLD_SDK_PROJECT") {
        let old_root = PathBuf::from(old_sdk_project);
        let old_snap = Snapshot::read(&old_root)?;
        let old_cfg = old_snap.config()?;
        let old_coord = paths.coordinator(
            SubprojectId::new("old-sdk")?,
            &run.path().join("cache-old"),
            BuildPolicy::Auto,
        )?;
        let err = old_coord
            .ensure_build(&old_root, &old_snap, &old_cfg)
            .unwrap_err();
        assert!(
            err.message.contains("Outdated @motionharness/sdk")
                || err.message.contains("evaluateTimeRemap"),
            "expected clear outdated SDK error, got: {}",
            err.message
        );
    }
    Ok(())
}
