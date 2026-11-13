//! Portable CSS color subset shared with the SDK (no document-dependent values).
use anyhow::{bail, Context, Result};

pub fn channels(input: &str) -> Result<[f64; 4]> {
    let normalized = input.trim().to_ascii_lowercase();
    let value = match normalized.as_str() {
        "transparent" => "#00000000",
        "black" => "#000000",
        "white" => "#ffffff",
        value => value,
    };
    if let Some(hex) = value.strip_prefix('#') {
        if [3, 4, 6, 8].contains(&hex.len()) && hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            let expanded = if hex.len() < 5 {
                hex.chars().flat_map(|c| [c, c]).collect::<String>()
            } else {
                hex.to_owned()
            };
            let mut result = [0.0, 0.0, 0.0, 255.0];
            for (index, offset) in (0..expanded.len()).step_by(2).enumerate() {
                result[index] = f64::from(u8::from_str_radix(&expanded[offset..offset + 2], 16)?);
            }
            return Ok(result);
        }
    }
    let rgb = value
        .strip_prefix("rgb(")
        .or_else(|| value.strip_prefix("rgba("))
        .and_then(|value| value.strip_suffix(')'));
    if let Some(rgb) = rgb {
        let parts = rgb
            .split(|c: char| c.is_whitespace() || c == ',' || c == '/')
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        if [3, 4].contains(&parts.len()) {
            let mut result = [0.0, 0.0, 0.0, 255.0];
            for (index, part) in parts.iter().enumerate() {
                let percent = part.ends_with('%');
                let numeric = part.strip_suffix('%').unwrap_or(part);
                let unsigned = numeric
                    .strip_prefix('+')
                    .or_else(|| numeric.strip_prefix('-'))
                    .unwrap_or(numeric);
                if !unsigned.bytes().any(|c| c.is_ascii_digit())
                    || unsigned.bytes().filter(|c| *c == b'.').count() > 1
                    || !unsigned.bytes().all(|c| c.is_ascii_digit() || c == b'.')
                {
                    bail!("Unsupported color {input:?}");
                }
                let value = numeric.parse::<f64>().context("Invalid color channel")?;
                let channel = if percent {
                    value / 100.0 * 255.0
                } else if index == 3 {
                    value * 255.0
                } else {
                    value
                };
                result[index] = channel.clamp(0.0, 255.0).round();
            }
            return Ok(result);
        }
    }
    bail!("Unsupported color {input:?}; use hex or rgb()/rgba()")
}

#[cfg(test)]
mod tests {
    #[test]
    fn half_percent_channels_round_like_fractional_channels() {
        assert_eq!(
            super::channels("rgb(50% 0% 100% / 50%)").unwrap(),
            [128.0, 0.0, 255.0, 128.0]
        );
        assert_eq!(
            super::channels("rgba(128, 0, 255, 0.5)").unwrap(),
            [128.0, 0.0, 255.0, 128.0]
        );
    }
}

pub fn interpolate(left: &str, right: &str, amount: f64) -> Result<String> {
    let a = channels(left)?;
    let b = channels(right)?;
    let alpha = a[3] + (b[3] - a[3]) * amount;
    let mut result = [0.0, 0.0, 0.0, alpha];
    for index in 0..3 {
        result[index] = if alpha > 0.0 {
            (a[index] * a[3] * (1.0 - amount) + b[index] * b[3] * amount) / alpha
        } else {
            0.0
        };
    }
    Ok(format!(
        "#{}",
        result
            .iter()
            .map(|channel| format!("{:02x}", channel.clamp(0.0, 255.0).round() as u8))
            .collect::<String>()
    ))
}
