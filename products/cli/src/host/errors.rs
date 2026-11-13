use mh_edit_kernel::errors::response as kernel_response;

pub fn response(error: &anyhow::Error) -> serde_json::Value {
    let mut value = kernel_response(error);
    if let Some(code) = super::preview::error_code(error) {
        value["errorCode"] = serde_json::json!(code);
    }
    value
}
