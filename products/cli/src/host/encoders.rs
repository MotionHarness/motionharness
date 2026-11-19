//! Native codec discovery is independent of optional editor bridges.
use super::process;
use serde_json::{json, Value};
use std::{ffi::OsString, path::Path, time::Duration};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

pub fn ffmpeg() -> anyhow::Result<OsString> {
    crate::media_tools::executable("ffmpeg")
}

/// One FFmpeg build. Conclusive probe results stay valid until the executable
/// changes or an encoder fails at run time (`forget_probes`); probing every
/// export cost several FFmpeg launches, slow on Windows Media Foundation.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct ProbeKey(OsString, Option<(u64, Option<std::time::SystemTime>)>);
pub(super) fn probe_key(program: &OsString) -> ProbeKey {
    let metadata = std::fs::metadata(program).ok();
    ProbeKey(program.clone(), metadata.map(|metadata| (metadata.len(), metadata.modified().ok())))
}

static LISTING: Mutex<Option<(ProbeKey, std::sync::Arc<str>)>> = Mutex::const_new(None);
static PRORES: Mutex<Option<(ProbeKey, Value)>> = Mutex::const_new(None);
static CAPABILITIES: Mutex<Option<(ProbeKey, Value)>> = Mutex::const_new(None);

/// Re-probe on the next request, e.g. after an encoder failed during an export.
pub async fn forget_probes() {
    *LISTING.lock().await = None;
    *PRORES.lock().await = None;
    *CAPABILITIES.lock().await = None;
    mp4::forget().await;
}

// Both MP4 probes use the same FFmpeg installation. Share the listing (also
// across concurrent requests); still test the actual hardware for each codec.
async fn encoder_listing(program: &str, scratch: &Path, cancel: &CancellationToken) -> anyhow::Result<std::sync::Arc<str>> {
    let mut cached = LISTING.lock().await;
    let key = probe_key(&program.into());
    if let Some((cached_key, list)) = cached.as_ref() {
        if *cached_key == key { return Ok(list.clone()); }
    }
    let bytes = process::run(program, &["-hide_banner".into(), "-encoders".into()], scratch, None, cancel, PROBE_TIMEOUT).await?;
    let list: std::sync::Arc<str> = String::from_utf8_lossy(&bytes).as_ref().into();
    *cached = Some((key, list.clone()));
    Ok(list)
}

pub(super) mod mp4;
pub use mp4::{mp4_encoder, mp4_encoders, mp4_options, Mp4Encoder};

// Probes normally finish in about 100 ms. The margin covers a busy host,
// where a slow answer must not be mistaken for an unsupported format.
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);

/// `Err` means the probe was inconclusive (the subprocess timed out).
type Probe = Result<bool, process::TimedOut>;
fn conclusive(result: anyhow::Result<bool>) -> Probe {
    match result { Err(error) if process::timed_out(&error) => Err(process::TimedOut), result => Ok(result.unwrap_or(false)) }
}

pub fn image_encoder_options(format: &str) -> Vec<String> {
    // One palette per frame keeps the filter streaming. A whole-clip split
    // + palettegen would hold the other branch until the last frame arrives.
    if format == "gif" {
        ["-filter_complex","[0:v]format=rgba,split[a][b];[a]palettegen=stats_mode=single:reserve_transparent=1[p];[b][p]paletteuse=new=1:dither=bayer:alpha_threshold=128[out]","-map","[out]","-an","-c:v","gif","-loop","0","-f","gif"].map(String::from).into()
    } else {
        [
            "-map",
            "0:v:0",
            "-an",
            "-c:v",
            "libwebp_anim",
            "-lossless",
            "1",
            "-pix_fmt",
            "bgra",
            "-loop",
            "0",
            "-f",
            "webp",
        ]
        .map(String::from)
        .into()
    }
}

async fn probe_422(program: &str, encoder: &str, profile: &str, scratch: &Path) -> Probe {
    let native = encoder == "prores_videotoolbox";
    let mut args: Vec<String> = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-f",
        "lavfi",
        "-i",
        "color=size=96x64:rate=10",
        "-frames:v",
        "1",
        "-an",
        "-pix_fmt",
        if native { "p210le" } else { "yuv422p10le" },
        "-c:v",
        encoder,
        "-profile:v",
        profile,
    ]
    .map(String::from)
    .into();
    if native {
        args.extend(["-allow_sw", "1"].map(String::from));
    }
    args.extend(
        ["-bsf:v", "prores_metadata=color_primaries=bt709:color_trc=bt709:colorspace=bt709", "-f", "null", "-"]
            .map(String::from),
    );
    conclusive(process::run(program, &args, scratch, None, &CancellationToken::new(), PROBE_TIMEOUT).await.map(|_| true))
}

pub async fn probe_animation(format: &str, scratch: &Path) -> Probe {
    let Ok(exec) = ffmpeg() else { return Ok(false) };
    let Some(program) = exec.to_str() else {
        return Ok(false);
    };
    let mut args: Vec<String> = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=32x32:rate=10:duration=0.2",
    ]
    .map(String::from)
    .into();
    args.extend(image_encoder_options(format));
    args.push("pipe:1".into());
    conclusive(process::run(program, &args, scratch, None, &CancellationToken::new(), PROBE_TIMEOUT).await.map(
        |bytes| {
            if format == "gif" {
                bytes.starts_with(b"GIF")
            } else {
                bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
            }
        },
    ))
}

pub async fn capabilities(scratch: &Path) -> Value {
    probe_capabilities(scratch).await.0
}

fn encoder_unavailable(error: &anyhow::Error) -> Value {
    json!({"proRes":false,"proRes422":false,"hevc":false,"motionBlur":true,"formats":["png","apng","png-sequence","wav"],"issue":{"code":"encoder-unavailable","message":format!("{error:#}")}})
}

/// The returned flag is true when a probe timed out. Such a result is not
/// cached, and its missing formats are unknown rather than unsupported.
pub async fn probe_capabilities(scratch: &Path) -> (Value, bool) {
    let mut cache = CAPABILITIES.lock().await;
    let executable = match ffmpeg() {
        Ok(program) => program,
        Err(error) => return (encoder_unavailable(&error), false),
    };
    let key = probe_key(&executable);
    if let Some((cached_key, value)) = cache.as_ref() {
        if *cached_key == key {
            return (value.clone(), false);
        }
    }
    let (mut value, mut inconclusive) = probe_prores(scratch).await;
    let cancel = CancellationToken::new();
    let (avc, hevc, gif, webp) = tokio::join!(
        mp4_encoder(false, scratch, &cancel),
        mp4_encoder(true, scratch, &cancel),
        probe_animation("gif", scratch),
        probe_animation("webp", scratch)
    );
    inconclusive |= [&avc, &hevc].iter().any(|result| result.as_ref().is_err_and(process::timed_out)) || gif.is_err() || webp.is_err();
    let (gif, webp) = (gif.unwrap_or(false), webp.unwrap_or(false));
    value["hevc"] = json!(hevc.is_ok());
    let mut formats = vec!["png", "apng", "png-sequence", "wav"];
    if gif {
        formats.push("gif");
    }
    if webp {
        formats.push("webp");
    }
    if avc.is_ok() || hevc.is_ok() {
        formats.push("mp4");
    }
    if value["proRes"] == true || value["proRes422"] == true {
        formats.push("mov");
    }
    if value["proRes422"] == true {
        value["codecs"].as_array_mut().unwrap().extend([json!("prores-422"), json!("prores-422-hq")]);
    }
    value["formats"] = json!(formats);
    match avc {
        Ok(encoder) => {
            value["mp4"] = json!(true);
            value["mp4Encoder"] = json!(encoder);
        }
        Err(error) => {
            value["mp4"] = json!(false);
            value["mp4Issue"] = json!(format!("{error:#}"));
        }
    }
    if !inconclusive { *cache = Some((key, value.clone())); }
    (value, inconclusive)
}

/// ProRes support only: what a `.mov` export needs. `true` again means the
/// probe timed out, and that result is not cached.
pub async fn probe_prores(scratch: &Path) -> (Value, bool) {
    let mut cache = PRORES.lock().await;
    let executable = match ffmpeg() {
        Ok(program) => program,
        Err(error) => return (encoder_unavailable(&error), false),
    };
    let key = probe_key(&executable);
    if let Some((cached_key, value)) = cache.as_ref() {
        if *cached_key == key {
            return (value.clone(), false);
        }
    }
    let mut inconclusive = false;
    let probe = async {
        let program = executable.to_str().ok_or_else(|| anyhow::anyhow!("Encoder path is not UTF-8"))?;
        let cancel = CancellationToken::new();
        let version =
            process::run(program, &["-version".into()], scratch, None, &cancel, PROBE_TIMEOUT).await?;
        let version = String::from_utf8_lossy(&version);
        let major =
            version.split_whitespace().nth(2).and_then(|v| v.split('.').next()).and_then(|v| v.parse::<u32>().ok());
        // Older encoders can preserve alpha in FFmpeg's own decoder while
        // Apple/Resolve treat it as opaque. FFmpeg 7 includes the upstream
        // ProRes bitstream and VideoToolbox sample-depth corrections.
        if major.is_none_or(|version| version < 7) {
            anyhow::bail!("ProRes requires FFmpeg 7 or newer");
        }
        let name = if cfg!(target_os = "macos") { "prores_videotoolbox" } else { "prores_ks" };
        let encoder = process::run(
            program,
            &["-hide_banner".into(), "-h".into(), format!("encoder={name}")],
            scratch,
            None,
            &cancel,
            PROBE_TIMEOUT,
        )
        .await?;
        let encoder = String::from_utf8_lossy(&encoder);
        let alpha = if cfg!(target_os = "macos") {
            encoder.contains("ayuv64le") && encoder.contains("p410le") && encoder.contains("4444")
        } else {
            encoder.contains("yuva444p10le") && encoder.contains("4444xq")
        };
        let metadata = process::run(
            program,
            &["-hide_banner".into(), "-h".into(), "bsf=prores_metadata".into()],
            scratch,
            None,
            &cancel,
            PROBE_TIMEOUT,
        )
        .await?;
        if !String::from_utf8_lossy(&metadata).contains("color_trc") {
            anyhow::bail!("FFmpeg does not support ProRes color metadata");
        }
        let supports_422 = encoder.contains(if cfg!(target_os = "macos") { "p210le" } else { "yuv422p10le" })
            && encoder.contains("hq");
        let supports_422 = if supports_422 {
            let (standard, hq) =
                tokio::join!(probe_422(program, name, "standard", scratch), probe_422(program, name, "hq", scratch));
            standard.and_then(|standard| Ok(standard && hq?))
        } else {
            Ok(false)
        };
        if !alpha && !supports_422.as_ref().is_ok_and(|supported| *supported) {
            supports_422?;
            anyhow::bail!("FFmpeg has no supported ProRes profile");
        }
        anyhow::Ok((name, alpha, supports_422))
    }
    .await;
    let value = match probe {
        Ok((name, alpha, supports_422)) => {
            inconclusive |= supports_422.is_err();
            let supports_422 = supports_422.unwrap_or(false);
            json!({"proRes":alpha,"proRes422":supports_422,"motionBlur":true,"encoder":name,"codecs":if alpha {vec!["prores-4444","prores-4444-xq"]}else{vec![]},"alpha":if alpha {vec!["none","straight"]}else{vec!["none"]},"sourcePrecision":"rgba8","color":"rec709"})
        }
        Err(error) => {
            inconclusive |= process::timed_out(&error);
            json!({"proRes":false,"motionBlur":true,"issue":{"code":"encoder-unavailable","message":"ProRes 需要 FFmpeg 7 或更新版；macOS 使用原生 VideoToolbox 编码器。检查 MotionHarness 安装或 MH_FFMPEG 覆盖配置后重启本机宿主。","diagnostic":format!("{error:#}")}})
        }
    };
    if !inconclusive { *cache = Some((key, value.clone())); }
    (value, inconclusive)
}
