use anyhow::{bail, Result};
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

pub fn browser_port_allowed(port: u16) -> bool {
    port >= 1024
        && !matches!(
            port,
            1719 | 1720
                | 1723
                | 2049
                | 3659
                | 4045
                | 4190
                | 5060
                | 5061
                | 6000
                | 6566
                | 6665..=6669
                | 6697
                | 10080
        )
}

pub async fn bind_browser_listener() -> Result<tokio::net::TcpListener> {
    let mut rejected = Vec::new();
    for _ in 0..128 {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        if browser_port_allowed(listener.local_addr()?.port()) {
            return Ok(listener);
        }
        rejected.push(listener);
    }
    bail!(
        "Could not allocate a browser-compatible loopback port; check the system's TCP ephemeral port range"
    )
}

impl ArtifactServer {
    pub async fn start() -> Result<Self> {
        let state = Arc::new(RwLock::new(MountedAssets::default()));
        let router = Router::new()
            .route("/", get(|| async { Html(SHELL_HTML) }))
            .route("/build/{build_id}/{*file}", get(serve_build_file))
            .route("/assets/{hash}", get(serve_original_asset))
            .with_state(state.clone());
        let listener = bind_browser_listener().await?;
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

    pub(crate) async fn ensure_mounted(
        slot: &mut Option<Self>,
        artifact: &mh_project_store::protocol::BuildArtifactManifest,
        originals_root: Option<&Path>,
    ) -> Result<String> {
        if slot.is_none() {
            *slot = Some(Self::start().await?);
        }
        let server = slot.as_ref().unwrap();
        server.mount_build(
            artifact.build_id.clone(),
            artifact.directory.clone(),
            originals_root.map(Path::to_path_buf),
        );
        Ok(server.base_url().to_owned())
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

pub fn mime_type_for(path: &Path, bytes: &[u8]) -> &'static str {
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("html") => "text/html; charset=utf-8",
        Some("txt") => "text/plain; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("apng") => "image/apng",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("wav") => "audio/wav",
        Some("mp3") => "audio/mpeg",
        Some("ogg") => "audio/ogg",
        Some("aac") => "audio/aac",
        Some("m4a") => "audio/mp4",
        Some("flac") => "audio/flac",
        Some("mp4") => "video/mp4",
        Some("mov") => "video/quicktime",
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_chromium_restricted_ports() {
        for port in [
            0, 80, 443, 1023, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
            6665, 6666, 6667, 6668, 6669, 6697, 10080,
        ] {
            assert!(
                !browser_port_allowed(port),
                "port {port} should be rejected"
            );
        }
        for port in [1024, 3000, 8080, 49152, 65535] {
            assert!(browser_port_allowed(port), "port {port} should be allowed");
        }
    }

    #[tokio::test]
    async fn artifact_server_binds_browser_compatible_port() -> Result<()> {
        let server = ArtifactServer::start().await?;
        let port: u16 = server
            .base_url()
            .rsplit(':')
            .next()
            .unwrap()
            .parse()?;
        assert!(browser_port_allowed(port));
        server.close().await;
        Ok(())
    }
}
