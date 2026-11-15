use super::{files, process};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

pub fn package_root(from: &Path, name: &str) -> Result<PathBuf> {
    for ancestor in from.ancestors() {
        let candidate = ancestor.join("node_modules").join(name);
        if candidate.join("package.json").is_file() {
            let candidate = std::fs::canonicalize(candidate)?;
            if files::json(&candidate.join("package.json"))?["name"] == name {
                return Ok(candidate);
            }
        }
    }
    bail!("Missing installed host dependency: {name}")
}
fn toolchain(root: &Path) -> Result<Value> {
    let builder = package_root(root, "@motionharness/builder")?;
    let manifest = files::json(&builder.join("package.json"))?;
    let mut versions = json!({"builder":manifest["version"]});
    for (key, name) in [
        ("sdk", "@motionharness/sdk"),
        ("react", "react"),
        ("reactDom", "react-dom"),
        ("typescript", "typescript"),
        ("reactTypes", "@types/react"),
        ("reactDomTypes", "@types/react-dom"),
        ("vite", "vite"),
        ("core", "@motionharness/core"),
        ("projectFormat", "@motionharness/project-format"),
    ] {
        let directory = package_root(&builder, name)?;
        let installed = files::json(&directory.join("package.json"))?;
        let version = installed["version"]
            .as_str()
            .context("Invalid host package version")?;
        if version.split('.').count() < 3 {
            bail!("Invalid host version: {name}");
        }
        if let Some(wanted) = manifest["dependencies"][name].as_str() {
            if wanted
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'.')
                && wanted != version
            {
                bail!("Host {name} version differs from Builder");
            }
        }
        versions[key] = json!(version);
        if key == "sdk" {
            let exports = installed["exports"]
                .as_object()
                .context("SDK root declarations are absent")?;
            for (name, entry) in exports {
                let entry = entry.as_object().context("Unsupported SDK exports")?;
                if entry
                    .keys()
                    .any(|key| !["types", "import"].contains(&key.as_str()))
                    || !entry
                        .get("types")
                        .and_then(Value::as_str)
                        .is_some_and(|path| path.ends_with(".d.ts"))
                {
                    bail!("SDK {name} has unsupported exports");
                }
                for (kind, path) in entry {
                    let path = path.as_str().context("Invalid SDK export")?;
                    if kind == "import" && !path.ends_with(".js") {
                        bail!("SDK runtime entry escapes its package");
                    }
                    let target = std::fs::canonicalize(directory.join(path))?;
                    if !target.starts_with(&directory) {
                        bail!("SDK export escapes its package");
                    }
                }
            }
            if !exports
                .get(".")
                .is_some_and(|entry| entry["import"].is_string())
            {
                bail!("SDK authoring runtime is absent");
            }
        }
    }
    Ok(
        json!({"versions":versions,"validation":"installed-versions-and-sdk-declarations","buildValidated":false}),
    )
}
/// Resolve the package from the project's import context rather than assuming a
/// pnpm store layout or confusing the host's SDK with the author's dependency.
async fn project_sdk(project: &Path) -> Result<Value> {
    let project = std::fs::canonicalize(project)?;
    let config_path = if project.join("mh.json").exists() { project.join("mh.json") } else { project.join("vmg.json") };
    if config_path.exists() {
        let config = files::json(&config_path)?;
        if super::domain::project::validate(&config)? == "standard" {
            let snapshot=super::workspace::Snapshot::read(&project)?;
            return Ok(json!({"directory":project,"projectType":"standard","entry":config["entry"],"dependencies":{"required":super::workspace::needs_dependencies(&snapshot)?,"prepared":super::workspace::verify_dependencies(&project,&snapshot).is_ok()},"buildValidated":false}));
        }
    }
    let cancel = CancellationToken::new();
    let script = r#"
import {realpathSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const runtimeEntry=realpathSync(fileURLToPath(import.meta.resolve('@motionharness/sdk')));
let directory=dirname(runtimeEntry);
while(true){
  let manifest;try{manifest=JSON.parse(readFileSync(join(directory,'package.json'),'utf8'));}catch{}
  if(manifest?.name==='@motionharness/sdk'){process.stdout.write(JSON.stringify({directory,runtimeEntry}));break;}
  const parent=dirname(directory);if(parent===directory)throw new Error('Resolved SDK entry has no package manifest');directory=parent;
}
"#;
    let output = process::run("node", &["--input-type=module".into(),"--eval".into(),script.into()], &project, None, &cancel, Duration::from_secs(10)).await
        .context("Cannot resolve the project's @motionharness/sdk; run pnpm install --ignore-workspace --ignore-scripts in the project and retry mh doctor --project <directory>")?;
    let resolved: Value = serde_json::from_slice(&output)?;
    let directory = PathBuf::from(resolved["directory"].as_str().context("Missing resolved SDK directory")?);
    let installed = files::json(&directory.join("package.json"))?;
    let exports = installed["exports"].as_object().context("Project SDK has no public exports; install a supported SDK")?;
    let mut declarations = serde_json::Map::new();
    for (name, entry) in exports {
        let types = entry["types"].as_str().with_context(|| format!("Project SDK export {name} has no types entry; reinstall the SDK"))?;
        let path = std::fs::canonicalize(directory.join(types)).with_context(|| format!("Project SDK declaration missing: {name} -> {types}; reinstall the SDK"))?;
        if !path.starts_with(&directory) || !path.is_file() { bail!("Project SDK declaration escapes its package or is not a file: {name}"); }
        declarations.insert(name.clone(),json!(path));
    }
    if !declarations.contains_key(".") { bail!("Project SDK has no root types entry; reinstall the SDK"); }
    let matching = installed["version"] == env!("CARGO_PKG_VERSION");
    Ok(json!({"directory":project,"sdk":{"version":installed["version"],"packagePath":directory,"runtimeEntry":resolved["runtimeEntry"],"types":declarations},
        "compatibility":{"status":if matching {"matching-version"} else {"unverified"},"cliVersion":env!("CARGO_PKG_VERSION"),
            "basis":"Resolved import entry and public type files exist. Matching versions are recommended; different version numbers alone do not establish incompatibility. Build and preview verify runtime behavior.","buildValidated":false}}))
}

/// Chrome on Windows does not print `--version` reliably, so only Unix asks.
async fn browser_version(path: &Path, timeout: Duration) -> Option<String> {
    if cfg!(windows) { return None; }
    let output = process::run(path.to_str()?, &["--version".into()], path.parent()?, None, &CancellationToken::new(), timeout).await.ok()?;
    let version = String::from_utf8(output).ok()?.lines().next()?.trim().to_owned();
    (!version.is_empty() && version.len() <= 128).then_some(version)
}
async fn browser(found: Result<super::browser::Discovered>, timeout: Duration) -> Value {
    match found {
        Ok(found) => json!({"executable":found.path,"source":found.source,"version":browser_version(&found.path,timeout).await}),
        Err(error) => json!({"executable":null,"error":format!("{error:#}")}),
    }
}

pub fn run(project: Option<&Path>) -> Result<()> {
    let resources = crate::runtime_resources::locate(Instant::now() + Duration::from_secs(120))?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result=runtime.block_on(async{
        let cancel=CancellationToken::new();
        let node=process::run("node",&["--version".into()],&resources.root,None,&cancel,Duration::from_secs(10)).await?;
        let node=String::from_utf8(node)?.trim().trim_start_matches('v').to_owned();
        let host=toolchain(&resources.root)?;
        let parts=node.split('.').map(str::parse::<u32>).collect::<std::result::Result<Vec<_>,_>>()?;
        let ok=parts.len()>=2&&(parts[0]>22||parts[0]==22&&parts[1]>=15);
        let mut result=json!({"ok":ok,"resources":resources,"environment":{"node":node},"host":host,"buildValidated":false});
        result["exportCapabilities"] = super::encoders::capabilities(&resources.root).await;
        result["mediaTools"] = json!({
            "ffmpeg":crate::media_tools::executable("ffmpeg")?.to_string_lossy(),
            "ffprobe":crate::media_tools::executable("ffprobe")?.to_string_lossy(),
            "sources":if resources.source=="embedded" && resources.root.join("licenses/media").is_dir() {Some(resources.root.join("licenses/media"))} else {None},
        });
        if let Some(project)=project {
            match project_sdk(project).await {
                Ok(diagnostic)=>result["project"]=diagnostic,
                Err(error)=>{result["ok"]=json!(false);result["project"]=json!({"directory":project,"error":format!("{error:#}"),"buildValidated":false});}
            }
        }
        anyhow::Ok(result)
    });
    let mut value = match result {
        Ok(value) => value,
        Err(error) => {
            json!({"ok":false,"resources":resources,"error":format!("{error:#}"),"buildValidated":false})
        }
    };
    value["browser"] = runtime.block_on(browser(super::browser::discover(), Duration::from_secs(5)));
    if value["browser"]["executable"].is_null() { value["ok"] = json!(false); }
    value["cli"] = json!({"version":env!("CARGO_PKG_VERSION"),"executable":std::env::current_exe()?});
    // Reuse the daemon's host fingerprint: a development host and a released
    // package can have the same version without containing the same runtime.
    match crate::bridge::runtime_identity() {
        Ok(identity) => value["cli"]["hostIdentity"] = json!(identity),
        Err(error) => value["cli"]["identityError"] = json!(format!("{error:#}")),
    }
    crate::cli::output(&value)?;
    if value["ok"] != true {
        bail!("Installed toolchain validation failed");
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn resolves_project_symlinks_and_reports_actual_type_entries_without_installing() {
        let temp=tempfile::tempdir().unwrap();let root=temp.path();
        let package=root.join("store/sdk");let modules=root.join("project/node_modules/@motionharness");
        std::fs::create_dir_all(package.join("dist")).unwrap();std::fs::create_dir_all(&modules).unwrap();
        std::fs::write(package.join("package.json"),r#"{"name":"@motionharness/sdk","version":"0.0.1","type":"module","exports":{".":{"types":"./dist/index.d.ts","import":"./dist/index.js"}}}"#).unwrap();
        std::fs::write(package.join("dist/index.js"),"export {};").unwrap();std::fs::write(package.join("dist/index.d.ts"),"export {};").unwrap();
        std::os::unix::fs::symlink(&package,modules.join("sdk")).unwrap();
        let found=project_sdk(&root.join("project")).await.unwrap();
        assert_eq!(found["sdk"]["packagePath"],json!(std::fs::canonicalize(&package).unwrap()));
        assert_eq!(found["sdk"]["version"],"0.0.1");assert_eq!(found["compatibility"]["status"],"unverified");
        assert!(found["sdk"]["types"]["."].as_str().unwrap().ends_with("/dist/index.d.ts"));
        std::fs::remove_file(package.join("dist/index.d.ts")).unwrap();
        assert!(project_sdk(&root.join("project")).await.unwrap_err().to_string().contains("declaration missing"));
        std::fs::remove_file(modules.join("sdk")).unwrap();
        assert!(project_sdk(&root.join("project")).await.unwrap_err().to_string().contains("Cannot resolve"));
        assert!(!root.join("project/pnpm-lock.yaml").exists());
    }
    #[tokio::test]
    async fn incomplete_config_reports_the_file_error_without_suggesting_a_pro_sdk() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("mh.json"), "{\"unfinished\":").unwrap();
        let error = project_sdk(temp.path()).await.unwrap_err().to_string();
        assert!(error.contains("Invalid JSON"), "{error}");
        assert!(error.contains("mh.json"), "{error}");
        assert!(!error.contains("SDK"), "{error}");
    }
    #[tokio::test]
    async fn reports_browser_source_version_or_actionable_error() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let script = |name: &str, body: &str| {
            let path = temp.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let found = |path: PathBuf| Ok(super::super::browser::Discovered { path, source: "PATH" });
        let chrome = script("chrome", "echo 'Google Chrome 131.0.6778.86 '");
        let report = browser(found(chrome.clone()), Duration::from_secs(5)).await;
        assert_eq!(report, json!({"executable":chrome,"source":"PATH","version":"Google Chrome 131.0.6778.86"}));
        let hung = script("hung", "sleep 5");
        assert_eq!(browser(found(hung), Duration::from_millis(200)).await["version"], Value::Null, "A slow browser only loses its version");
        let report = browser(Err(anyhow::anyhow!("MH_BROWSER_PATH is not an executable Chrome, Chromium or Edge file: nope")), Duration::from_secs(5)).await;
        assert!(report["executable"].is_null() && report["error"].as_str().unwrap().contains("MH_BROWSER_PATH"));
    }

}
