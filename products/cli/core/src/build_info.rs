use std::sync::OnceLock;

#[derive(Clone, Copy)]
pub struct EmbeddedPayload {
    pub archive: &'static [u8],
    pub index: &'static [u8],
    pub sha256: &'static str,
}

#[derive(Clone, Copy)]
pub struct BuildInfo {
    pub cli_version: &'static str,
    pub release_channel: &'static str,
    pub telemetry_default_endpoint: &'static str,
    pub api_default_base_url: &'static str,
    pub hub_default_site_url: &'static str,
    pub community_default_config_url: &'static str,
    pub repository: &'static str,
    pub media_package_version: &'static str,
    pub software_update_worker: &'static str,
    pub dev_cli_root: Option<&'static str>,
    pub embedded: Option<EmbeddedPayload>,
}

static BUILD_INFO: OnceLock<BuildInfo> = OnceLock::new();

pub fn init(info: BuildInfo) {
    let _ = BUILD_INFO.set(info);
}

#[cfg(test)]
fn default_build_info() -> BuildInfo {
    BuildInfo {
        cli_version: env!("CARGO_PKG_VERSION"),
        release_channel: "development",
        telemetry_default_endpoint: "",
        api_default_base_url: "",
        hub_default_site_url: "",
        community_default_config_url: "",
        repository: "MotionHarness/motionharness",
        media_package_version: "1.0.0",
        software_update_worker: include_str!("../../release/software-update.mjs"),
        dev_cli_root: Some(concat!(env!("CARGO_MANIFEST_DIR"), "/..")),
        embedded: None,
    }
}

#[cfg(not(test))]
fn default_build_info() -> BuildInfo {
    BuildInfo {
        cli_version: env!("CARGO_PKG_VERSION"),
        release_channel: "development",
        telemetry_default_endpoint: "",
        api_default_base_url: "",
        hub_default_site_url: "",
        community_default_config_url: "",
        repository: "MotionHarness/motionharness",
        media_package_version: "1.0.0",
        software_update_worker: "",
        dev_cli_root: None,
        embedded: None,
    }
}

pub fn get() -> &'static BuildInfo {
    BUILD_INFO.get_or_init(default_build_info)
}

pub fn cli_version() -> &'static str {
    get().cli_version
}

pub fn is_embedded() -> bool {
    get().embedded.is_some()
}
