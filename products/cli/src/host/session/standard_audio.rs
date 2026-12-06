//! Standard audio edits update mh.json, not a Studio-only playback overlay.
use super::*;
impl Session {
    pub(super) async fn commit_standard_audio_edit(&self, active: &Active, next: Value, history: domain::undo::History) -> Result<()> {
        if !active.snapshot.matches_workspace(&self.root)? { bail!("Source changed; inspect before editing audio"); }
        let config = domain::standard::audio_config(&active.state["schema"], &next)?;
        let mut sources = active.snapshot.files.to_vec();
        let source = sources.iter_mut().find(|source| source.path == "mh.json").context("Missing mh.json")?;
        let expected_config = files::hash(&source.bytes);
        source.bytes = (serde_json::to_string_pretty(&config)? + "\n").into_bytes();
        let snapshot = Snapshot::from_files(sources)?;
        let epoch = self.source_epoch.load(Ordering::SeqCst);
        let same_sources = active.state["document"]["audio"].as_array().zip(next["audio"].as_array())
            .is_some_and(|(before, after)| before.len() == after.len() && before.iter().zip(after).all(|(a,b)| a["src"] == b["src"] && a["stream"] == b["stream"]));
        let (mut state, snapshot) = if active.state["standardAudioMutable"] == true && same_sources {
            // Compiled media URLs stay immutable. Playback/export overlay the
            // authoritative document parameters onto those original sources.
            let mut state = active.state.clone();
            state["schema"] = config;
            state["sourceHash"] = json!(snapshot.hash);
            (state, snapshot)
        } else {
            let candidate = self.prepare(snapshot, epoch).await?;
            (candidate.state, candidate.snapshot)
        };
        domain::standard::validate(&next, &state["schema"])?;
        self.assert_writer().await?;
        // Publish the saved snapshot under the same lock used by watcher
        // reconciliation, so our own config write cannot start another build.
        let mut published = self.active.write().await;
        if !active.snapshot.matches_workspace(&self.root)? { bail!("Source changed during audio edit; candidate discarded"); }
        let hash = self.saved(self.recovery.commit_standard_audio(&snapshot,
            &state["schema"], &next, &active.document_hash, &expected_config))?;
        state["sourceRevision"] = json!(epoch);
        state["document"] = next;
        *self.undo.lock().await = history;
        *published = Some(Active { state, snapshot, document_hash: hash });
        drop(published);
        *self.latest.lock().await = None;
        *self.pending.lock().await = None;
        *self.error.write().await = None;
        Ok(())
    }
}
