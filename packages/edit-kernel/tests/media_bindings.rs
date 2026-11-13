use serde_json::{json, Value};
use mh_edit_kernel::document;
#[test]
fn media_binding_types_match_sdk_golden_contract() {
    let vectors: Value =
        serde_json::from_str(include_str!("fixtures/media-binding-golden.json")).unwrap();
    for case in vectors["cases"].as_array().unwrap() {
        let binding = case["binding"].as_str().unwrap();
        let role = case["role"].as_str().unwrap();
        let kind = case["kind"].as_str().unwrap();
        let mut component = json!({"parameters":{"asset":vectors["parameters"]["asset"],"probe":vectors["parameters"][kind]}});
        component[binding] = json!({"asset":"asset"});
        component[binding][role] = json!("probe");
        let schema = json!({"id":"bindings","rootComponentId":"scene","components":{"scene":component},"settings":{"width":100,"height":100,"fps":30,"duration":1}});
        let result = document::create(&schema, &json!({}));
        assert_eq!(
            result.is_ok(),
            case["valid"].as_bool().unwrap(),
            "{binding}.{role} -> {kind}: {result:?}"
        );
    }
}
