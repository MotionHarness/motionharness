use super::{
    assets::Assets,
    domain,
    files::{self, ProjectWriter},
};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};

fn root() -> Result<PathBuf> {
    let path = match std::env::var_os("MH_DEVICE_LIBRARY_PATH") {
        Some(path) => PathBuf::from(path),
        None => crate::platform::user_directory("device-assets", ".mh/device-assets")?,
    };
    Ok(if path.is_absolute() {
        path
    } else {
        std::env::current_dir()?.join(path)
    })
}
fn read(root: &std::path::Path) -> Result<Value> {
    let value = match fs::read(root.join("favorites.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(error) => return Err(error.into()),
    };
    domain::values::library(&value)?;
    Ok(value)
}
async fn transact<T: Send + 'static>(
    work: impl FnOnce(&std::path::Path, &mut Value, &mut Assets) -> Result<T> + Send + 'static,
) -> Result<T> {
    let root = root()?;
    tokio::task::spawn_blocking(move || {
        fs::create_dir_all(&root)?;
        let deadline = Instant::now() + Duration::from_secs(10);
        let _writer = loop {
            match ProjectWriter::acquire(&root) {
                Ok(writer) => break writer,
                Err(error) => {
                    if !error.to_string().contains("already managed") || Instant::now() >= deadline
                    {
                        return Err(error);
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        };
        let mut data = read(&root)?;
        let mut assets = Assets::open(&root)?;
        work(&root, &mut data, &mut assets)
    })
    .await?
}
pub async fn list() -> Result<Value> {
    let root = root()?;
    tokio::task::spawn_blocking(move || {
        Ok(Value::Array(
            domain::object(&read(&root)?)?.values().cloned().collect(),
        ))
    })
    .await?
}
pub async fn put(bytes: axum::body::Bytes, name: String, label: Option<Value>, tags: Value) -> Result<Value> {
    transact(move|root,data,assets|{
        let reference=assets.import(&bytes,&name)?;let(_,mime)=assets.read(&reference)?;let hash=domain::string(&reference["$asset"])?;
        let previous=&data[hash];let entry=json!({"reference":reference,"label":previous.get("label").or(label.as_ref()).unwrap_or(&reference["name"]),"tags":previous.get("tags").unwrap_or(&tags),"mime":mime,"bytes":bytes.len()});
        data[hash]=entry.clone();domain::values::library(data)?;files::atomic_json(&root.join("favorites.json"),data)?;Ok(entry)
    }).await
}
pub async fn update(hash: String, change: Value) -> Result<Value> {
    transact(move |root, data, _| {
        let entry = data
            .get_mut(&hash)
            .context("Device favorite no longer exists")?;
        for name in ["label", "tags"] {
            if let Some(value) = change.get(name) {
                entry[name] = value.clone();
            }
        }
        let entry = entry.clone();
        domain::values::library(data)?;
        files::atomic_json(&root.join("favorites.json"), data)?;
        Ok(entry)
    })
    .await
}
pub async fn remove(hash: String) -> Result<()> {
    transact(move |root, data, assets| {
        if data.as_object_mut().unwrap().shift_remove(&hash).is_none() {
            bail!("Device favorite no longer exists");
        }
        files::atomic_json(&root.join("favorites.json"), data)?;
        assets.collect(&domain::object(data)?.keys().cloned().collect())?;
        match fs::remove_file(root.join(".mh/objects").join(&hash)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        Ok(())
    })
    .await
}
pub async fn original(hash: String) -> Result<(Value, Vec<u8>)> {
    transact(move |_, data, assets| {
        let entry = data
            .get(&hash)
            .context("Device favorite no longer exists")?
            .clone();
        let (bytes, _) = assets.read(&entry["reference"])?;
        Ok((entry, bytes))
    })
    .await
}
