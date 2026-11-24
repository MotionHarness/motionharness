use super::*;
use base64::Engine;
use std::{io::Cursor, time::SystemTime};

fn modified(path: &Path) -> Option<SystemTime> {
    path.metadata().ok()?.modified().ok()
}

fn project_modified(root: &Path) -> Option<SystemTime> {
    ["document.json", ".mh/preview.json"]
        .iter()
        .filter_map(|name| modified(&root.join(name)))
        .max()
}

fn is_current(path: &Path, root: &Path) -> bool {
    modified(path)
        .zip(project_modified(root))
        .is_some_and(|(cached, project)| cached >= project)
}

impl Manager {
    /// Use the saved image for closed projects. Only an already-open session
    /// may render a missing or outdated thumbnail.
    pub(super) async fn recent_preview(
        &self,
        token: &str,
        session: Option<&Arc<Session>>,
    ) -> Option<Vec<u8>> {
        let path = super::super::daemon::directory()
            .ok()?
            .join("recent-previews")
            .join(format!("{token}.png"));
        let cached = tokio::fs::read(&path).await.ok();
        let Some(session) =
            session.filter(|session| session.ready.borrow().as_ref().is_some_and(Result::is_ok))
        else {
            return cached;
        };
        if cached.is_some() && is_current(&path, &session.root) {
            return cached;
        }

        let _capture = self.home.recent_preview_capture.lock().await;
        if is_current(&path, &session.root) {
            if let Ok(bytes) = tokio::fs::read(&path).await {
                return Some(bytes);
            }
        }
        if session.exporting.load(Ordering::SeqCst) {
            return cached;
        }
        let Ok(_activity) = session.activity.enter(false) else {
            return cached;
        };
        let time = session
            .active
            .read()
            .await
            .as_ref()
            .and_then(|active| active.state["document"]["settings"]["duration"].as_f64())
            .unwrap_or_default()
            / 2.0;
        let Ok(frame) = session.capture_preview(&json!({"time":time})).await else {
            return cached;
        };
        // A validated frame remains useful if the project changes during
        // encoding. Date the cache by the capture so the next visit can refresh it.
        let captured_at = SystemTime::now();
        tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
            let png = base64::engine::general_purpose::STANDARD
                .decode(domain::string(&frame["base64"])?)?;
            let image = image::load_from_memory_with_format(&png, image::ImageFormat::Png)?
                .thumbnail(640, 400);
            let mut bytes = Cursor::new(Vec::new());
            image.write_to(&mut bytes, image::ImageFormat::Png)?;
            let bytes = bytes.into_inner();
            if files::atomic_write(&path, &bytes).is_ok() {
                if let Ok(file) = fs::OpenOptions::new().write(true).open(&path) {
                    let _ = file.set_modified(captured_at);
                }
            }
            Ok(bytes)
        })
        .await
        .ok()
        .and_then(Result::ok)
        .or(cached)
    }
}
