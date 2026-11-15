use serde_json::{json,Value};
use mh_edit_kernel::{animation,color,document,migration,values};

#[test]
fn css_easing_and_outgoing_keyframes() {
    for (name,controls) in [("ease",[0.25,0.1,0.25,1.0]),("ease-in",[0.42,0.0,1.0,1.0]),("ease-out",[0.0,0.0,0.58,1.0]),("ease-in-out",[0.42,0.0,0.58,1.0])] {
        for time in [-0.2,0.0,0.25,0.5,1.0,1.2] {
            let curve=json!({"type":"cubic-bezier","x1":controls[0],"y1":controls[1],"x2":controls[2],"y2":controls[3]});
            assert_eq!(animation::easing(&json!(name),time).unwrap(),animation::easing(&curve,time).unwrap());
        }
    }
    assert!((animation::easing(&json!("ease-in"),0.5).unwrap()-0.3153568125725393).abs()<1e-7);
    assert_eq!(animation::easing(&json!("quad-in"),0.5).unwrap(),0.25);
    let keys=vec![json!({"time":0,"value":0,"easing":"step-start"}),json!({"time":1,"value":10,"easing":"linear"})];
    assert_eq!(animation::keyframes(&keys,0.0).unwrap(),json!(10.0));
    assert_eq!(animation::keyframes(&keys,-0.1).unwrap(),json!(0));
}
#[test]
fn portable_colors_and_premultiplied_alpha() {
    assert_eq!(color::channels("rgba(255,0,0,.5)").unwrap(),[255.0,0.0,0.0,128.0]);
    assert_eq!(color::interpolate("#f00","rgb(0 0 255)",0.5).unwrap(),"#800080ff");
    assert_eq!(color::interpolate("#ff000000","#00f",0.5).unwrap(),"#0000ff80");
    for value in ["var(--color)","currentColor","#zzzzzz","rgb(1e2 0 0)"] { assert!(color::channels(value).is_err()); }
}
#[test]
fn mixed_media_order_is_not_a_schema_change() {
    let vectors:Value=serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
    let mut schema=vectors["schema"].clone();
    schema["components"]["root"]["parameters"]["image"]["accept"]=json!(["video","image"]);
    let doc=document::create(&schema,&json!({})).unwrap();
    let mut reordered=schema.clone();reordered["components"]["root"]["parameters"]["image"]["accept"]=json!(["image","video"]);
    assert!(migration::reconcile(&doc,&schema,&reordered,&[]).is_ok());
    assert!(values::asset_accepts(&json!(["image","video"]),&json!("video")));
    assert!(!values::asset_accepts(&json!(["image","video"]),&json!("font")));
}

#[test]
fn signed_scales_are_values_not_gesture_constraints() {
    for x in [-2.0,0.0,1e-12] {
        let transform=json!({"x":0,"y":0,"scaleX":x,"scaleY":0,"rotation":30});
        values::parameter(&json!({"kind":"transform"}),&transform,"placement").unwrap();
        let geometry=json!({"x":0,"y":0,"width":100,"height":40,"anchorX":50,"anchorY":20,"scaleX":x,"scaleY":0,"rotation":30,"unit":"px","aspectLocked":false});
        assert!(values::geometry(&geometry));
        let converted=values::convert_geometry(&geometry,"composition-percent",&json!({"width":400,"height":200})).unwrap();
        assert_eq!(converted["scaleX"],json!(x));assert_eq!(converted["scaleY"],json!(0));
    }
}
#[test]
fn blend_mode_has_no_intensity_and_boolean_tracks_are_discrete() {
    let blend=json!({"id":"blend","type":"blend-mode","enabled":true,"params":{"mode":"screen"}});
    values::effects(&json!([blend])).unwrap();
    assert!(values::effect_parameter("blend-mode","intensity").is_err());
    for intensity in [0.0,0.5,1.0] {
        let mut invalid=blend.clone();invalid["intensity"]=json!(intensity);
        assert!(values::effects(&json!([invalid])).is_err());
    }
    let mut animated=blend.clone();
    animated["tracks"]=json!({"enabled":{"keyframes":[{"id":"a","time":0,"value":false,"easing":"linear"},{"id":"b","time":1,"value":true,"easing":"linear"}]}});
    values::effects(&json!([animated])).unwrap();
    assert_eq!(mh_edit_kernel::effects::evaluate(&animated,0.5).unwrap()["enabled"],false);
    assert_eq!(mh_edit_kernel::effects::evaluate(&animated,1.0).unwrap()["enabled"],true);
    animated["tracks"]["intensity"]=json!({"keyframes":[{"id":"c","time":0,"value":0,"easing":"linear"}]});
    assert!(values::effects(&json!([animated])).is_err());
}
