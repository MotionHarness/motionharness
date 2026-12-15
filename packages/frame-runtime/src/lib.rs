pub mod browser;
pub mod cef;
pub mod managed_cef;
pub mod pool;
pub mod server;
pub mod session;

use anyhow::{bail, Context, Result};
use base64::Engine;
use chromiumoxide::{
    cdp::browser_protocol::{
        browser::{Bounds, GetWindowForTargetParams, SetWindowBoundsParams},
        emulation::{SetDeviceMetricsOverrideParams, SetFocusEmulationEnabledParams},
        page::{CaptureScreenshotFormat, CaptureScreenshotParams},
        target::CreateTargetParams,
    },
    Browser, Page,
};
use serde_json::Value;
use std::time::{Duration, Instant};

pub fn page_error(error: chromiumoxide::error::CdpError) -> anyhow::Error {
    let chromiumoxide::error::CdpError::JavascriptException(details) = error else {
        return error.into();
    };
    let description = details
        .exception
        .as_ref()
        .and_then(|exception| exception.description.clone())
        .filter(|text| !text.trim().is_empty())
        .unwrap_or_else(|| details.text.clone());
    anyhow::anyhow!(
        "{}",
        description
            .split("\n    at ")
            .next()
            .unwrap_or_default()
            .trim()
    )
}

const MIN_WINDOW: i64 = 200;

pub async fn viewport(page: &Page, width: i64, height: i64) -> Result<()> {
    page.execute(
        chromiumoxide::cdp::browser_protocol::emulation::ClearDeviceMetricsOverrideParams::default(),
    )
    .await
    .context("Cannot reset browser viewport metrics")?;
    let insets: [i64; 2] = page
        .evaluate("[Math.max(0, outerWidth-innerWidth), Math.max(0, outerHeight-innerHeight)]")
        .await
        .context("Cannot measure browser window insets")?
        .into_value()?;
    let window = page
        .execute(GetWindowForTargetParams::default())
        .await
        .context("Cannot identify browser window")?
        .result
        .window_id;
    page.execute(SetWindowBoundsParams::new(
        window,
        Bounds::builder()
            .width((width + insets[0]).max(MIN_WINDOW))
            .height((height + insets[1]).max(MIN_WINDOW))
            .build(),
    ))
    .await
    .context("Cannot resize browser window")?;
    let mut metrics = SetDeviceMetricsOverrideParams::new(width, height, 1.0, false);
    metrics.screen_width = Some(width);
    metrics.screen_height = Some(height);
    metrics.dont_set_visible_size = Some(false);
    page.execute(metrics)
        .await
        .context("Cannot apply browser viewport metrics")?;
    page.execute(SetFocusEmulationEnabledParams::new(true))
        .await
        .context("Cannot activate browser viewport focus")?;
    Ok(())
}

pub async fn new_render_window(browser: &Browser) -> Result<Page> {
    let mut target = CreateTargetParams::new("about:blank");
    target.new_window = Some(true);
    if cfg!(target_os = "macos") {
        target.background = Some(true);
    }
    Ok(browser.new_page(target).await?)
}

pub fn raster_scale(width: f64, height: f64, logical_width: f64, logical_height: f64) -> f64 {
    (2.0 * (width / logical_width).max(height / logical_height)).clamp(1.0, 4.0)
}

pub fn verify_png_dimensions(png: &[u8], width: u64, height: u64) -> Result<()> {
    if png.len() < 24
        || &png[..8] != b"\x89PNG\r\n\x1a\n"
        || &png[12..16] != b"IHDR"
        || u32::from_be_bytes(png[16..20].try_into().unwrap()) as u64 != width
        || u32::from_be_bytes(png[20..24].try_into().unwrap()) as u64 != height
    {
        bail!("Host screenshot dimensions differ from the export request");
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CaptureFormat {
    #[default]
    Png,
    Jpeg {
        quality: u8,
    },
    Rgba,
}

pub struct CapturedFrame {
    pub png: Vec<u8>,
    pub metrics: Value,
    pub capture_ms: f64,
}

pub struct CapturedBgraFrame {
    pub bgra: Vec<u8>,
    pub metrics: Value,
    pub capture_ms: f64,
}

pub async fn screenshot_png(page: &Page, width: u64, height: u64) -> Result<(Vec<u8>, f64)> {
    let capturing = Instant::now();
    let shot = page
        .execute(
            CaptureScreenshotParams::builder()
                .format(CaptureScreenshotFormat::Png)
                .capture_beyond_viewport(false)
                .from_surface(true)
                .optimize_for_speed(true)
                .build(),
        )
        .await?;
    let png = base64::engine::general_purpose::STANDARD.decode(AsRef::<str>::as_ref(&shot.result.data))?;
    verify_png_dimensions(&png, width, height)?;
    Ok((png, capturing.elapsed().as_secs_f64() * 1000.0))
}

pub async fn screenshot_jpeg(page: &Page, quality: u8) -> Result<(Vec<u8>, f64)> {
    let capturing = Instant::now();
    let shot = page
        .execute(
            CaptureScreenshotParams::builder()
                .format(CaptureScreenshotFormat::Jpeg)
                .quality(i64::from(quality.clamp(1, 100)))
                .capture_beyond_viewport(false)
                .from_surface(true)
                .optimize_for_speed(true)
                .build(),
        )
        .await?;
    let jpeg =
        base64::engine::general_purpose::STANDARD.decode(AsRef::<str>::as_ref(&shot.result.data))?;
    Ok((jpeg, capturing.elapsed().as_secs_f64() * 1000.0))
}

pub async fn screenshot_encoded(
    page: &Page,
    width: u64,
    height: u64,
    format: CaptureFormat,
) -> Result<(Vec<u8>, f64)> {
    match format {
        CaptureFormat::Png => screenshot_png(page, width, height).await,
        CaptureFormat::Jpeg { quality } => screenshot_jpeg(page, quality).await,
        CaptureFormat::Rgba => {
            let (png, capture_ms) = screenshot_png(page, width, height).await?;
            let (rgba, _, _) = cef::decode_png_to_rgba(&png)?;
            Ok((rgba, capture_ms))
        }
    }
}

pub async fn capture_png(page: &Page, time: f64, width: u64, height: u64) -> Result<CapturedFrame> {
    if !time.is_finite() || time < 0.0 {
        bail!("Invalid frame time");
    }
    tokio::time::timeout(Duration::from_secs(20), async {
        #[cfg(not(target_os = "macos"))]
        page.bring_to_front().await?;
        let metrics: Value = page
            .evaluate(format!(
                "(async () => {{ while (!window.__mhExportFrame) await new Promise(resolve => setTimeout(resolve, 10)); return window.__mhExportFrame({time}); }})()"
            ))
            .await
            .map_err(page_error)?
            .into_value()?;
        let (png, capture_ms) = screenshot_png(page, width, height).await?;
        Ok(CapturedFrame {
            png,
            metrics,
            capture_ms,
        })
    })
    .await
    .context("Frame preparation or capture timed out")?
}

pub async fn capture_cef_bgra(
    page: &cef::CefPage,
    time: f64,
    width: u32,
    height: u32,
) -> Result<CapturedBgraFrame> {
    if !time.is_finite() || time < 0.0 {
        bail!("Invalid frame time");
    }
    tokio::time::timeout(Duration::from_secs(20), async {
        let metrics: Value = page
            .evaluate(&format!(
                "(async () => {{ while (!window.__mhExportFrame) await new Promise(resolve => setTimeout(resolve, 10)); return window.__mhExportFrame({time}); }})()"
            ))
            .await?;
        let raw = page.capture_bgra(width, height).await?;
        Ok(CapturedBgraFrame {
            bgra: raw.bgra,
            metrics,
            capture_ms: raw.capture_ms,
        })
    })
    .await
    .context("Frame preparation or capture timed out")?
}
