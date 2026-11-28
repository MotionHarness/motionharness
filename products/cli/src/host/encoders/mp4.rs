use super::{encoder_listing, ffmpeg, probe_key, process, ProbeKey};
use anyhow::Context;
use std::{path::Path, time::Duration};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

type Cached = Mutex<Option<(ProbeKey, Vec<Mp4Encoder>)>>;
static H264: Cached = Mutex::const_new(None);
static HEVC: Cached = Mutex::const_new(None);

pub(super) async fn forget() {
    *H264.lock().await = None;
    *HEVC.lock().await = None;
}

/// Shared with doctor, which reports this case as a sandbox limit.
pub const SANDBOX_BLOCKED: &str = "inside this agent sandbox, which blocks the system video encoder";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mp4Encoder {
    pub name: String,
    pub software: bool,
}
impl Mp4Encoder {
    pub fn new(name: &str, software: bool) -> Self { Self {name:name.into(), software} }
}

fn candidates(hevc: bool, os: &str, listing: &str) -> Vec<Mp4Encoder> {
    let codec = if hevc { "hevc" } else { "h264" };
    let hardware: &[&str] = match os {
        "macos" => &["videotoolbox"],
        "windows" => &["nvenc", "qsv", "amf", "mf"],
        _ => &["nvenc"],
    };
    let mut options: Vec<_> = hardware.iter().map(|suffix| Mp4Encoder::new(&format!("{codec}_{suffix}"), false)).collect();
    // Bundled GPL builds include libx264 and libx265 as software fallbacks;
    // keep system software encoders and libkvazaar for external FFmpeg builds.
    options.push(Mp4Encoder::new(if hevc { "libx265" } else { "libx264" }, true));
    if os == "macos" { options.push(Mp4Encoder::new(&format!("{codec}_videotoolbox"), true)); }
    if os == "windows" { options.push(Mp4Encoder::new(&format!("{codec}_mf"), true)); }
    if hevc { options.push(Mp4Encoder::new("libkvazaar", true)); }
    options.retain(|candidate| listing.lines().any(|line| line.split_whitespace().nth(1) == Some(candidate.name.as_str())));
    options
}

/// A listed codec is not proof that its device or software implementation works.
/// Keep every successful candidate, so an actual-size/session failure can retry
/// the same snapshot without assuming that libx264/libx265 were distributed.
pub async fn mp4_encoders(hevc: bool, scratch: &Path, cancel: &CancellationToken) -> anyhow::Result<Vec<Mp4Encoder>> {
    let mut cache = (if hevc { &HEVC } else { &H264 }).lock().await;
    let executable = ffmpeg()?;
    let key = probe_key(&executable);
    if let Some((cached_key, encoders)) = cache.as_ref() {
        if *cached_key == key { return Ok(encoders.clone()); }
    }
    let program = executable.to_str().context("Encoder path is not UTF-8")?;
    let label = if hevc { "H.265" } else { "H.264" };
    let listed = match encoder_listing(program, scratch, cancel).await {
        Ok(listed) => listed,
        Err(error) if process::timed_out(&error) => return Err(error.context(format!("FFmpeg did not list its encoders in time while checking {label}; the computer may be busy, try the export again"))),
        Err(error) => return Err(error.context(format!("MP4 export requires FFmpeg with an {label} encoder; check the installation or MH_FFMPEG override"))),
    };
    let mut usable = Vec::new();
    let mut timed_out = false;
    for encoder in candidates(hevc, std::env::consts::OS, &listed) {
        let mut args: Vec<String> = ["-hide_banner","-loglevel","error","-nostdin","-f","lavfi","-i","color=size=640x360:rate=30","-frames:v","1","-an","-pix_fmt","yuv420p"].map(String::from).into();
        args.extend(mp4_options(&encoder, 2_400_000, 30.0, "high"));
        if hevc { args.extend(["-bsf:v","hevc_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1:video_full_range_flag=0"].map(String::from)); }
        args.extend(["-f","null","-"].map(String::from));
        match process::run(program, &args, scratch, None, cancel, Duration::from_secs(10)).await {
            Ok(_) => usable.push(encoder),
            Err(error) => timed_out |= process::timed_out(&error),
        }
        if cancel.is_cancelled() { anyhow::bail!("Export cancelled"); }
    }
    // One working encoder is enough. A hardware encoder may hang on some
    // drivers, so only an empty result caused by a timeout stays unknown.
    if usable.is_empty() && timed_out { return Err(anyhow::Error::new(process::TimedOut).context(format!("FFmpeg did not finish checking its {label} encoders in time; the computer may be busy, try the export again"))); }
    if usable.is_empty() && crate::sandbox::detect().confined == Some(true) {
        anyhow::bail!("FFmpeg has no working {label} encoder {SANDBOX_BLOCKED}; run `mh doctor` to see what to ask the user");
    }
    if usable.is_empty() {
        let hint = if !hevc && cfg!(target_os = "windows") {
            "on Windows N/LTSC or stripped editions install the Windows Media Feature Pack, or set MH_FFMPEG to an external FFmpeg with an H.264 encoder"
        } else {
            "check system media support, the installed MotionHarness build or MH_FFMPEG"
        };
        anyhow::bail!("FFmpeg has no working {label} encoder; {hint}");
    }
    *cache = Some((key, usable.clone()));
    Ok(usable)
}

pub async fn mp4_encoder(hevc: bool, scratch: &Path, cancel: &CancellationToken) -> anyhow::Result<String> {
    Ok(mp4_encoders(hevc, scratch, cancel).await?[0].name.clone())
}

pub fn mp4_options(encoder: &Mp4Encoder, bitrate: u64, fps: f64, quality: &str) -> Vec<String> {
    let mut args = vec!["-c:v".into(), encoder.name.clone(), "-g".into(), ((fps * 2.0).round().max(1.0) as u64).to_string()];
    if matches!(encoder.name.as_str(), "libx264" | "libx265") {
        let hevc = encoder.name == "libx265";
        args.extend(["-preset","fast","-crf",match (quality, hevc) {("balanced",false)=>"24",("master",false)=>"12",(_,false)=>"18",("balanced",true)=>"28",("master",true)=>"16",(_,true)=>"22"}].map(String::from));
    } else {
        args.extend(["-b:v".into(), bitrate.to_string()]);
        if encoder.name.ends_with("_videotoolbox") {
            args.extend(["-allow_sw",if encoder.software {"1"} else {"0"},"-require_sw",if encoder.software {"1"} else {"0"}].map(String::from));
        } else if encoder.name.ends_with("_mf") {
            args.extend(["-hw_encoding",if encoder.software {"0"} else {"1"},"-pix_fmt","nv12"].map(String::from));
        } else if encoder.name.ends_with("_nvenc") { args.extend(["-preset","p5"].map(String::from)); }
        else if encoder.name == "libkvazaar" { args.extend(["-kvazaar-params","preset=fast"].map(String::from)); }
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lgpl_macos_can_retry_software_without_x264() {
        let options = candidates(false, "macos", " V..... h264_videotoolbox Apple\n");
        assert_eq!(options, vec![Mp4Encoder::new("h264_videotoolbox",false),Mp4Encoder::new("h264_videotoolbox",true)]);
        assert!(mp4_options(&options[1],1_000_000,30.0,"high").windows(2).any(|v|v==["-require_sw","1"]));
    }
    #[test]
    fn windows_and_hevc_have_explicit_software_candidates() {
        let options = candidates(true,"windows"," V..... hevc_mf system\n V..... libkvazaar software\n");
        assert_eq!(options,vec![Mp4Encoder::new("hevc_mf",false),Mp4Encoder::new("hevc_mf",true),Mp4Encoder::new("libkvazaar",true)]);
        assert!(mp4_options(&options[1],1_000_000,30.0,"high").windows(2).any(|v|v==["-hw_encoding","0"]));
        assert!(!candidates(false,"windows"," V..... libkvazaar software\n").iter().any(|v|v.name=="libkvazaar"));
    }
}
