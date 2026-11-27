use super::*;

impl Session {
    pub(super) async fn store_audio_layout(&self, input: &Value) -> Result<Value> {
        // This lock is deliberately independent of document mutation/save.
        let _write = self.audio_layout_write.lock().await;
        self.assert_writer().await?;
        let layout = super::super::audio_layout::portable(input)
            .context("Invalid audio layout; send version 2 with a key and row for each sound")?;
        let root = self.root.clone(); let stored = layout.clone();
        tokio::task::spawn_blocking(move || -> Result<()> {
            files::atomic_json(&root.join(super::super::audio_layout::LAYOUT_FILE), &stored)?;
            // The per-clip layout now carries these rows; drop the legacy copy.
            match fs::remove_file(root.join(super::super::audio_layout::FILE)) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
                _ => Ok(()),
            }
        }).await??;
        *self.audio_layout.write().await = Some(layout.clone());
        *self.standard_audio_layout.write().await = None;
        Ok(layout)
    }

}
