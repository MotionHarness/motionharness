use mh_edit_kernel::project;
use serde_json::json;

#[test]
fn mh_json_may_record_the_template_it_came_from() {
    let base = json!({"version":3,"projectType":"pro","runtimeVersion":1,"entry":"src/project.ts"});
    assert_eq!(project::validate(&base).unwrap(), "pro");
    let mut config = base.clone();
    config["template"] = json!({"templateId":"tpl","versionId":"ver","link":"https://example.test/t","sha256":"ab".repeat(32)});
    assert_eq!(project::validate(&config).unwrap(), "pro");
    for origin in [json!("tpl"), json!({"templateId":"tpl","versionId":"ver"}), json!({"templateId":"tpl","versionId":"ver","link":""}),
        json!({"templateId":"tpl","versionId":"ver","link":"l","sha256":"short"}), json!({"templateId":"tpl","versionId":"ver","link":"l","extra":1})] {
        config["template"] = origin;
        assert_eq!(project::validate(&config).unwrap_err().to_string(), "template must record templateId, versionId and link");
    }
}
