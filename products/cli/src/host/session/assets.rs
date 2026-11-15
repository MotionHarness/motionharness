use super::*;
use base64::Engine;

pub(super) fn decode(text: &str) -> Result<Vec<u8>> {
    let text = text
        .chars()
        .filter_map(|c| match c {
            '-' => Some('+'),
            '_' => Some('/'),
            c if c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=') => Some(c),
            _ => None,
        })
        .collect::<String>();
    let config = base64::engine::general_purpose::GeneralPurposeConfig::new()
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent);
    Ok(base64::engine::GeneralPurpose::new(&base64::alphabet::STANDARD, config).decode(text)?)
}

impl Session {
    async fn browser_asset(
        &self,
        bytes: &[u8],
        method: &str,
        thumbnail: bool,
        source_aspect: bool,
    ) -> Result<Value> {
        let (kind, mime) = super::super::assets::identify(bytes)?;
        let options = json!({"base64":base64::engine::general_purpose::STANDARD.encode(bytes),"kind":kind,"mime":mime,"imageTools":format!("{}/api/image-tools",self.base),"audioTools":format!("{}/platform/audio-tools.js",self.base),"thumbnail":thumbnail,"thumbnailFit":if source_aspect {"source"} else {"contain"}});
        let page = self.page(Some((256, 192))).await?;
        let result = async {
            page.goto(format!("{}/discover", self.url)).await?;
            let expression = format!(
                "(async () => {{const tools=await import({});return tools.{}({});}})()",
                serde_json::to_string(&format!("{}/api/browser-assets", self.base))?,
                method,
                serde_json::to_string(&options)?
            );
            browser::evaluate(&page, expression, &self.cancel, Duration::from_secs(20)).await
        }
        .await;
        let _ = page.close().await;
        result
    }
    pub(super) async fn validate_original(&self, bytes: &[u8]) -> Result<()> {
        let (_, mime) = super::super::assets::identify(bytes)?;
        let hash = files::hash(bytes);
        if self.decoded.lock().await.contains(&hash) {
            return Ok(());
        }
        if mime == "image/gif" {
            super::super::assets::gif_timing(bytes)?;
        }
        self.browser_asset(bytes, "validateOriginal", false, false).await?;
        self.decoded.lock().await.insert(hash);
        Ok(())
    }
    pub(super) async fn inspect_original(
        &self,
        bytes: &[u8],
        thumbnail: bool,
        source_aspect: bool,
    ) -> Result<Value> {
        let (_, mime) = super::super::assets::identify(bytes)?;
        let mut info = self
            .browser_asset(bytes, "inspectOriginal", thumbnail, source_aspect)
            .await?;
        if mime == "image/gif" {
            let timing = super::super::assets::gif_timing(bytes)?;
            let frames = timing["ends"].as_array().unwrap().len();
            info["animated"] = json!(frames > 1);
            info["frameCount"] = json!(frames);
            info["duration"] = timing["duration"].clone();
        }
        Ok(info)
    }
    pub(super) async fn asset_edit(
        &self,
        active: &Active,
        operation: &str,
        input: &Value,
    ) -> Result<(Value, Option<Value>)> {
        if operation == "assets/device/use" {
            let (entry, bytes) =
                super::super::device_assets::original(domain::string(&input["assetId"])?.into())
                    .await?;
            self.validate_original(&bytes).await?;
            let reference = entry["reference"].clone();
            let next = domain::commands::apply(
                &active.state["document"],
                &active.state["schema"],
                "library",
                &json!({"operation":"put","reference":reference,"label":entry["label"],"tags":entry["tags"],"expectedRevision":input["expectedRevision"]}),
            )?;
            self.assets
                .lock()
                .await
                .import(&bytes, domain::string(&reference["name"])?)?;
            return Ok((next, Some(reference)));
        }
        let bytes = decode(
            input["base64"]
                .as_str()
                .context("Original bytes required")?,
        )?;
        let name = input["name"].as_str().context("Original name required")?;
        let (kind, _) = super::super::assets::identify(&bytes)?;
        let reference = json!({"$asset":files::hash(&bytes),"kind":kind,"name":Path::new(name).file_name().and_then(|name|name.to_str()).filter(|name|!name.is_empty()).unwrap_or("original")});
        let mut request = json!({"expectedRevision":input["expectedRevision"]});
        let route = match operation {
            "assets/import" => {
                request["operation"] = json!("put");
                request["reference"] = reference.clone();
                for name in ["label", "tags"] {
                    if let Some(value) = input.get(name) {
                        request[name] = value.clone();
                    }
                }
                "library"
            }
            "assets/replace" => {
                let id = domain::string(&input["instanceId"])?;
                let parameter = domain::string(&input["parameter"])?;
                let field = &active.state["schema"]["components"]
                    [domain::string(&active.state["document"]["instances"][id]["componentId"])?]
                    ["parameters"][parameter];
                if field["kind"] != "asset" {
                    bail!("Asset target changed or is not editable");
                }
                if !domain::values::asset_accepts(&field["accept"], &json!(kind)) {
                    bail!("This parameter requires {}", field["accept"]);
                }
                request["instanceId"] = input["instanceId"].clone();
                request["parameter"] = input["parameter"].clone();
                request["value"] = reference.clone();
                "edit"
            }
            "assets/library-replace" => {
                let hash = domain::string(&input["assetId"])?;
                let label = active.state["document"]["assetLibrary"][hash]
                    .get("label")
                    .unwrap_or(&reference["name"]);
                request["operations"] = json!([{ "type":"library","operation":"put","reference":reference,"label":label },{ "type":"library","operation":"replace","assetId":hash,"replacement":reference }]);
                "batch"
            }
            _ => bail!("Unknown asset edit"),
        };
        let next = domain::commands::apply(
            &active.state["document"],
            &active.state["schema"],
            route,
            &request,
        )?;
        self.validate_original(&bytes).await?;
        self.assets.lock().await.import(&bytes, name)?;
        Ok((next, (operation != "assets/replace").then_some(reference)))
    }
}
