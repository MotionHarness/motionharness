use mh_edit_kernel::{animation, curve::Curve};
use serde_json::json;

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-10, "{actual} vs {expected}");
}

#[test]
fn linear_hold_and_smooth_match_existing_presets() {
    for (curve, name) in [
        (Curve::Linear, "linear"),
        (Curve::Hold, "step-end"),
        (Curve::Smooth, "smooth"),
    ] {
        for i in 0..=100 {
            let p = i as f64 / 100.0;
            assert_eq!(curve.sample(p), animation::easing(&json!(name), p).unwrap());
        }
    }
    assert_eq!(Curve::Linear.rate(0.0), Some(1.0));
    assert_eq!(Curve::Smooth.rate(0.5), Some(1.5));
    assert_eq!(Curve::Hold.rate(0.99), Some(0.0));
    assert_eq!(Curve::Hold.rate(1.0), None);
}

#[test]
fn derivatives_match_symmetric_differences_and_one_sided_limits() {
    for c in [
        Curve::Linear,
        Curve::Smooth,
        Curve::CubicBezier([0.1, -1.0, 0.8, 2.0]),
    ] {
        let h = 1e-6;
        for i in 1..100 {
            let p = i as f64 / 100.0;
            let expected = (c.sample(p + h) - c.sample(p - h)) / (2.0 * h);
            let rate = c.rate(p).unwrap();
            assert!((expected - rate).abs() < 1e-6, "{p} {expected} {rate}");
        }
    }
    close(
        Curve::CubicBezier([0.0, 0.0, 0.5, 1.0]).rate(0.0).unwrap(),
        2.0,
    );
    close(
        Curve::CubicBezier([0.5, 0.0, 1.0, 1.0]).rate(1.0).unwrap(),
        2.0,
    );
    assert_eq!(Curve::CubicBezier([0.0, 0.5, 0.5, 1.0]).rate(0.0), None);
    assert_eq!(Curve::CubicBezier([1.0, 0.0, 0.0, 1.0]).rate(0.5), None);
    assert_eq!(
        Curve::CubicBezier([1.0, 1.0, 0.0, 0.0]).rate(0.5),
        Some(1.0)
    );
}

#[test]
fn trimming_and_subdivision_preserve_original_shape_without_resampling() {
    for c in [
        Curve::Linear,
        Curve::Hold,
        Curve::Smooth,
        Curve::CubicBezier([0.1, -2.0, 0.8, 2.0]),
        Curve::CubicBezier([0.0, 0.0, 0.58, 1.0]),
        Curve::CubicBezier([0.42, 0.0, 1.0, 1.0]),
    ] {
        for t in [0.001, 0.37, 0.5, 0.67, 0.999] {
            let (left, right) = c.split(t).unwrap();
            assert_eq!(left.end, right.start);
            for part in [left, right, c.slice(0.19, 0.87).unwrap()] {
                let normalized = part.normalized().unwrap();
                for i in 0..=100 {
                    let p = i as f64 / 100.0;
                    let x = part.from + (part.to - part.from) * p;
                    close(part.sample(p), c.sample(x));
                    close(
                        part.start + (part.end - part.start) * normalized.sample(p),
                        part.sample(p),
                    );
                }
            }
        }
    }
}

#[test]
fn zero_delta_and_non_css_slices_keep_their_interior_motion() {
    let c = Curve::CubicBezier([1.0 / 3.0, -1.0, 2.0 / 3.0, 2.0 / 3.0]);
    let (looping, _) = c.split(0.5).unwrap();
    assert_eq!(looping.start, looping.end);
    assert_eq!(looping.normalized(), None);
    assert!(looping.sample(0.5) < 0.0);
    let c = Curve::CubicBezier([1.0, 0.0, 0.0, 1.0]);
    let (steep, _) = c.split(0.5625).unwrap();
    assert_eq!(steep.normalized(), None);
    close(steep.sample(0.5 / 0.5625), 0.5);
}

#[test]
fn invalid_inputs_do_not_create_slices() {
    for handles in [
        [-0.1, 0.0, 0.9, 0.0],
        [0.0, 0.0, 1.1, 1.0],
        [0.0, 0.0, 0.5, f64::NAN],
    ] {
        let c = Curve::CubicBezier(handles);
        assert!(!c.is_valid());
        assert_eq!(c.slice(0.2, 0.8), None);
    }
    for p in [-1.0, 0.0, 1.0, f64::NAN] {
        assert!(Curve::Smooth.split(p).is_none());
    }
}

#[test]
fn authored_rate_handles_steps_and_named_curves() {
    assert!(animation::easing_rate(&json!("ease"), -0.01).is_err());
    assert!(animation::easing_rate(&json!("invalid"), 0.5).is_err());
    assert_eq!(
        animation::easing_rate(&json!("step-end"), 1.0).unwrap(),
        None
    );
    assert_eq!(
        animation::easing_rate(&json!("step-start"), 0.0).unwrap(),
        None
    );
    for name in animation::NAMED_EASINGS {
        let shape = json!(name);
        let p = 0.3;
        let h = 1e-4;
        let rate = animation::easing_rate(&shape, p).unwrap().unwrap();
        let approx = (animation::easing(&shape, p + h).unwrap()
            - animation::easing(&shape, p - h).unwrap())
            / (2.0 * h);
        assert!((rate - approx).abs() < 0.0001, "{name} {rate} vs {approx}");
    }
}

#[test]
fn exact_slice_rate_includes_endpoint_corrections() {
    use mh_edit_kernel::time_curve;
    let left = json!({"value":3,"curveSlice":{"from":0.2,"to":0.75,"scale":-3,"easing":"smooth"}});
    for end in [2, 3, 4] {
        let right = json!({"value":end});
        for i in 1..100 {
            let p = i as f64 / 100.0;
            let h = 1e-5;
            let actual = time_curve::rate(&left, &right, p).unwrap().unwrap();
            let value = |x: f64| time_curve::sample(&left, &right, x, 0).unwrap();
            let diff = (value(p + h) - value(p - h)) / (2.0 * h);
            assert!((actual - diff).abs() < 1e-8);
        }
    }
    let flat = json!({"value":3,"easing":"step-end"});
    assert_eq!(time_curve::rate(&flat, &flat, 1.0).unwrap(), Some(0.0));
    assert_eq!(
        time_curve::rate(&flat, &json!({"value":4}), 1.0).unwrap(),
        None
    );
}

#[test]
fn batched_rates_follow_nested_clocks_and_reject_unordered_keys() {
    let mut input = json!({"operation":"curveRates","clocks":[{"offset":0,"timeRemap":{"keyframes":[
        {"id":"a","time":0,"value":0,"easing":"linear"},
        {"id":"b","time":2,"value":4,"easing":"linear"},
        {"id":"c","time":3,"value":4,"easing":"linear"},
        {"id":"d","time":5,"value":0,"easing":"linear"}
    ]}},{"offset":1}],"keys":[{"time":0,"value":1,"easing":"linear"},{"time":3,"value":7,"easing":"linear"}],"times":[0,1,2.5,4,6]});
    assert_eq!(
        mh_edit_kernel::api::execute(&input).unwrap(),
        json!([0.0, 4.0, 0.0, -4.0, 0.0])
    );
    input["keys"][1]["time"] = json!(0);
    assert!(mh_edit_kernel::api::execute(&input).is_err());
}

#[test]
fn speed_ramp_joins_forward_reverse_and_held_segments_without_jumps() {
    for (left, right, expected) in [
        (1.0, 0.5, 2.0 / 3.0),
        (-1.0, -2.0, -4.0 / 3.0),
        (1.0, -2.0, 0.0),
        (0.0, 1.0, 0.0),
        (-1.0, 0.0, 0.0),
    ] {
        let [a, b] = mh_edit_kernel::curve::speed_ramp(left, right);
        for (curve, start, end, scale) in [(a, left, expected, left), (b, expected, right, right)] {
            assert!((curve.rate(0.0).unwrap() * scale - start).abs() < 1e-10);
            assert!((curve.rate(1.0).unwrap() * scale - end).abs() < 1e-10);
        }
    }
}

#[test]
fn endpoint_rate_preserves_positions_and_other_handle() {
    for end in [false, true] {
        for curve in [
            Curve::Linear,
            Curve::Smooth,
            Curve::CubicBezier([0.2, 0.1, 0.8, 0.6]),
        ] {
            let p = if end { 1. } else { 0. };
            let changed = Curve::CubicBezier(curve.with_endpoint_rate(end, -2., false).unwrap());
            close(changed.rate(p).unwrap(), -2.);
            close(changed.rate(1. - p).unwrap(), curve.rate(1. - p).unwrap());
            close(changed.sample(0.), 0.);
            close(changed.sample(1.), 1.);
            let limited = Curve::CubicBezier(curve.with_endpoint_rate(end, -2., true).unwrap());
            close(limited.rate(p).unwrap(), 0.);
        }
    }
    assert!(Curve::Hold.with_endpoint_rate(false, 1., false).is_none());
    let ease = Curve::CubicBezier([0., 0., 0.58, 1.]);
    close(
        Curve::CubicBezier(ease.with_endpoint_rate(false, 1.9, false).unwrap())
            .rate(0.)
            .unwrap(),
        1.9,
    );
}

#[test]
fn moving_one_control_preserves_the_other_and_constrains_only_retiming() {
    let curve = Curve::CubicBezier([0.2, 0.1, 0.8, 0.9]);
    assert_eq!(
        curve.move_handle(false, -0.5, -0.6, false),
        Some([0., -0.5, 0.8, 0.9])
    );
    assert_eq!(
        curve.move_handle(true, 0.5, 0.6, true),
        Some([0.2, 0.1, 1., 1.])
    );
    assert_eq!(Curve::Hold.move_handle(true, 0.1, 0.1, false), None);
    assert_eq!(curve.move_handle(true, 0., f64::NAN, true), None);
}

#[test]
fn reversal_preserves_samples_and_mirrors_the_step_boundary() {
    for curve in [
        Curve::Linear,
        Curve::Smooth,
        Curve::Hold,
        Curve::HoldNext,
        Curve::CubicBezier([0.2, -0.1, 0.4, 1.4]),
    ] {
        let reversed = curve.reversed();
        for frame in 0..=240 {
            let p = frame as f64 / 240.;
            close(reversed.sample(p), 1. - curve.sample(1. - p));
            close(reversed.reversed().sample(p), curve.sample(p));
        }
    }
    assert_eq!(Curve::HoldNext.rate(0.), None);
    assert_eq!(Curve::HoldNext.rate(1.), Some(0.));
}
