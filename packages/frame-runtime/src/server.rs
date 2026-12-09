use anyhow::Result;
use axum::{
    extract::{Path as AxumPath, State},
    http::{header, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use mh_project_store::assets::Assets;
use std::{
    collections::HashMap,
    io::Read,
    net::Ipv4Addr,
    path::{Component, Path, PathBuf},
    sync::{Arc, RwLock},
};
use tokio::sync::oneshot;

const SHELL_HTML: &str = "<!doctype html><meta charset=\"utf-8\"><body style=\"margin:0;background:transparent\"><div id=\"root\"></div></body>";

#[derive(Default)]
struct MountedAssets {
    builds: HashMap<String, PathBuf>,
    originals_root: Option<PathBuf>,
}

pub struct ArtifactServer {
    base_url: String,
    state: Arc<RwLock<MountedAssets>>,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl ArtifactServer {
    pub async fn start() -> Result<Self> {
        let state = Arc::new(RwLock::new(MountedAssets::default()));
        let router = Router::new()
            .route("/", get(|| async { Html(SHELL_HTML) }))
            .route("/build/{build_id}/{*file}", get(serve_build_file))
            .route("/assets/{hash}", get(serve_original_asset))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let (tx, rx) = oneshot::channel();
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await;
        });
        Ok(Self {
            base_url: format!("http://127.0.0.1:{port}"),
            state,
            shutdown: Some(tx),
            task: Some(task),
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn mount_build(
        &self,
        build_id: impl Into<String>,
        directory: PathBuf,
        originals_root: Option<PathBuf>,
    ) {
        let mut guard = self.state.write().unwrap();
        guard.builds.insert(build_id.into(), directory);
        guard.originals_root = originals_root;
    }

    pub fn clear(&self) {
        let mut guard = self.state.write().unwrap();
        guard.builds.clear();
        guard.originals_root = None;
    }

    pub async fn close(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

impl Drop for ArtifactServer {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

fn safe_relative(relative: &str) -> Option<PathBuf> {
    let mut clean = PathBuf::new();
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(part) => clean.push(part),
            _ => return None,
        }
    }
    if clean.as_os_str().is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn mime_type_for(path: &Path, bytes: &[u8]) -> &'static str {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("html") => "text/html; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("avif") => "image/avif",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("wav") => "audio/wav",
        Some("mp3") => "audio/mpeg",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("glb") => "model/gltf-binary",
        Some("gltf") => "model/gltf+json",
        _ => mh_project_store::assets::identify(bytes)
            .map(|(_, mime)| mime)
            .unwrap_or("application/octet-stream"),
    }
}

async fn serve_build_file(
    State(state): State<Arc<RwLock<MountedAssets>>>,
    AxumPath((build_id, file)): AxumPath<(String, String)>,
) -> Response {
    let Some(relative) = safe_relative(&file) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let root = {
        let guard = state.read().unwrap();
        guard.builds.get(&build_id).cloned()
    };
    let Some(root) = root else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let target = root.join(relative);
    let Ok(bytes) = tokio::fs::read(&target).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let content_type = mime_type_for(&target, &bytes);
    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response()
}

async fn serve_original_asset(
    State(state): State<Arc<RwLock<MountedAssets>>>,
    AxumPath(hash): AxumPath<String>,
) -> Response {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let (originals_root, build_dirs) = {
        let guard = state.read().unwrap();
        (
            guard.originals_root.clone(),
            guard.builds.values().cloned().collect::<Vec<_>>(),
        )
    };
    if let Some(root) = originals_root {
        if let Ok(assets) = Assets::open(&root) {
            if let Ok(original) = assets.open_hash(&hash) {
                let mime = original.media.mime;
                if let Ok(bytes) = original.read_at(0, |file| {
                    let mut buf = Vec::with_capacity(original.size as usize);
                    file.read_to_end(&mut buf)?;
                    Ok(buf)
                }) {
                    return (
                        [
                            (header::CONTENT_TYPE, mime),
                            (header::CACHE_CONTROL, "no-store"),
                        ],
                        bytes,
                    )
                        .into_response();
                }
            }
        }
    }
    for dir in build_dirs {
        let candidate = dir.join("originals").join(&hash);
        if let Ok(bytes) = tokio::fs::read(&candidate).await {
            let content_type = mime_type_for(&candidate, &bytes);
            return (
                [
                    (header::CONTENT_TYPE, content_type),
                    (header::CACHE_CONTROL, "no-store"),
                ],
                bytes,
            )
                .into_response();
        }
    }
    StatusCode::NOT_FOUND.into_response()
}
