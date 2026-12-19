mod common;
use mh_edit_kernel::{animation, retime};
use serde_json::{json, Value};
fn edit(doc: &Value, schema: &Value, mut action: Value) -> Value {
    action["instanceId"] = doc["rootInstanceId"].clone();
    common::apply(doc, schema, "time-remap/retime", action)
}
fn sample(doc: &Value, schema: &Value, t: f64) -> f64 {
    animation::local_time(doc, schema, doc["rootInstanceId"].as_str().unwrap(), t).unwrap()
}
fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-6, "{a} != {b}");
}
fn junction() -> (Value, Value, String) {
    let (s, d, id) = common::fixture_with_duration(4);
    let d = common::remap(
        &d,
        &s,
        &id,
        json!([{"id":"a","time":0,"value":0},{"id":"b","time":2,"value":2},{"id":"c","time":4,"value":3}]),
    );
    (s, d, id)
}
#[test]
fn freeze_inserts_hold_and_preserves_original_easing_on_both_sides() {
    let (s, d, id) = common::fixture_with_duration(4);
    let d = common::remap(
        &d,
        &s,
        &id,
        json!([{"id":"a","time":0,"value":0,"easing":"ease-out"},{"id":"z","time":4,"value":4}]),
    );
    let held = edit(
        &d,
        &s,
        json!({"operation":"freeze","time":1.5,"duration":1}),
    );
    assert_eq!(held["settings"]["duration"], 5);
    for i in 0..=100 {
        let t = i as f64 / 20.0;
        close(
            sample(&held, &s, t),
            sample(&d, &s, if t < 1.5 { t } else { (t - 1.0).max(1.5) }),
        );
    }
}
#[test]
fn replay_rewinds_and_resumes_and_local_reverse_preserves_neighboring_frames() {
    let (s, d, id) = junction();
    let repeated = edit(&d, &s, json!({"operation":"replay"}));
    assert_eq!(repeated["settings"]["duration"], 8);
    for (t, v) in [
        (1., 1.),
        (2., 2.),
        (3., 1.),
        (4., 0.),
        (5., 1.),
        (6., 2.),
        (7., 2.5),
    ] {
        close(sample(&repeated, &s, t), v);
    }
    let reversed = edit(
        &repeated,
        &s,
        json!({"operation":"reverse","keyframeId":repeated["instances"][&id]["timeRemap"]["keyframes"][2]["id"]}),
    );
    let restore = edit(
        &reversed,
        &s,
        json!({"operation":"reverse","keyframeId":repeated["instances"][&id]["timeRemap"]["keyframes"][2]["id"]}),
    );
    assert_eq!(
        restore["instances"][&id]["timeRemap"]["keyframes"]
            .as_array()
            .unwrap()
            .len(),
        reversed["instances"][&id]["timeRemap"]["keyframes"]
            .as_array()
            .unwrap()
            .len()
    );
    let fps = d["settings"]["fps"].as_f64().unwrap() as usize;
    for i in 0..8 * fps {
        let t = i as f64 / fps as f64;
        close(sample(&restore, &s, t), sample(&repeated, &s, t));
        let original = if (4 * fps..6 * fps).contains(&i) {
            (10 * fps - 1 - i) as f64 / fps as f64
        } else {
            t
        };
        close(sample(&reversed, &s, t), sample(&repeated, &s, original));
    }
}
#[test]
fn range_speed_and_whole_reverse_hold_the_content_range() {
    let (s, d, id) = common::fixture_with_duration(4);
    let reversed = edit(&d, &s, json!({"operation":"reverse"}));
    close(sample(&reversed, &s, 1.), 3.);
    let slowed = edit(
        &reversed,
        &s,
        json!({"operation":"range-speed","time":1,"end":3,"percent":-50}),
    );
    assert_eq!(slowed["settings"]["duration"], 6);
    for (t, v) in [(0., 4.), (1., 3.), (3., 2.), (5., 1.), (6., 0.)] {
        close(sample(&slowed, &s, t), v);
    }
    assert!(common::try_apply(
        &slowed,
        &s,
        "time-remap/retime",
        json!({"instanceId":id,"operation":"range-speed","time":0,"end":3,"percent":-50})
    )
    .is_err());
}
#[test]
fn align_holds_neighbors_and_roll_holds_speeds() {
    let (s, d, id) = junction();
    let aligned = edit(
        &d,
        &s,
        json!({"operation":"align","time":2.5,"keyframeId":"b"}),
    );
    close(sample(&aligned, &s, 2.5), 2.);
    assert_eq!(aligned["settings"]["duration"], 4);
    let rolled = edit(
        &d,
        &s,
        json!({"operation":"roll","time":2.5,"keyframeId":"b"}),
    );
    close(sample(&rolled, &s, 2.5), 2.5);
    close(sample(&rolled, &s, 3.), 2.75);
    close(rolled["settings"]["duration"].as_f64().unwrap(), 3.5);
    assert!(common::try_apply(
        &d,
        &s,
        "time-remap/retime",
        json!({"instanceId":id,"operation":"roll","time":3,"keyframeId":"b"})
    )
    .is_err());
}
#[test]
fn transition_preserves_the_anchor_and_only_affects_the_requested_window() {
    let (s, d, id) = junction();
    let smooth = |doc: &Value, duration: f64| {
        edit(
            doc,
            &s,
            json!({"operation":"transition","duration":duration,"keyframeId":"b"}),
        )
    };
    let first = smooth(&d, 1.);
    let second = smooth(&first, 0.6);
    for i in 0..=100 {
        let t = i as f64 / 25.;
        if (t - 2.).abs() >= 0.3 || t == 2. {
            close(sample(&second, &s, t), sample(&d, &s, t));
        }
    }
    let rate = |dt: f64| (sample(&second, &s, 2. + dt) - 2.) / dt;
    assert!((rate(0.0001) - rate(-0.0001)).abs() < 0.001);
    close(
        retime::model(&second, &s, &id).unwrap()["points"][2]["transitionDuration"]
            .as_f64()
            .unwrap(),
        0.6,
    );
    let moved = |time: f64| {
        edit(
            &second,
            &s,
            json!({"operation":"move", "keyframeId":"b", "time":time}),
        )
    };
    let earlier = moved(1.5);
    close(sample(&earlier, &s, 1.5), 2.);
    close(sample(&earlier, &s, 3.), 2.75);
    close(
        retime::model(&earlier, &s, &id).unwrap()["points"][2]["transitionDuration"]
            .as_f64()
            .unwrap(),
        0.6,
    );
    for i in [1, 3] {
        assert_eq!(
            earlier["instances"][&id]["timeRemap"]["keyframes"][i]["id"],
            second["instances"][&id]["timeRemap"]["keyframes"][i]["id"]
        );
    }
    assert_eq!(
        retime::model(&moved(4.), &s, &id).unwrap()["points"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let remove = |doc| edit(doc, &s, json!({"operation":"remove", "keyframeId":"b"}));
    assert_eq!(remove(&second)["instances"], remove(&d)["instances"]);
    let cleared = smooth(&second, 0.);
    assert_eq!(cleared["instances"], d["instances"]);
}

#[test]
fn project_samples_distinguish_input_and_content_clocks() {
    let (schema, doc, id) = common::fixture_with_duration(4);
    let mut doc = common::remap(
        &doc,
        &schema,
        &id,
        json!([
            {"id":"a","time":0,"value":4,"easing":"linear"},
            {"id":"b","time":2,"value":0,"easing":"linear"},
            {"id":"c","time":4,"value":0,"easing":"linear"}
        ]),
    );
    doc["instances"][&id]["tracks"]["n"] = json!({"keyframes":[
        {"id":"x","time":0,"value":1,"easing":"linear"},
        {"id":"y","time":4,"value":13,"easing":"linear"}
    ]});
    let clocks = |parameter| {
        mh_edit_kernel::time_curve::project_clock_rates(&doc, &schema, &id, parameter, &[0.5, 3.])
            .unwrap()
    };
    assert_eq!(clocks(None), [1., 1.]);
    assert_eq!(clocks(Some("n")), [-2., 0.]);
    for parameter in [None, Some("n")] {
        let (rates, positions) = mh_edit_kernel::time_curve::project_plot(
            &doc,
            &schema,
            &id,
            parameter,
            &[0.5, 3.],
            true,
        )
        .unwrap();
        let (values, locations) = mh_edit_kernel::time_curve::project_plot(
            &doc,
            &schema,
            &id,
            parameter,
            &[0.5, 3.],
            false,
        )
        .unwrap();
        for (index, project) in [0.5, 3.].into_iter().enumerate() {
            let local = animation::local_time(&doc, &schema, &id, project).unwrap();
            let expected = if parameter.is_some() {
                animation::keyframes(
                    doc["instances"][&id]["tracks"]["n"]["keyframes"]
                        .as_array()
                        .unwrap(),
                    local,
                )
                .unwrap()
                .as_f64()
                .unwrap()
            } else {
                local
            };
            assert_eq!(values[index], Some(expected));
        }
        assert_eq!(
            locations[0].unwrap().progress,
            positions[0].unwrap().progress
        );
        assert_eq!(
            rates,
            [Some(if parameter.is_some() { -6. } else { -2. }), Some(0.)]
        );
        assert_eq!(positions[0].unwrap().average, rates[0].unwrap());
    }
}
