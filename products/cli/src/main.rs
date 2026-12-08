use mh_cli_core::build_info::BuildInfo;

#[cfg(mh_embedded)]
fn embedded_payload() -> Option<mh_cli_core::build_info::EmbeddedPayload> {
    Some(mh_cli_core::build_info::EmbeddedPayload {
        archive: include_bytes!(concat!(env!("OUT_DIR"), "/runtime.tar.gz")),
        index: include_bytes!(concat!(env!("OUT_DIR"), "/runtime-index.json")),
        sha256: env!("MH_RESOURCE_SHA256"),
    })
}

#[cfg(not(mh_embedded))]
fn embedded_payload() -> Option<mh_cli_core::build_info::EmbeddedPayload> {
    None
}

#[cfg(mh_embedded)]
fn dev_cli_root() -> Option<&'static str> {
    None
}

#[cfg(not(mh_embedded))]
fn dev_cli_root() -> Option<&'static str> {
    Some(env!("CARGO_MANIFEST_DIR"))
}

fn main() {
    mh_cli_core::main_with_build_info(BuildInfo {
        cli_version: env!("CARGO_PKG_VERSION"),
        release_channel: env!("MH_RELEASE_CHANNEL"),
        telemetry_default_endpoint: env!("MH_TELEMETRY_DEFAULT_ENDPOINT"),
        api_default_base_url: env!("MH_API_DEFAULT_BASE_URL"),
        hub_default_site_url: env!("MH_HUB_DEFAULT_SITE_URL"),
        community_default_config_url: env!("MH_COMMUNITY_DEFAULT_CONFIG_URL"),
        repository: env!("MH_RELEASE_REPOSITORY"),
        media_package_version: env!("MH_MEDIA_PACKAGE_VERSION"),
        software_update_worker: include_str!(concat!(env!("OUT_DIR"), "/software-update.mjs")),
        dev_cli_root: dev_cli_root(),
        embedded: embedded_payload(),
    });
}
