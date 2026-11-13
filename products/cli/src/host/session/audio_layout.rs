use super::*;

impl Session {
    pub(super) async fn store_audio_layout(&self, input: &Value) -> Result<Value> {
        // This lock is deliberately independent of document mutation/save.
        let _write = self.audio_layout_write.lock().await;
        self.assert_writer().await?;
        let active = self.active.read().await;
        let config = &active.as_ref().context("Composition is preparing")?.state["schema"];
        let layout = super::super::audio_layout::for_config(input, config)
            .context("Audio changed; inspect its latest layout before saving")?;
        drop(active);
        let root = self.root.clone(); let stored = layout.clone();
        tokio::task::spawn_blocking(move || files::atomic_json(&root.join(super::super::audio_layout::FILE), &stored)).await??;
        *self.audio_layout.write().await = Some(layout.clone());
        Ok(layout)
    }

}
