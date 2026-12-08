use mh_edit_kernel::errors::response as kernel_response;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "errorCode", rename_all = "snake_case")]
pub enum StudioOpenFailure {
    StudioBrowserUnavailable { error: String, url: String },
    StudioLocalNetworkDenied {
        error: String,
        retry: String,
        #[serde(rename = "retryShell", skip_serializing_if = "Option::is_none")]
        retry_shell: Option<String>,
    },
}

impl StudioOpenFailure {
    pub(super) fn browser(error: impl std::fmt::Display, url: &str) -> Self {
        Self::StudioBrowserUnavailable {
            error: format!("{error:#}. Studio URL: {url}"),
            url: url.to_owned(),
        }
    }

    pub fn text(&self) -> String {
        match self {
            Self::StudioBrowserUnavailable { error, .. } => error.clone(),
            Self::StudioLocalNetworkDenied { error, retry, retry_shell } => {
                let shell = if retry_shell.is_some() { "PowerShell" } else { "terminal" };
                format!("{error}\n\nOpen Studio from your own {shell}:\n{retry}")
            }
        }
    }
}

impl std::fmt::Display for StudioOpenFailure {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::StudioBrowserUnavailable { error, .. } | Self::StudioLocalNetworkDenied { error, .. } =>
                out.write_str(error),
        }
    }
}

impl std::error::Error for StudioOpenFailure {}

pub fn response(error: &anyhow::Error) -> serde_json::Value {
    if let Some(failure) = error.downcast_ref::<StudioOpenFailure>() {
        return json!(failure);
    }
    let mut value = kernel_response(error);
    #[cfg(feature = "auth")]
    if let Some(failure) = error.downcast_ref::<crate::auth::Failure>() {
        value["errorCode"] = json!(failure.code);
        value["message"] = json!(failure.studio_message());
    }
    if let Some(code) = super::preview::error_code(error) {
        value["errorCode"] = serde_json::json!(code);
    }
    value
}
