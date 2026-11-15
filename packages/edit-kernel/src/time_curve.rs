//! Exact subcurves for the native time channel. Endpoint values remain editable.
use crate::{animation, number};
use anyhow::{bail, Result};
use serde_json::{json, Value};

pub fn validate_slice(slice: &Value) -> Result<()> {
    let from = number(&slice["from"])?;
    let to = number(&slice["to"])?;
    number(&slice["scale"])?;
    if !animation::is_easing(&slice["easing"]) || from < 0.0 || to > 1.0 || from >= to {
        bail!("Invalid exact time-curve slice");
    }
    Ok(())
}

pub fn slice(left: &Value, right: &Value) -> Result<Value> {
    Ok(left.get("curveSlice").cloned().unwrap_or(json!({"easing":left["easing"],"from":0,"to":1,"scale":number(&right["value"])?-number(&left["value"])?})))
}

fn source_value(ease: &Value, q: f64, side: i8) -> Result<f64> {
    if ease == "step-start" && q == 0.0 && side > 0 {
        return Ok(1.0);
    }
    if ease == "step-end" && q == 1.0 && side < 0 {
        return Ok(0.0);
    }
    if ease == "expo-in-out" {
        if q == 0.0 && side > 0 {
            return Ok(1.0 / 2048.0);
        }
        if q == 1.0 && side < 0 {
            return Ok(1.0 - 1.0 / 2048.0);
        }
    }
    animation::easing(ease, q)
}

pub fn sample(left: &Value, right: &Value, p: f64, side: i8) -> Result<f64> {
    let start = number(&left["value"])?;
    let delta = number(&right["value"])? - start;
    let value = if let Some(slice) = left.get("curveSlice") {
        let (from, to, scale) = (
            number(&slice["from"])?,
            number(&slice["to"])?,
            number(&slice["scale"])?,
        );
        let ease = &slice["easing"];
        let a = if from == 0.0 {
            0.0
        } else {
            animation::easing(ease, from)?
        };
        let b = if to == 1.0 {
            1.0
        } else {
            animation::easing(ease, to)?
        };
        start
            + delta * p
            + scale * (source_value(ease, from + (to - from) * p, side)? - a - (b - a) * p)
    } else {
        start + delta * source_value(&left["easing"], p, side)?
    };
    if !value.is_finite() {
        bail!("Remapped time exceeds numerical range");
    }
    Ok(value)
}

fn cubic(a: f64, b: f64, t: f64) -> f64 {
    3.0 * (1.0 - t).powi(2) * t * a + 3.0 * (1.0 - t) * t * t * b + t * t * t
}
fn bezier(ease: &Value) -> Option<[f64; 4]> {
    match ease.as_str() {
        Some("ease") => Some([0.25, 0.1, 0.25, 1.0]),
        Some("ease-in") => Some([0.42, 0.0, 1.0, 1.0]),
        Some("ease-out") => Some([0.0, 0.0, 0.58, 1.0]),
        Some("ease-in-out") => Some([0.42, 0.0, 0.58, 1.0]),
        _ => {
            if ease["type"] == "cubic-bezier" {
                Some([
                    ease["x1"].as_f64()?,
                    ease["y1"].as_f64()?,
                    ease["x2"].as_f64()?,
                    ease["y2"].as_f64()?,
                ])
            } else {
                None
            }
        }
    }
}
fn derivative(name: &str, t: f64) -> f64 {
    match name {
        "linear" => 1.0,
        "quad-in" => 2.0 * t,
        "quad-out" => 2.0 * (1.0 - t),
        "smooth" => 6.0 * t * (1.0 - t),
        "sine-in-out" => std::f64::consts::PI / 2.0 * (std::f64::consts::PI * t).sin(),
        "power2-in-out" => {
            if t < 0.5 {
                4.0 * t
            } else {
                4.0 * (1.0 - t)
            }
        }
        "power4-out" => 4.0 * (1.0 - t).powi(3),
        "power4-in-out" => {
            if t < 0.5 {
                32.0 * t.powi(3)
            } else {
                32.0 * (1.0 - t).powi(3)
            }
        }
        "expo-in-out" => {
            10.0 * std::f64::consts::LN_2
                * 2.0_f64.powf(if t < 0.5 {
                    20.0 * t - 10.0
                } else {
                    -20.0 * t + 10.0
                })
        }
        _ => 0.0,
    }
}

/// Analytic polynomial roots for Beziers; bounded derivative solves for the
/// monotone halves of named easings. This never replaces curves with samples.
pub fn extrema(left: &Value, right: &Value) -> Result<Vec<f64>> {
    let slice = slice(left, right)?;
    let (from, to, scale) = (
        number(&slice["from"])?,
        number(&slice["to"])?,
        number(&slice["scale"])?,
    );
    let ease = &slice["easing"];
    let width = to - from;
    let a = if from == 0.0 {
        0.0
    } else {
        animation::easing(ease, from)?
    };
    let b = if to == 1.0 {
        1.0
    } else {
        animation::easing(ease, to)?
    };
    let linear = number(&right["value"])? - number(&left["value"])? - scale * (b - a);
    let mut result = Vec::new();
    if let Some([x1, y1, x2, y2]) = bezier(ease) {
        let xscale = linear / width;
        let (a, b, c) = (
            scale * (3.0 * y1 - 3.0 * y2 + 1.0) + xscale * (3.0 * x1 - 3.0 * x2 + 1.0),
            scale * (2.0 * y2 - 4.0 * y1) + xscale * (2.0 * x2 - 4.0 * x1),
            scale * y1 + xscale * x1,
        );
        let mut roots = Vec::new();
        if a == 0.0 {
            if b != 0.0 {
                roots.push(-c / b);
            }
        } else {
            let d = b * b - 4.0 * a * c;
            if d >= 0.0 {
                roots.extend([(-b - d.sqrt()) / (2.0 * a), (-b + d.sqrt()) / (2.0 * a)]);
            }
        }
        for root in roots.into_iter().filter(|t| *t > 0.0 && *t < 1.0) {
            let q = cubic(x1, x2, root);
            if q > from && q < to {
                result.push((q - from) / width);
            }
        }
    } else {
        let name = ease.as_str().unwrap();
        let slope = |q: f64| linear + scale * width * derivative(name, q);
        let mut stops = vec![from, to];
        if from < 0.5 && to > 0.5 {
            stops.push(0.5);
        }
        stops.sort_by(f64::total_cmp);
        for pair in stops.windows(2) {
            let (mut lo, mut hi) = (pair[0], pair[1]);
            let (a, b) = (slope(lo), slope(hi));
            if a == 0.0 && lo > from {
                result.push((lo - from) / width);
            }
            if b == 0.0 && hi < to {
                result.push((hi - from) / width);
            }
            if a * b >= 0.0 {
                continue;
            }
            for _ in 0..55 {
                let mid = (lo + hi) / 2.0;
                if (slope(mid) > 0.0) == (a > 0.0) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            result.push(((lo + hi) / 2.0 - from) / width);
        }
    }
    result.retain(|t| t.is_finite() && *t > 0.0 && *t < 1.0);
    result.sort_by(f64::total_cmp);
    result.dedup();
    Ok(result)
}

pub fn clear_at(keys: &mut [Value], index: usize, value_changed: bool) {
    if value_changed && index > 0 {
        keys[index - 1]
            .as_object_mut()
            .unwrap()
            .shift_remove("curveSlice");
    }
    keys[index]
        .as_object_mut()
        .unwrap()
        .shift_remove("curveSlice");
}
