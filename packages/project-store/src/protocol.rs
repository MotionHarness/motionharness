use anyhow::{bail, ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

pub const BUILD_ARTIFACT_VERSION: u32 = 1;
pub const RUNTIME_ENTRY_VERSION: &str = "core-frame-session-v1";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectType {
    Standard,
    Pro,
}

impl ProjectType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Pro => "pro",
        }
    }

    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "standard" => Ok(Self::Standard),
            "pro" => Ok(Self::Pro),
            other => bail!("Unsupported project type: {other}"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BuilderKind {
    #[serde(rename = "rust-rolldown")]
    RustRolldown,
    #[serde(rename = "vite-compat")]
    ViteCompat,
}

impl BuilderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RustRolldown => "rust-rolldown",
            Self::ViteCompat => "vite-compat",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlphaMode {
    #[default]
    None,
    Straight,
}

impl AlphaMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Straight => "straight",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SubprojectId(String);

impl SubprojectId {
    pub fn new(id: impl Into<String>) -> Result<Self> {
        let id = id.into();
        ensure!(!id.trim().is_empty(), "Subproject ID must not be empty");
        Ok(Self(id))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildAssetEntry {
    pub reference: Value,
    pub file: String,
    pub mime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildArtifactEntries {
    pub frame: String,
    pub capture: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discovery: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildArtifactManifest {
    pub version: u32,
    pub project_type: ProjectType,
    pub build_id: String,
    pub cache_key: String,
    pub source_hash: String,
    pub builder: BuilderKind,
    pub builder_version: String,
    pub runtime_entry_version: String,
    pub directory: PathBuf,
    pub config: Value,
    pub styles: Vec<String>,
    pub assets: Vec<BuildAssetEntry>,
    pub entries: BuildArtifactEntries,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub standard_audio_mutable: Option<bool>,
}

impl BuildArtifactManifest {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.version == BUILD_ARTIFACT_VERSION,
            "Unsupported build artifact version: {}",
            self.version
        );
        ensure!(!self.build_id.is_empty(), "Missing buildId in artifact manifest");
        ensure!(!self.cache_key.is_empty(), "Missing cacheKey in artifact manifest");
        ensure!(!self.source_hash.is_empty(), "Missing sourceHash in artifact manifest");
        ensure!(
            self.directory.join(&self.entries.frame).is_file(),
            "Missing compiled frame entry: {}",
            self.entries.frame
        );
        ensure!(
            self.directory.join(&self.entries.capture).is_file(),
            "Missing compiled capture entry: {}",
            self.entries.capture
        );
        if self.project_type == ProjectType::Pro {
            let discovery = self
                .entries
                .discovery
                .as_deref()
                .ok_or_else(|| anyhow::anyhow!("Pro artifact missing discovery entry"))?;
            ensure!(
                self.directory.join(discovery).is_file(),
                "Missing compiled discovery entry: {discovery}"
            );
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditOperation {
    pub subproject_id: SubprojectId,
    pub expected_revision: u64,
    pub command: String,
    pub request: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditReceipt {
    pub subproject_id: SubprojectId,
    pub project_type: ProjectType,
    pub revision: u64,
    pub document_hash: String,
    pub document: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRequest {
    pub subproject_id: SubprojectId,
    pub build_id: String,
    pub revision: u64,
    pub request_id: u64,
    pub playhead_id: String,
    pub time: f64,
    pub width: u32,
    pub height: u32,
    pub alpha: AlphaMode,
}

impl FrameRequest {
    pub fn validate(&self) -> Result<()> {
        ensure!(!self.build_id.is_empty(), "FrameRequest build_id must not be empty");
        ensure!(
            !self.playhead_id.trim().is_empty(),
            "FrameRequest playhead_id must not be empty"
        );
        ensure!(
            self.time.is_finite() && self.time >= 0.0,
            "FrameRequest time must be finite and non-negative"
        );
        ensure!(
            self.width > 0 && self.height > 0,
            "FrameRequest dimensions must be positive"
        );
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameReceiptMetadata {
    pub subproject_id: SubprojectId,
    pub build_id: String,
    pub revision: u64,
    pub request_id: u64,
    pub playhead_id: String,
    pub time: f64,
    pub width: u32,
    pub height: u32,
    pub alpha: AlphaMode,
    pub capture_ms: f64,
    pub total_ms: f64,
    pub session_reused: bool,
    pub scene_reused: bool,
    pub metrics: Value,
}
