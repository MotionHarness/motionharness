use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let manifest_path = root.join("../../package.json");
    let worker_path = root.join("release/software-update.mjs");
    let network_ball_path = root.join("../../packages/ui/src/lib/network-ball.js");
    let media_sources_path = root.join("release/media/sources.json");
    println!("cargo:rerun-if-changed={}", manifest_path.display());
    println!("cargo:rerun-if-changed={}", worker_path.display());
    println!("cargo:rerun-if-changed={}", network_ball_path.display());
    println!("cargo:rerun-if-changed={}", media_sources_path.display());
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(manifest_path).expect("Cannot read root package.json")).expect("Invalid root package.json");
    let repository = manifest["repository"]["url"].as_str()
        .and_then(|url| url.strip_prefix("git+https://github.com/"))
        .and_then(|url| url.strip_suffix(".git"))
        .expect("Root package.json repository.url must be git+https://github.com/<owner>/<name>.git");
    assert!(repository.split('/').count() == 2 && repository.split('/').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))), "Invalid public repository identity");
    println!("cargo:rustc-env=MH_RELEASE_REPOSITORY={repository}");
    let media_sources: serde_json::Value = serde_json::from_slice(&fs::read(media_sources_path).expect("Cannot read media sources.json")).expect("Invalid media sources.json");
    let media_version = media_sources["packageVersion"].as_str().expect("media/sources.json must declare packageVersion");
    assert!(!media_version.is_empty() && !media_version.contains(['\r', '\n']), "Invalid media packageVersion");
    println!("cargo:rustc-env=MH_MEDIA_PACKAGE_VERSION={media_version}");
    let worker = fs::read_to_string(worker_path).expect("Cannot read standalone update worker");
    let marker = "'__MH_RELEASE_REPOSITORY__'";
    assert_eq!(worker.matches(marker).count(), 1, "Update worker repository placeholder drifted");
    let worker = worker.replace(marker, &serde_json::to_string(repository).unwrap());
    let network_ball = fs::read_to_string(network_ball_path).expect("Cannot read network-ball.js");
    let ball_start = network_ball.find("export function createNetworkBall(").expect("network-ball.js must export createNetworkBall");
    let ball_fn = network_ball[ball_start + "export ".len()..].trim_end();
    let ball_marker = "'__MH_NETWORK_BALL__'";
    assert_eq!(worker.matches(ball_marker).count(), 1, "Update worker network ball placeholder drifted");
    let worker = worker.replace(ball_marker, &serde_json::to_string(ball_fn).unwrap());
    fs::write(PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("software-update.mjs"), worker).expect("Cannot generate standalone update worker");
    println!("cargo:rerun-if-env-changed=MH_RELEASE_CHANNEL");
    let channel = env::var("MH_RELEASE_CHANNEL").unwrap_or_else(|_| "development".into());
    assert!(matches!(channel.as_str(), "development" | "stable"), "Invalid release channel");
    println!("cargo:rustc-env=MH_RELEASE_CHANNEL={channel}");
    println!("cargo:rerun-if-env-changed=MH_TELEMETRY_ENDPOINT");
    let endpoint = env::var("MH_TELEMETRY_ENDPOINT").unwrap_or_default();
    assert!(!endpoint.contains(['\r', '\n']), "Invalid telemetry endpoint");
    println!("cargo:rustc-env=MH_TELEMETRY_DEFAULT_ENDPOINT={endpoint}");
    println!("cargo:rerun-if-env-changed=MH_API_BASE_URL");
    let api = env::var("MH_API_BASE_URL").unwrap_or_default();
    assert!(!api.contains(['\r', '\n']), "Invalid API base URL");
    println!("cargo:rustc-env=MH_API_DEFAULT_BASE_URL={api}");
    println!("cargo:rerun-if-env-changed=MH_HUB_SITE_URL");
    let hub_site = env::var("MH_HUB_SITE_URL").unwrap_or_default();
    assert!(!hub_site.contains(['\r', '\n']), "Invalid Hub site URL");
    println!("cargo:rustc-env=MH_HUB_DEFAULT_SITE_URL={hub_site}");
    println!("cargo:rerun-if-env-changed=MH_COMMUNITY_CONFIG_URL");
    let community = env::var("MH_COMMUNITY_CONFIG_URL").unwrap_or_default();
    assert!(!community.contains(['\r', '\n']), "Invalid community config URL");
    println!("cargo:rustc-env=MH_COMMUNITY_DEFAULT_CONFIG_URL={community}");
    println!("cargo:rustc-check-cfg=cfg(mh_embedded)");
    println!("cargo:rerun-if-env-changed=MH_RESOURCE_ARCHIVE");
    println!("cargo:rerun-if-env-changed=MH_RESOURCE_INDEX");
    let archive = env::var_os("MH_RESOURCE_ARCHIVE");
    let index = env::var_os("MH_RESOURCE_INDEX");
    match (archive, index) {
        (Some(archive), Some(index)) => {
            let archive = PathBuf::from(archive);
            let index = PathBuf::from(index);
            assert!(archive.is_absolute() && index.is_absolute(), "Resource inputs must be absolute paths");
            println!("cargo:rerun-if-changed={}", archive.display());
            println!("cargo:rerun-if-changed={}", index.display());
            let bytes = fs::read(&archive).expect("Cannot read embedded resource archive");
            assert!(!bytes.is_empty(), "Embedded resource archive is empty");
            let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
            fs::write(out.join("runtime.tar.gz"), &bytes).unwrap();
            fs::copy(index, out.join("runtime-index.json")).expect("Cannot read resource index");
            println!("cargo:rustc-env=MH_RESOURCE_SHA256={:x}", Sha256::digest(&bytes));
            println!("cargo:rustc-cfg=mh_embedded");
        }
        (None, None) if env::var("PROFILE").as_deref() == Ok("debug") => {}
        _ => panic!("Release builds require MH_RESOURCE_ARCHIVE and MH_RESOURCE_INDEX; use pnpm release:cli"),
    }
}
