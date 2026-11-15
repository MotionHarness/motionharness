use super::process;
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

/// One request per child, no resident JavaScript service or business bridge.
pub async fn compile(
    runtime: &Path,
    operation: &str,
    options: Value,
    cancel: &CancellationToken,
) -> Result<Value> {
    let entry = runtime.join("node/build-tool.mjs");
    let bytes = process::run(
        "node",
        &[entry.to_string_lossy().into_owned()],
        runtime,
        Some(serde_json::to_vec(
            &json!({"version":1,"operation":operation,"options":options,
                "communityConfigUrl":std::env::var("MH_COMMUNITY_CONFIG_URL")
                    .unwrap_or_else(|_| env!("MH_COMMUNITY_DEFAULT_CONFIG_URL").into())}),
        )?),
        cancel,
        Duration::from_secs(120),
    )
    .await?;
    let response: Value = serde_json::from_slice(&bytes)?;
    if response["version"] != 1 {
        bail!("Incompatible build tool protocol");
    }
    if let Some(version) = response["nodeVersion"].as_str() { crate::telemetry::node_version(version); }
    if let Some(error) = response["error"].as_str() {
        bail!("{error}");
    }
    if response.get("result").is_none() {
        bail!("Build tool returned no result");
    }
    Ok(response["result"].clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_unknown_operations_and_protocol_versions() -> Result<()> {
        let runtime = Path::new(env!("CARGO_MANIFEST_DIR"));
        let cancel = CancellationToken::new();
        let error = compile(runtime, "not-a-build", json!({}), &cancel)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("Unknown build operation"));
        let output = process::run(
            "node",
            &[runtime
                .join("node/build-tool.mjs")
                .to_string_lossy()
                .into_owned()],
            runtime,
            Some(br#"{"version":999,"operation":"platform","options":{}}"#.to_vec()),
            &cancel,
            Duration::from_secs(10),
        )
        .await?;
        let result: Value = serde_json::from_slice(&output)?;
        assert!(result["error"]
            .as_str()
            .unwrap()
            .contains("Incompatible build tool protocol"));
        Ok(())
    }
}
