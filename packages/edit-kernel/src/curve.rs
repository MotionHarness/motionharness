#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Curve {
    Linear,
    Hold,
    HoldNext,
    Smooth,
    CubicBezier([f64; 4]),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub from: f64,
    pub to: f64,
    pub curve: Curve,
}

pub fn bracket_time<T: Copy + PartialEq, V: PartialOrd, E>(
    mut left: T,
    mut right: T,
    increasing: bool,
    target: V,
    midpoint: impl Fn(T, T) -> T,
    sample: impl Fn(T) -> Result<V, E>,
) -> Result<(T, T), E> {
    for _ in 0..64 {
        let at = midpoint(left, right);
        if at == left || at == right {
            break;
        }
        if (sample(at)? < target) == increasing {
            left = at;
        } else {
            right = at;
        }
    }
    Ok((left, right))
}

pub fn speed_ramp(left: f64, right: f64) -> [Curve; 2] {
    let cubic = |a: f64, b: f64| Curve::CubicBezier([1.0 / 3.0, a / 3.0, 2.0 / 3.0, 1.0 - b / 3.0]);
    let ratio = |a: f64, b: f64| {
        if a.signum() == b.signum() && b != 0.0 {
            2.0 / (1.0 + a / b)
        } else {
            0.0
        }
    };
    [
        if left == 0.0 {
            Curve::Linear
        } else {
            cubic(1.0, ratio(left, right))
        },
        if right == 0.0 {
            Curve::Linear
        } else {
            cubic(ratio(right, left), 1.0)
        },
    ]
}

impl Curve {
    pub fn is_valid(self) -> bool {
        match self {
            Self::CubicBezier([x1, y1, x2, y2]) => {
                (0.0..=1.0).contains(&x1)
                    && (0.0..=1.0).contains(&x2)
                    && y1.is_finite()
                    && y2.is_finite()
            }
            _ => true,
        }
    }

    pub fn reversed(self) -> Self {
        match self {
            Self::Hold => Self::HoldNext,
            Self::HoldNext => Self::Hold,
            Self::CubicBezier([x, y, u, v]) => Self::CubicBezier([1. - u, 1. - v, 1. - x, 1. - y]),
            other => other,
        }
    }

    pub fn sample(self, progress: f64) -> f64 {
        match self {
            Self::Linear => progress,
            Self::HoldNext => {
                if progress <= 0. {
                    0.
                } else {
                    1.
                }
            }
            Self::Hold => {
                if progress < 1.0 {
                    0.0
                } else {
                    1.0
                }
            }
            Self::Smooth => {
                let t = progress.clamp(0.0, 1.0);
                t * t * (3.0 - 2.0 * t)
            }
            Self::CubicBezier(handles) => bezier_sample::<false>(handles, progress),
        }
    }

    pub fn rate(self, progress: f64) -> Option<f64> {
        if !(0.0..=1.0).contains(&progress) {
            return None;
        }
        let rate = match self {
            Self::Linear => 1.0,
            Self::HoldNext => return (progress > 0.0).then_some(0.0),
            Self::Hold => return (progress < 1.0).then_some(0.0),
            Self::Smooth => 6.0 * progress * (1.0 - progress),
            Self::CubicBezier([x1, y1, x2, y2]) => {
                if x1 == y1 && x2 == y2 {
                    return Some(1.0);
                }
                if progress == 0.0 && x1 == 0.0 && y1 == 0.0 {
                    y2 / x2
                } else if progress == 1.0 && x2 == 1.0 && y2 == 1.0 {
                    (1.0 - y1) / (1.0 - x1)
                } else {
                    let t = parameter::<false>(x1, x2, progress);
                    slope(y1, y2, t) / slope(x1, x2, t)
                }
            }
        };
        rate.is_finite().then_some(rate)
    }

    pub fn controls(self) -> Option<[f64; 4]> {
        Some(match self {
            Self::Linear => [1. / 3., 1. / 3., 2. / 3., 2. / 3.],
            Self::Smooth => [1. / 3., 0., 2. / 3., 1.],
            Self::CubicBezier(h) => h,
            Self::Hold | Self::HoldNext => return None,
        })
    }

    pub fn move_handle(self, end: bool, dx: f64, dy: f64, monotone: bool) -> Option<[f64; 4]> {
        if !dx.is_finite() || !dy.is_finite() {
            return None;
        }
        let mut h = self.controls()?;
        let i = if end { 2 } else { 0 };
        h[i] = (h[i] + dx).clamp(0., 1.);
        h[i + 1] += dy;
        if monotone {
            h[i + 1] = h[i + 1].clamp(0., 1.);
        }
        Self::CubicBezier(h).is_valid().then_some(h)
    }

    pub fn with_endpoint_rate(self, end: bool, rate: f64, monotone: bool) -> Option<[f64; 4]> {
        if !rate.is_finite() || !self.is_valid() {
            return None;
        }
        let mut h = self.controls()?;
        let i = if end { 2 } else { 0 };
        let origin = if end { 1. } else { 0. };
        if h[i] == origin {
            if h[i + 1] != origin {
                return None;
            }
            h[i] = if end { 2. / 3. } else { 1. / 3. };
        }
        h[i + 1] = origin + rate * (h[i] - origin);
        if monotone {
            h[i + 1] = h[i + 1].clamp(0., 1.);
        }
        h[i + 1].is_finite().then_some(h)
    }

    pub fn slice(self, from: f64, to: f64) -> Option<Segment> {
        if !(0.0 <= from && from < to && to <= 1.0) || !self.is_valid() {
            return None;
        }
        Some(Segment {
            start: self.sample(from),
            end: self.sample(to),
            from,
            to,
            curve: self,
        })
    }

    pub fn split(self, progress: f64) -> Option<(Segment, Segment)> {
        Some((self.slice(0.0, progress)?, self.slice(progress, 1.0)?))
    }
}

impl Segment {
    pub fn sample(self, progress: f64) -> f64 {
        if progress <= 0.0 {
            return self.start;
        }
        if progress >= 1.0 {
            return self.end;
        }
        self.curve
            .sample(self.from + (self.to - self.from) * progress)
    }

    pub fn normalized(self) -> Option<Curve> {
        if self.from == 0.0 && self.to == 1.0 {
            return Some(self.curve);
        }
        let [x1, y1, x2, y2] = match self.curve {
            Curve::Smooth => [1.0 / 3.0, 0.0, 2.0 / 3.0, 1.0],
            Curve::CubicBezier(handles) => handles,
            other => return Some(other),
        };
        if self.start == self.end {
            return None;
        }
        let left = parameter::<false>(x1, x2, self.from);
        let right = parameter::<false>(x1, x2, self.to);
        let dx = (right - left) / (3.0 * (self.to - self.from));
        let dy = (right - left) / (3.0 * (self.end - self.start));
        let result = Curve::CubicBezier([
            slope(x1, x2, left) * dx,
            slope(y1, y2, left) * dy,
            1.0 - slope(x1, x2, right) * dx,
            1.0 - slope(y1, y2, right) * dy,
        ]);
        result.is_valid().then_some(result)
    }
}

pub(crate) fn cubic(a: f64, b: f64, t: f64) -> f64 {
    ((1.0 - 3.0 * b + 3.0 * a) * t + (3.0 * b - 6.0 * a)) * t * t + 3.0 * a * t
}

fn slope(a: f64, b: f64, t: f64) -> f64 {
    if t == 1.0 {
        return 3.0 * (1.0 - b);
    }
    3.0 * (1.0 - 3.0 * b + 3.0 * a) * t * t + 2.0 * (3.0 * b - 6.0 * a) * t + 3.0 * a
}

fn parameter<const SDK: bool>(a: f64, b: f64, x: f64) -> f64 {
    if x == 0.0 || x == 1.0 {
        return x;
    }
    if !SDK && x > 0.5 {
        return 1.0 - parameter::<false>(1.0 - b, 1.0 - a, 1.0 - x);
    }
    if !SDK && a == 1.0 && b == 0.0 {
        return 0.5 + ((x - 0.5) * 0.25).cbrt();
    }
    let tolerance = if SDK { 1e-7 } else { 1e-13 * x };
    let mut t = x;
    for _ in 0..8 {
        let delta = cubic(a, b, t) - x;
        if delta.abs() < tolerance {
            return t;
        }
        let derivative = slope(a, b, t);
        if derivative.abs() < 1e-7 {
            break;
        }
        let next = t - delta / derivative;
        if !(0.0..=1.0).contains(&next) {
            break;
        }
        if next == t {
            return t;
        }
        t = next;
    }
    let (mut lower, mut upper) = (0.0, 1.0);
    t = x;
    for _ in 0..if SDK { 24 } else { 55 } {
        let current = cubic(a, b, t);
        if (current - x).abs() < tolerance {
            break;
        }
        if current < x {
            lower = t;
        } else {
            upper = t;
        }
        t = (lower + upper) * 0.5;
    }
    t
}

pub(crate) fn bezier_sample<const SDK: bool>([x1, y1, x2, y2]: [f64; 4], progress: f64) -> f64 {
    if progress < 0.0 {
        let slope = if x1 > 0.0 {
            y1 / x1
        } else if x2 > 0.0 {
            y2 / x2
        } else {
            0.0
        };
        return progress * slope;
    }
    if progress > 1.0 {
        let slope = if x2 < 1.0 {
            (1.0 - y2) / (1.0 - x2)
        } else if x1 < 1.0 {
            (1.0 - y1) / (1.0 - x1)
        } else {
            0.0
        };
        return 1.0 + (progress - 1.0) * slope;
    }
    if progress == 0.0 || progress == 1.0 {
        return progress;
    }
    cubic(y1, y2, parameter::<SDK>(x1, x2, progress))
}
