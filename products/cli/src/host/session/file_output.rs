//! Native lossless image writers, PCM mix output and WebP loop timing.
//! The APNG/ZIP writers consume one ordered frame at a time.
use anyhow::{bail, Context, Result};
use image::RgbaImage;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{BufWriter, Cursor, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

pub(super) enum ImageOutput {
    Apng { writer: png::Writer<BufWriter<File>>, delay: Delay },
    Sequence { writer: ZipWriter<File>, digits: usize },
}

impl ImageOutput {
    pub(super) fn new(path: &Path, request: &Value, count: u64) -> Result<Option<Self>> {
        match request["format"].as_str() {
            Some("apng") => {
                let (w, h) = (
                    request["width"].as_u64().context("Missing width")?.try_into()?,
                    request["height"].as_u64().context("Missing height")?.try_into()?,
                );
                let mut enc = png::Encoder::new(BufWriter::new(File::create(path)?), w, h);
                enc.set_color(png::ColorType::Rgba);
                enc.set_depth(png::BitDepth::Eight);
                enc.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
                enc.set_compression(png::Compression::Fast);
                enc.set_animated(count.try_into()?, 0)?;
                enc.validate_sequence(true);
                // Replace the entire canvas, including pixels that disappear.
                enc.set_blend_op(png::BlendOp::Source)?;
                enc.set_dispose_op(png::DisposeOp::None)?;
                Ok(Some(Self::Apng {
                    writer: enc.write_header()?,
                    delay: Delay::new(request["fps"].as_f64().context("Missing FPS")?),
                }))
            }
            Some("png-sequence") => {
                let mut writer = ZipWriter::new(File::create(path)?);
                let digits = count.to_string().len().max(6);
                writer.start_file(
                    "manifest.json",
                    SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
                )?;
                serde_json::to_writer(
                    &mut writer,
                    &json!({"version":1,"frameCount":count,"firstFrame":1,"filename":format!("frame-%0{digits}d.png"),
                    "fps":request["fps"],"width":request["width"],"height":request["height"],"start":request["start"],"duration":request["duration"]}),
                )?;
                Ok(Some(Self::Sequence { writer, digits }))
            }
            _ => Ok(None),
        }
    }

    pub(super) fn push(&mut self, index: u64, png_bytes: Vec<u8>, pixels: Option<RgbaImage>) -> Result<()> {
        match self {
            Self::Apng { writer, delay } => {
                let rgba = match pixels {
                    Some(image) => image,
                    None => image::load_from_memory_with_format(&png_bytes, image::ImageFormat::Png)?.into_rgba8(),
                };
                let (n, d) = delay.at(index);
                writer.set_frame_delay(n, d)?;
                writer.write_image_data(rgba.as_raw())?;
            }
            Self::Sequence { writer, digits } => {
                let filename = format!("frame-{:0width$}.png", index + 1, width = *digits);
                // PNG is already compressed; store the original CDP bytes unchanged.
                writer
                    .start_file(filename, SimpleFileOptions::default().compression_method(CompressionMethod::Stored))?;
                if let Some(image) = pixels {
                    let mut encoded = Cursor::new(Vec::new());
                    image.write_to(&mut encoded, image::ImageFormat::Png)?;
                    writer.write_all(encoded.get_ref())?;
                } else {
                    writer.write_all(&png_bytes)?;
                }
            }
        }
        Ok(())
    }
    pub(super) fn finish(self) -> Result<()> {
        match self {
            Self::Apng { writer, .. } => writer.finish()?,
            Self::Sequence { writer, .. } => {
                writer.finish()?.sync_all()?;
            }
        }
        Ok(())
    }
}

// APNG delays are two u16s. Prefer an exact rational (e.g. 1001/30000);
// otherwise round *boundaries*, not each delay, so errors don't accumulate.
pub(super) enum Delay {
    Exact(u16, u16),
    Rounded { fps: f64, den: u16 },
}
impl Delay {
    fn new(fps: f64) -> Self {
        for den in 1..=u16::MAX {
            let n = f64::from(den) / fps;
            if n.round() > f64::from(u16::MAX) {
                break;
            }
            if n.round() >= 1.0 && (n - n.round()).abs() < 1e-10 {
                return Self::Exact(n.round() as u16, den);
            }
        }
        Self::Rounded { fps, den: (65535.0 * fps).floor().clamp(1.0, 65535.0) as u16 }
    }
    fn at(&self, index: u64) -> (u16, u16) {
        match *self {
            Self::Exact(n, d) => (n, d),
            Self::Rounded { fps, den } => {
                let ticks = f64::from(den) / fps;
                let start = (index as f64 * ticks).round();
                let end = ((index + 1) as f64 * ticks).round();
                ((end - start).clamp(1.0, 65535.0) as u16, den)
            }
        }
    }
}

/// libwebp_anim optimizes an entirely static selection into a still, dropping
/// its duration and loop. Wrap the existing bitstream in an animated container.
/// For moving clips, adjust only the last frame delay to the rounded end time.
pub(super) fn finish_webp(path: &Path, width: u32, height: u32, count: u64, fps: f64) -> Result<()> {
    use std::io::{Read, Seek, SeekFrom};
    let mut src = File::open(path)?;
    let mut head = [0u8; 21];
    src.read_exact(&mut head)?;
    if &head[..4] != b"RIFF" || &head[8..12] != b"WEBP" {
        bail!("Invalid WebP encoder output");
    }
    let mut millis = (count as f64 * 1000.0 / fps).round().max(1.0) as u64;
    if &head[12..16] == b"VP8X" && head[20] & 2 != 0 {
        // FFmpeg may round the last duration separately instead of rounding
        // the endpoint (12 fps for 1 s can otherwise become 999 ms).
        let (mut pos, mut sum, mut last) = (12u64, 0u64, None);
        let length = src.metadata()?.len();
        while pos + 8 <= length {
            src.seek(SeekFrom::Start(pos))?;
            let mut h = [0u8; 8];
            src.read_exact(&mut h)?;
            let size = u64::from(u32::from_le_bytes(h[4..].try_into()?));
            if pos + 8 + size + size % 2 > length {
                bail!("Incomplete WebP animation");
            }
            if &h[..4] == b"ANMF" {
                if size < 16 {
                    bail!("Invalid WebP animation frame");
                }
                let offset = pos + 8 + 12;
                src.seek(SeekFrom::Start(offset))?;
                let mut d = [0u8; 4];
                src.read_exact(&mut d[..3])?;
                let ms = u64::from(u32::from_le_bytes(d));
                last = Some((offset, sum));
                sum += ms;
            }
            pos += 8 + size + size % 2;
        }
        if sum != millis {
            let (offset, before) = last.context("Animated WebP has no frames")?;
            let ms = millis
                .checked_sub(before)
                .filter(|v| (1..=0xff_ffff).contains(v))
                .context("Final WebP frame duration is outside the format range")?;
            drop(src);
            let mut out = File::options().write(true).open(path)?;
            out.seek(SeekFrom::Start(offset))?;
            out.write_all(&(ms as u32).to_le_bytes()[..3])?;
        }
        return Ok(());
    }
    let mut pos = 12u64;
    let length = src.metadata()?.len();
    let mut still = None;
    let mut ancillary = Vec::new();
    let mut flags = 2u8;
    while pos + 8 <= length {
        src.seek(SeekFrom::Start(pos))?;
        let mut h = [0u8; 8];
        src.read_exact(&mut h)?;
        let size = u64::from(u32::from_le_bytes(h[4..].try_into()?));
        let total = 8 + size + size % 2;
        if pos + total > length {
            bail!("Incomplete WebP chunk");
        }
        match &h[..4] {
            b"VP8L" => {
                let mut header = [0u8; 5];
                src.read_exact(&mut header)?;
                if header[0] != 0x2f {
                    bail!("Invalid lossless WebP frame");
                }
                if header[4] & 0x10 != 0 {
                    flags |= 0x10;
                }
                still = Some((pos, total));
            }
            b"ICCP" | b"EXIF" | b"XMP " => {
                flags |= match &h[..4] {
                    b"ICCP" => 0x20,
                    b"EXIF" => 0x08,
                    _ => 0x04,
                };
                ancillary.push((h[0] == b'I', pos, total));
            }
            _ => {}
        }
        pos += total;
    }
    let (offset, payload) = still.context("Expected a lossless WebP frame")?;
    let parts = millis.div_ceil(0x00ff_ffff);
    let riff = 4u128
        + 18
        + 14
        + u128::from(ancillary.iter().map(|a| a.2).sum::<u64>())
        + u128::from(parts) * u128::from(24 + payload);
    let riff = u32::try_from(riff).context("WebP exceeds the RIFF size limit")?;
    let mut file = tempfile::NamedTempFile::new_in(path.parent().context("Missing WebP directory")?)?;
    file.write_all(b"RIFF")?;
    file.write_all(&riff.to_le_bytes())?;
    file.write_all(b"WEBPVP8X")?;
    file.write_all(&10u32.to_le_bytes())?;
    file.write_all(&[flags, 0, 0, 0])?;
    let dims = [&(width - 1).to_le_bytes()[..3], &(height - 1).to_le_bytes()[..3]].concat();
    file.write_all(&dims)?;
    fn copy_chunk(src: &mut File, dest: &mut File, offset: u64, len: u64) -> Result<()> {
        src.seek(SeekFrom::Start(offset))?;
        if std::io::copy(&mut src.take(len), dest)? != len {
            bail!("Incomplete WebP frame");
        }
        Ok(())
    }
    for &(_, offset, size) in ancillary.iter().filter(|a| a.0) {
        copy_chunk(&mut src, file.as_file_mut(), offset, size)?;
    }
    file.write_all(b"ANIM")?;
    file.write_all(&6u32.to_le_bytes())?;
    file.write_all(&[0; 6])?;
    while millis > 0 {
        let duration = millis.min(0x00ff_ffff) as u32;
        millis -= u64::from(duration);
        file.write_all(b"ANMF")?;
        file.write_all(&u32::try_from(16 + payload)?.to_le_bytes())?;
        file.write_all(&[0; 6])?;
        file.write_all(&dims)?;
        file.write_all(&duration.to_le_bytes()[..3])?;
        file.write_all(&[2])?;
        copy_chunk(&mut src, file.as_file_mut(), offset, payload)?;
    }
    for &(_, offset, size) in ancillary.iter().filter(|a| !a.0) {
        copy_chunk(&mut src, file.as_file_mut(), offset, size)?;
    }
    drop(src);
    file.flush()?;
    file.persist(path)?;
    Ok(())
}

// The browser mixer already produces interleaved stereo float PCM at 48 kHz.
pub(super) fn wav_header(frames: u64) -> Result<Vec<u8>> {
    let len = frames.checked_mul(6).and_then(|n| u32::try_from(n).ok()).context("WAV exceeds the RIFF size limit")?;
    let mut h = Vec::with_capacity(44);
    h.extend(b"RIFF");
    h.extend(len.checked_add(36).context("WAV exceeds the RIFF size limit")?.to_le_bytes());
    h.extend(b"WAVEfmt ");
    h.extend(16u32.to_le_bytes());
    h.extend(1u16.to_le_bytes());
    h.extend(2u16.to_le_bytes());
    h.extend(48000u32.to_le_bytes());
    h.extend(288000u32.to_le_bytes());
    h.extend(6u16.to_le_bytes());
    h.extend(24u16.to_le_bytes());
    h.extend(b"data");
    h.extend(len.to_le_bytes());
    Ok(h)
}
pub(super) fn pcm24(block: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(block.len() / 4 * 3);
    for bytes in block.chunks_exact(4) {
        let v = f32::from_le_bytes(bytes.try_into()?);
        if !v.is_finite() {
            bail!("Audio mixer returned a non-finite sample");
        }
        let n = (f64::from(v) * 8388608.0).round().clamp(-8388608.0, 8388607.0) as i32;
        out.extend(&n.to_le_bytes()[..3]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn apng_carries_fractional_timing_without_drift() {
        assert_eq!(Delay::new(30000.0 / 1001.0).at(300), (1001, 30000));
        let fps = 26.123456789;
        let delay = Delay::new(fps);
        let duration: f64 = (0..10000)
            .map(|i| {
                let (n, d) = delay.at(i);
                f64::from(n) / f64::from(d)
            })
            .sum();
        assert!((duration - 10000.0 / fps).abs() < 0.00002);
    }
    #[test]
    fn wav_keeps_channel_order_and_clips_both_extremes() {
        let values = [-2f32, 2.0, 0.5, -0.5].map(f32::to_le_bytes).concat();
        assert_eq!(pcm24(&values).unwrap(), [0, 0, 128, 255, 255, 127, 0, 0, 64, 0, 0, 192]);
        assert_eq!(wav_header(2).unwrap()[40..], 12u32.to_le_bytes());
    }
}
