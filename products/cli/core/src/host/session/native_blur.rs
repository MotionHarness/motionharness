use anyhow::{bail, Context, Result};
use serde_json::Value;

pub(super) struct Sampling {
    pub samples: u64,
    start: f64,
    fps: f64,
    exposure: f64,
    lower: f64,
    upper: f64,
}

impl Sampling {
    pub fn new(request: &Value, duration: f64, preview: &Value) -> Result<Self> {
        let start = request["start"].as_f64().context("Invalid sampling start")?;
        let fps = request["fps"].as_f64().context("Invalid sampling FPS")?;
        let (lower, upper) = if preview.is_object() {
            (preview["rangeStart"].as_f64().context("Invalid preview range")?, preview["rangeEnd"].as_f64().context("Invalid preview range")?)
        } else if request["format"] == "png" {
            (0.0, duration)
        } else {
            (start, (start + request["duration"].as_f64().context("Invalid sampling duration")?).min(duration))
        };
        let blur = &request["motionBlur"];
        Ok(Self { samples: blur["samples"].as_u64().unwrap_or(1), start, fps,
            exposure: blur["shutterAngle"].as_f64().unwrap_or(0.0) / 360.0 / fps,
            lower, upper: upper.next_down().max(lower) })
    }

    pub fn time(&self, index: u64) -> f64 {
        let frame = index / self.samples;
        let center = self.start + frame as f64 / self.fps;
        if self.samples == 1 { return center; }
        let from = (center - self.exposure / 2.0).clamp(self.lower, self.upper);
        let to = (center + self.exposure / 2.0).clamp(self.lower, self.upper);
        (from + (to - from) * ((index % self.samples) as f64 + 0.5) / self.samples as f64).min(self.upper)
    }
}

pub(super) struct Accumulator {
    width: u32,
    height: u32,
    sums: Vec<[u32; 4]>,
    count: u32,
}
impl Accumulator {
    pub fn new(width: u32, height: u32) -> Result<Self> {
        let pixels = (width as usize).checked_mul(height as usize).context("Motion blur image is too large")?;
        let mut sums = Vec::new();
        sums.try_reserve_exact(pixels).context("Insufficient memory for motion blur; reduce export resolution")?;
        sums.resize(pixels, [0; 4]);
        Ok(Self { width, height, sums, count: 0 })
    }
    pub fn push_png(mut self, png: &[u8]) -> Result<Self> {
        let image = image::load_from_memory_with_format(png, image::ImageFormat::Png)?.into_rgba8();
        self.push(&image)?;
        Ok(self)
    }
    pub fn push_rgba(mut self, rgba: Vec<u8>) -> Result<Self> {
        let image = image::RgbaImage::from_raw(self.width, self.height, rgba)
            .context("Invalid motion blur RGBA sample dimensions")?;
        self.push(&image)?;
        Ok(self)
    }
    fn push(&mut self, image: &image::RgbaImage) -> Result<()> {
        if image.dimensions() != (self.width, self.height) || self.count >= 32 { bail!("Invalid motion blur sample dimensions or count"); }
        for (sum, pixel) in self.sums.iter_mut().zip(image.pixels()) {
            let a = pixel[3] as u32;
            for channel in 0..3 { sum[channel] += pixel[channel] as u32 * a; }
            sum[3] += a;
        }
        self.count += 1;
        Ok(())
    }
    pub fn finish(self) -> Result<image::RgbaImage> {
        if self.count == 0 { bail!("Motion blur has no samples"); }
        let mut image = image::RgbaImage::new(self.width, self.height);
        for (pixel, sum) in image.pixels_mut().zip(self.sums) {
            let alpha = sum[3];
            for channel in 0..3 { pixel[channel] = if alpha == 0 { 0 } else { ((sum[channel] + alpha / 2) / alpha) as u8 }; }
            pixel[3] = ((alpha + self.count / 2) / self.count) as u8;
        }
        Ok(image)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn alpha_weighting_keeps_saturated_edges_and_ignores_invisible_rgb() {
        let mut accumulator = Accumulator::new(1, 1).unwrap();
        for rgba in [[255,0,0,255], [0,255,255,0]] {
            accumulator.push(&image::RgbaImage::from_pixel(1,1,image::Rgba(rgba))).unwrap();
        }
        assert_eq!(accumulator.finish().unwrap().as_raw(), &[255,0,0,128]);
        let mut accumulator = Accumulator::new(1,1).unwrap();
        for rgba in [[255,0,0,128], [0,0,255,64]] {
            accumulator.push(&image::RgbaImage::from_pixel(1,1,image::Rgba(rgba))).unwrap();
        }
        assert_eq!(accumulator.finish().unwrap().as_raw(), &[170,0,85,96]);
    }
    #[test]
    fn constant_and_empty_alpha_pixels_survive_all_quality_levels() {
        for count in [2,4,8,16,32] {
            let mut accumulator = Accumulator::new(2,1).unwrap();
            let image = image::RgbaImage::from_raw(2,1,vec![128,42,230,127,100,200,30,0]).unwrap();
            for _ in 0..count { accumulator.push(&image).unwrap(); }
            assert_eq!(accumulator.finish().unwrap().as_raw(), &[128,42,230,127,0,0,0,0]);
        }
    }
    #[test]
    fn centered_midpoints_stay_inside_selected_range_and_preview_uses_original_bounds() {
        let request = json!({"format":"mp4","start":1,"duration":1,"fps":30,"motionBlur":{"samples":8,"shutterAngle":180}});
        let sampling = Sampling::new(&request, 3.0, &Value::Null).unwrap();
        let times: Vec<_> = (8..16).map(|i|sampling.time(i)).collect();
        assert!((times.iter().sum::<f64>() / 8.0 - (1.0 + 1.0/30.0)).abs() < 1e-12);
        assert!((0..240).all(|i| sampling.time(i) >= 1.0 && sampling.time(i) < 2.0));
        let preview = Sampling::new(&json!({"format":"png","start":1.5,"fps":30,"motionBlur":request["motionBlur"]}), 3.0, &json!({"rangeStart":1,"rangeEnd":2})).unwrap();
        assert!(preview.time(0) < 1.5 && preview.time(7) > 1.5);
        let plain = Sampling::new(&json!({"format":"png","start":3,"fps":30}),3.0,&Value::Null).unwrap();
        assert_eq!(plain.time(0),3.0);
    }
    #[test]
    fn push_rgba_matches_alpha_weighting_and_rejects_wrong_length() {
        let accumulator = Accumulator::new(1, 1)
            .unwrap()
            .push_rgba(vec![255, 0, 0, 128])
            .unwrap()
            .push_rgba(vec![0, 0, 255, 64])
            .unwrap();
        assert_eq!(accumulator.finish().unwrap().as_raw(), &[170, 0, 85, 96]);
        assert!(Accumulator::new(1, 1).unwrap().push_rgba(vec![0, 0, 0]).is_err());
    }
}
