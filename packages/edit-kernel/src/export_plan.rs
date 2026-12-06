use super::{number, object, safe_integer};
use anyhow::{bail, Result};
use serde_json::{json, Value};

pub fn plan(settings: &Value, options: &Value) -> Result<Value> {
    if !["width", "height"].iter().all(|key| {
        safe_integer(&settings[*key]) && settings[*key].as_f64().is_some_and(|n| n > 0.0)
    }) || !["fps", "duration"]
        .iter()
        .all(|key| number(&settings[*key]).is_ok_and(|n| n > 0.0))
    {
        bail!("Invalid composition export settings");
    }
    const FIELDS: [&str; 10] = ["format", "width", "height", "fps", "start", "duration", "quality", "codec", "alpha", "motionBlur"];
    let unknown = object(options)?.keys().filter(|key| !FIELDS.contains(&key.as_str())).collect::<Vec<_>>();
    if !unknown.is_empty() {
        let hint = if unknown.iter().any(|key| key.as_str() == "request") {
            " Pass export options directly, without a request wrapper, for example: {\"format\":\"mp4\",\"fps\":30,\"quality\":\"high\"}."
        } else { "" };
        bail!("Unknown export option(s): {}. Allowed options: {}.{hint}", serde_json::to_string(&unknown)?, FIELDS.join(", "));
    }
    let provided = |key: &str| options.get(key).filter(|value| !value.is_null());
    if let Some(blur) = provided("motionBlur") {
        if !blur.as_object().is_some_and(|fields| fields.len() == 2 && fields.keys().all(|key| ["shutterAngle", "samples"].contains(&key.as_str())))
            || !number(&blur["shutterAngle"]).is_ok_and(|angle| angle > 0.0 && angle <= 360.0)
            || !safe_integer(&blur["samples"]) || !number(&blur["samples"]).is_ok_and(|samples| (2.0..=32.0).contains(&samples)) {
            bail!("motionBlur requires shutterAngle > 0 and <= 360 degrees and integer samples from 2 to 32; omit motionBlur to disable it");
        }
    }
    let start = provided("start").map(number).transpose()?.unwrap_or(0.0);
    let format = options["format"].as_str().unwrap_or("");
    if !["png", "mp4", "mov", "gif", "webp", "apng", "png-sequence", "wav"].contains(&format) { bail!("Unsupported export format"); }
    let animated = matches!(format, "gif" | "webp" | "apng" | "png-sequence");
    let fps = provided("fps").map(number).transpose()?.unwrap_or_else(|| {
        let fps = settings["fps"].as_f64().unwrap(); if format == "gif" { fps.min(20.0) } else { fps }
    });
    let codec = provided("codec").and_then(Value::as_str).unwrap_or(if format == "mov" { "prores-4444" } else { "h264" });
    let preserves_alpha = animated || format == "png" || format == "mov" && matches!(codec, "prores-4444" | "prores-4444-xq");
    let alpha = provided("alpha").and_then(Value::as_str).unwrap_or(if preserves_alpha && format != "png" { "straight" } else { "none" });
    // Name the container or codec that the request actually needs.
    if format == "mp4" && codec.starts_with("prores") { bail!("ProRes needs a .mov output; MP4 uses h264 or hevc"); }
    if format == "mov" && matches!(codec, "h264" | "hevc") { bail!("{codec} needs an .mp4 output; MOV uses ProRes (prores-4444, prores-4444-xq, prores-422 or prores-422-hq)"); }
    if alpha == "straight" && format == "mp4" { bail!("MP4 has no alpha channel; for transparency use a .zip PNG sequence, .webp, .apng or .mov with prores-4444"); }
    if alpha == "straight" && format == "mov" && matches!(codec, "prores-422" | "prores-422-hq") { bail!("{codec} has no alpha channel; use prores-4444 or prores-4444-xq for transparency"); }
    if provided("codec").is_some_and(|v| !v.is_string()) || provided("alpha").is_some_and(|v| !v.is_string())
        || !["none", "straight"].contains(&alpha) || alpha == "straight" && !preserves_alpha
        || match format {
            "mov" => !["prores-4444", "prores-4444-xq", "prores-422", "prores-422-hq"].contains(&codec),
            "mp4" => !["h264","hevc"].contains(&codec),
            "png" => codec != "h264",
            _ => provided("codec").is_some(),
        } { bail!("Unsupported export codec or alpha combination"); }
    if format == "wav" && provided("motionBlur").is_some() { bail!("WAV contains audio only; omit motionBlur"); }
    if format == "gif" && !(100.0/65535.0..=100.0).contains(&fps) { bail!("GIF frame delays must be between 1 and 65535 centiseconds"); }
    if format == "apng" && !(1.0/65535.0..=65535.0).contains(&fps) { bail!("Frame rate cannot be represented in APNG"); }
    if format == "webp" && !(1000.0/16777215.0..=1000.0).contains(&fps) { bail!("Frame rate cannot be represented in animated WebP"); }
    let width = provided("width").unwrap_or(&settings["width"]);
    let height = provided("height").unwrap_or(&settings["height"]);
    let duration = provided("duration")
        .map(number)
        .transpose()?
        .unwrap_or(if format == "png" {
            1.0 / fps
        } else {
            number(&settings["duration"])? - start
        });
    let quality = provided("quality")
        .and_then(Value::as_str)
        .unwrap_or("high");
    if !safe_integer(width)
        || !safe_integer(height)
        || number(width)? <= 0.0
        || number(height)? <= 0.0
        || fps <= 0.0
        || start < 0.0
        || start > number(&settings["duration"])?
        || !duration.is_finite()
        || duration <= 0.0
        || format != "png" && start + duration > number(&settings["duration"])? + 1e-8
        || !["balanced", "high", "master"].contains(&quality)
    {
        bail!("Invalid export dimensions, sampling or time range");
    }
    if provided("quality").is_some_and(|value| !value.is_string()) {
        bail!("Invalid export dimensions, sampling or time range");
    }
    if format == "webp" && (number(width)? > 16383.0 || number(height)? > 16383.0) { bail!("WebP dimensions cannot exceed 16383 pixels"); }
    let sample_count = (format == "wav").then(|| (duration * 48000.0).round().max(1.0));
    if sample_count.is_some_and(|n| n > ((u32::MAX - 36) / 6) as f64) { bail!("WAV exceeds the 4 GiB RIFF limit; shorten the selected range"); }
    let frame_duration = if matches!(format,"png"|"wav") { 0.0 } else { 1.0 / fps };
    let frames = match format { "png" => 1.0, "wav" => 0.0, _ => (duration / frame_duration - 1e-8).ceil().max(1.0) };
    if format == "apng" && frames > u32::MAX as f64 { bail!("APNG frame count is too large"); }
    let encoded = sample_count.map_or(frame_duration * frames, |n| n/48000.0);
    if !frame_duration.is_finite()
        || !frames.is_finite()
        || frames > 9_007_199_254_740_991.0
        || !encoded.is_finite()
    {
        bail!("Export frame range exceeds numerical precision");
    }
    let bitrate = if format != "mp4" {
        None
    } else {
        let factor = match quality {
            "balanced" => 0.12,
            "master" => 0.32,
            _ => 0.2,
        };
        Some(
            (number(width)? * number(height)? * fps * factor + 0.5)
                .floor()
                .clamp(2_400_000.0, 60_000_000.0),
        )
    };
    // ProRes has no target bitrate; Apple's typical 1080p rates per pixel and
    // frame, with headroom for 16-bit alpha (one real 4444 alpha export: 1.74x).
    let prores = (format == "mov").then(|| {
        let bits = match codec { "prores-422" => 2.4, "prores-422-hq" => 3.6, "prores-4444-xq" => 8.1, _ => 5.4 };
        let alpha_factor = if alpha == "straight" { 1.75 } else { 1.0 };
        number(width).and_then(|w| number(height).map(|h| (w * h * frames * bits * alpha_factor / 8.0).ceil()))
    }).transpose()?;
    let estimated = sample_count.map(|n| 44.0+n*6.0).or_else(|| bitrate.map(|bitrate| (bitrate * encoded / 8.0).ceil())).or(prores);
    if estimated.is_some_and(|size| !size.is_finite()) {
        bail!("Export estimate exceeds numerical range");
    }
    let note = if prores.is_some() { "ProRes size from typical data rates; detailed content and transparency vary widely. Frame count rounds up to complete samples." }
        else { "Target bitrate and approximate video payload only; actual encoded bytes may differ. Frame count rounds up to complete samples." };
    let mut result = json!({"request":{"format":format,"width":width,"height":height,"fps":fps,"start":start,"duration":duration,"quality":quality},"frameCount":frames,"frameDuration":frame_duration,"encodedDuration":encoded,"lastSampleTime":start+(frames-1.0)*frame_duration,"targetBitrate":bitrate,"estimatedBytes":estimated,"estimateNote":note});
    if format == "mov" || provided("codec").is_some() { result["request"]["codec"] = json!(codec); }
    if let Some(n) = sample_count { result["sampleCount"] = json!(n); result["estimateNote"] = json!("48 kHz stereo 24-bit PCM: duration is rounded to an audio sample; size includes the WAV header."); result["lastSampleTime"] = json!(start + (n-1.0)/48000.0); }
    if animated || format == "mov" || provided("alpha").is_some() { result["request"]["alpha"] = json!(alpha); }
    if let Some(blur) = provided("motionBlur") {
        if frames * number(&blur["samples"])? > 9_007_199_254_740_991.0 { bail!("Export sample range exceeds numerical precision"); }
        result["request"]["motionBlur"] = blur.clone();
    }
    super::normalize_numbers(&mut result);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn motion_blur_is_optional_and_does_not_change_output_sampling() {
        let settings = json!({"width":64,"height":48,"fps":30,"duration":3});
        let plain = plan(&settings, &json!({"format":"mp4","fps":30000.0/1001.0,"duration":0.1001})).unwrap();
        let mut options = plain["request"].clone();
        options["motionBlur"] = json!({"shutterAngle":180,"samples":8});
        let blurred = plan(&settings, &options).unwrap();
        for key in ["frameCount","encodedDuration","lastSampleTime","targetBitrate"] { assert_eq!(plain[key],blurred[key]); }
        assert!(plain["request"].get("motionBlur").is_none());
        for invalid in [json!(true),json!({}),json!({"shutterAngle":0,"samples":8}),json!({"shutterAngle":361,"samples":8}),json!({"shutterAngle":180,"samples":1}),json!({"shutterAngle":180,"samples":33}),json!({"shutterAngle":180,"samples":2.5}),json!({"shutterAngle":180,"samples":8,"typo":1})] {
            assert!(plan(&settings, &json!({"format":"png","motionBlur":invalid})).unwrap_err().to_string().contains("motionBlur"));
        }
    }

    #[test]
    fn prores_preserves_sampling_and_has_explicit_codec_and_alpha() {
        let settings = json!({"width":64,"height":48,"fps":30,"duration":3});
        let value = plan(&settings, &json!({"format":"mov","codec":"prores-4444-xq","fps":30000.0/1001.0,"duration":1.001})).unwrap();
        assert_eq!(value["frameCount"], 30);
        assert_eq!(value["request"]["alpha"], "straight");
        assert!(value["targetBitrate"].is_null());
        // 64x48 pixels x 30 frames x 8.1 bits x 1.75 for alpha / 8.
        assert_eq!(value["estimatedBytes"], 163296);
        let opaque = plan(&settings, &json!({"format":"mov","codec":"prores-422-hq","alpha":"none"})).unwrap();
        assert_eq!(opaque["estimatedBytes"], (64.0_f64 * 48.0 * 90.0 * 3.6 / 8.0).ceil() as u64);
        for invalid in [json!({"format":"mp4","alpha":"straight"}),json!({"format":"mp4","codec":"prores-4444"}),json!({"format":"mov","codec":"h264"}),json!({"format":"mov","start":2,"duration":2})] {
            assert!(plan(&settings, &invalid).is_err());
        }
    }

    #[test]
    fn container_mismatches_name_the_required_output() {
        let settings = json!({"width":64,"height":48,"fps":30,"duration":3});
        let message = |options: Value| plan(&settings, &options).unwrap_err().to_string();
        assert!(message(json!({"format":"mp4","codec":"prores-4444","alpha":"straight"})).contains("ProRes needs a .mov output"));
        assert!(message(json!({"format":"mov","codec":"hevc"})).contains("needs an .mp4 output"));
        assert!(message(json!({"format":"mp4","alpha":"straight"})).contains("MP4 has no alpha channel"));
        assert!(message(json!({"format":"mov","codec":"prores-422","alpha":"straight"})).contains("prores-422 has no alpha channel"));
        assert_eq!(message(json!({"format":"mov","codec":"prores-9999"})), "Unsupported export codec or alpha combination");
    }

    #[test]
    fn plans_playable_ranges_and_bitrate_targets() {
        let settings = json!({"width":1920,"height":1080,"fps":30,"duration":3});
        let options = json!({"format":"mp4","start":1});
        assert_eq!(plan(&settings, &options).unwrap()["request"]["duration"], 2);
        let fractional = plan(&settings, &json!({"format":"mp4","start":1,"duration":1.1,"fps":2})).unwrap();
        assert_eq!((fractional["frameCount"].as_u64(), fractional["encodedDuration"].as_f64(), fractional["lastSampleTime"].as_f64()), (Some(3),Some(1.5),Some(2.0)));
        let still = plan(&settings, &json!({"format":"png","start":3})).unwrap();
        assert_eq!((still["frameCount"].as_u64(),still["lastSampleTime"].as_f64()), (Some(1),Some(3.0)));
        for (quality, bitrate) in [("balanced",7464960),("high",12441600),("master",19906560)] {
            let value = plan(&settings, &json!({"format":"mp4","quality":quality})).unwrap();
            assert_eq!(value["targetBitrate"],bitrate);
            assert_eq!(value["estimatedBytes"],bitrate*3/8);
        }
    }

    #[test]
    fn plans_animation_and_audio_using_their_native_sample_units() {
        let settings = json!({"width":320,"height":180,"fps":30,"duration":3});
        let wav = plan(&settings,&json!({"format":"wav","duration":0.12345,"fps":3})).unwrap();
        assert_eq!(wav["frameCount"],0);
        assert_eq!(wav["sampleCount"],5926);
        assert_eq!(wav["estimatedBytes"],44+6*5926);
        assert_eq!(wav["encodedDuration"].as_f64(),Some(5926.0/48000.0));
        for format in ["webp","apng","png-sequence"] {
            let value = plan(&settings,&json!({"format":format,"duration":0.3,"fps":10})).unwrap();
            assert_eq!(value["frameCount"],3);
            assert_eq!(value["request"]["alpha"],"straight");
        }
        assert_eq!(plan(&settings,&json!({"format":"gif"})).unwrap()["request"]["fps"],20);
        assert_eq!(plan(&settings,&json!({"format":"mov","codec":"prores-422-hq"})).unwrap()["request"]["alpha"],"none");
        assert_eq!(plan(&settings,&json!({"format":"mp4","codec":"hevc"})).unwrap()["request"]["codec"],"hevc");
        for options in [json!({"format":"mov","codec":"prores-422","alpha":"straight"}),json!({"format":"gif","fps":120}),json!({"format":"webp","width":16384}),json!({"format":"wav","motionBlur":{"shutterAngle":180,"samples":4}})] {
            assert!(plan(&settings,&options).is_err());
        }
    }

    #[test]
    fn rejects_wrapped_options_and_accepts_the_flat_payload() {
        let settings = json!({"width":1920,"height":1080,"fps":30,"duration":32});
        let options = json!({"format":"mp4","fps":30,"quality":"high"});
        let error = plan(&settings, &json!({"request":options})).unwrap_err().to_string();
        assert!(error.contains("\"request\""));
        assert!(error.contains("without a request wrapper"));
        assert_eq!(plan(&settings, &options).unwrap()["frameCount"], 960);
        let error = plan(&settings, &json!({"format":"mp4","fpps":30})).unwrap_err().to_string();
        assert!(error.contains("\"fpps\""));
        assert!(!error.contains("request wrapper"));
        for options in [
            json!({"format":"mp4","fps":0}), json!({"format":"mp4","fps":1e30}),
            json!({"format":"mp4","fps":f64::from_bits(1)}), json!({"format":"mp4","start":31,"duration":2}),
            json!({"format":"png","width":1.5}), json!({"format":"png","start":33}),
            json!({"format":"png","quality":"unknown"}),
        ] {
            assert!(plan(&settings, &options).is_err());
        }
    }
}
