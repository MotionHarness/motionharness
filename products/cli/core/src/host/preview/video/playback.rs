use crate::host::browser::{self, Chrome};
use anyhow::{bail, Context, Result};
use serde_json::Value;
use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

pub(super) async fn check(file: &Path, duration: f64, h264: bool, project: &Path, cancel: &CancellationToken) -> Result<Value> {
    let deadline = Duration::try_from_secs_f64(duration + 30.0).context("Media duration is too large for playback")?;
    let directory = project.join(".tmp/previews");
    tokio::fs::create_dir_all(&directory).await?;
    let scratch = tempfile::Builder::new().prefix("playback-").tempdir_in(directory)?;
    let url = url::Url::from_file_path(file).map_err(|_| anyhow::anyhow!("Cannot represent media path as a local URL"))?;
    let source = serde_json::to_string(url.as_str())?.replace('<', "\\u003c");
    let html = include_str!("playback.html").replace("__MEDIA_URL__", &source);
    let document = scratch.path().join("playback.html");
    tokio::fs::write(&document, html).await?;
    let url = url::Url::from_file_path(document).map_err(|_| anyhow::anyhow!("Cannot represent playback page as a local URL"))?;
    let engine = browser::Engine::from_env()?;
    let mut chrome = Chrome::launch(scratch.path(), cancel).await?;
    if h264 && engine.allows_media_fallback() && chrome.kind() == browser::BrowserKind::Cef {
        match chrome.supports_h264(cancel).await {
            Ok(true) => {}
            Ok(false) => {
                chrome.close().await?;
                chrome = Chrome::launch_h264(scratch.path(), cancel).await?;
            }
            Err(error) => {
                let _ = chrome.close().await;
                return Err(error);
            }
        }
    }
    let work = async {
        let page = chrome.new_page(url.as_str()).await?;
        page.click_selector("#play").await?;
        loop {
            let receipt = browser::evaluate(&page, "window.playbackReceipt()".into(), cancel, Duration::from_secs(5)).await?;
            if receipt["error"].is_object() {
                bail!("Browser could not play this media (unsupported codec, decoding or playback error). Details: {receipt}");
            }
            if receipt["completed"] == true { return Ok(receipt); }
            tokio::select! {
                _ = cancel.cancelled() => bail!("Media playback check cancelled"),
                _ = tokio::time::sleep(Duration::from_millis(100)) => {},
            }
        }
    };
    let result = tokio::select! {
        result = tokio::time::timeout(deadline, work) => result.unwrap_or_else(|_| Err(anyhow::anyhow!("Media playback did not finish within its duration plus 30 seconds"))),
        _ = cancel.cancelled() => Err(anyhow::anyhow!("Media playback check cancelled")),
    };
    let cleanup = chrome.close().await;
    match result {
        Ok(receipt) => { cleanup.context("Could not close playback browser")?; Ok(receipt) },
        Err(error) => Err(error),
    }
}
