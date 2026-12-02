//! Only closed projects' edit history lives here. Never retain a Session, its
//! Chrome, a writer lock, or build data after retiring the project runtime.
use super::*;

const CACHE_LIMIT: usize = 64 * 1024 * 1024;

struct CachedHistory {
    history: domain::undo::History,
    document_hash: String,
    schema_hash: String,
    bytes: usize,
    used: u64,
}
pub(super) struct HistoryCache {
    entries: HashMap<PathBuf, CachedHistory>,
    bytes: usize,
    limit: usize,
    clock: u64,
}
impl Default for HistoryCache {
    fn default() -> Self {
        Self { entries: HashMap::new(), bytes: 0, limit: CACHE_LIMIT, clock: 0 }
    }
}
impl HistoryCache {
    pub(super) fn is_empty(&self) -> bool { self.entries.is_empty() }
    pub(super) fn status(&self) -> Value {
        json!({"projects":self.entries.len(),"estimatedBytes":self.bytes,"limitBytes":self.limit})
    }
    fn remove(&mut self, root: &Path) -> Option<CachedHistory> {
        let entry = self.entries.remove(root)?;
        self.bytes -= entry.bytes;
        Some(entry)
    }
    fn store(&mut self, root: &Path, document_hash: String, schema_hash: String, history: domain::undo::History) {
        self.remove(root);
        if history.read() == json!({"undo":0,"redo":0}) { return; }
        let bytes = history.estimated_memory_bytes() + std::mem::size_of::<CachedHistory>()
            + root.as_os_str().len() * 2 + document_hash.capacity() + schema_hash.capacity() + 128;
        // Active histories retain the kernel's existing 100-step policy. Only
        // inactive entries compete for this budget, oldest closed project first.
        if bytes > self.limit { return; }
        while self.bytes + bytes > self.limit {
            let oldest = self.entries.iter().min_by_key(|(_, entry)| entry.used).unwrap().0.clone();
            self.remove(&oldest);
        }
        self.clock += 1;
        self.entries.insert(root.into(), CachedHistory { history, document_hash, schema_hash, bytes, used: self.clock });
        self.bytes += bytes;
    }
    fn restore(&mut self, root: &Path, document_hash: &str, schema_hash: &str) -> Option<domain::undo::History> {
        let entry = self.remove(root)?;
        if entry.document_hash != document_hash || entry.schema_hash != schema_hash { return None; }
        Some(entry.history)
    }
}
fn schema_hash(active: &Active) -> String {
    files::hash(&serde_json::to_vec(&active.state["schema"]).unwrap())
}
impl Session {
    pub(super) async fn restore_history(&self) {
        if self.ephemeral.load(Ordering::SeqCst) { return; }
        let Some(manager) = self.manager.upgrade() else { return; };
        let _mutation = self.mutation.lock().await;
        let active = self.active.read().await;
        let Some(active) = active.as_ref() else { return; };
        let restored = manager.histories.lock().await.restore(&self.root, &active.document_hash, &schema_hash(active));
        if let Some(history) = restored { *self.undo.lock().await = history; }
    }
    pub(super) async fn retain_history(&self) {
        if self.ephemeral.load(Ordering::SeqCst) { return; }
        // Failed initialization must leave an earlier valid cache untouched.
        if !self.ready.borrow().as_ref().is_some_and(Result::is_ok) { return; }
        let Some(manager) = self.manager.upgrade() else { return; };
        if manager.stopping.load(Ordering::SeqCst) { return; }
        let active = self.active.read().await;
        let Some(active) = active.as_ref() else { return; };
        let history = std::mem::take(&mut *self.undo.lock().await);
        manager.histories.lock().await.store(&self.root, active.document_hash.clone(), schema_hash(active), history);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(steps: usize, undone: usize) -> Result<(Active, domain::undo::History)> {
        let vectors: Value = serde_json::from_str(include_str!("../../../tests/fixtures/domain-contract.json"))?;
        let schema = vectors["schema"].clone();
        let mut document = domain::document::create(&schema, &json!({}))?;
        let mut history = domain::undo::History::default();
        for index in 0..steps {
            let mut next = document.clone();
            next["title"] = json!(format!("Edit {index}"));
            next["revision"] = json!(index + 1);
            history.record(&document, &next, &schema, true)?;
            document = next;
        }
        for _ in 0..undone {
            let prepared = history.prepare("undo", &document, &schema)?;
            document = prepared.document.clone();
            history.commit(prepared)?;
        }
        Ok((Active {
            document_hash: files::hash(&serde_json::to_vec(&document)?),
            state: json!({"document":document,"schema":schema}),
            snapshot: Snapshot::from_files(Vec::new())?,
        }, history))
    }
    #[test]
    fn histories_are_project_scoped_and_require_the_same_document_and_schema() -> Result<()> {
        let (active, history) = fixture(120, 5)?;
        let root = Path::new("first");
        let schema_hash = schema_hash(&active);
        let mut cache = HistoryCache::default();
        cache.store(root, active.document_hash.clone(), schema_hash.clone(), history.clone());
        assert!(cache.restore(Path::new("other"), &active.document_hash, &schema_hash).is_none());
        let restored = cache.restore(root, &active.document_hash, &schema_hash).unwrap();
        assert_eq!(restored.read(), json!({"undo":95,"redo":5}));
        assert!(cache.is_empty());
        assert_eq!(cache.bytes, 0);
        for (document, schema) in [("changed", schema_hash.as_str()), (active.document_hash.as_str(), "changed")] {
            cache.store(root, active.document_hash.clone(), schema_hash.clone(), history.clone());
            assert!(cache.restore(root, document, schema).is_none());
            assert!(cache.is_empty());
        }
        Ok(())
    }
    #[test]
    fn cache_budget_evicts_old_inactive_projects_and_rejects_oversized_history() -> Result<()> {
        let (_, history) = fixture(1, 0)?;
        let mut cache = HistoryCache::default();
        cache.store(Path::new("first"), "doc".into(), "schema".into(), history.clone());
        cache.limit = cache.bytes * 2;
        cache.store(Path::new("other"), "doc".into(), "schema".into(), history.clone());
        assert_eq!(cache.entries.len(), 2);
        cache.store(Path::new("third"), "doc".into(), "schema".into(), history.clone());
        assert!(!cache.entries.contains_key(Path::new("first")));
        assert_eq!(cache.entries.len(), 2);
        let (_, huge) = fixture(100, 0)?;
        cache.store(Path::new("large"), "doc".into(), "schema".into(), huge);
        assert!(!cache.entries.contains_key(Path::new("large")));
        assert_eq!(cache.entries.len(), 2);
        assert!(cache.bytes <= cache.limit);
        Ok(())
    }
    #[tokio::test]
    async fn retiring_sessions_keeps_only_history_and_failed_open_does_not_consume_it() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = fs::canonicalize(directory.path())?;
        let manager = Arc::new(Manager::new(root.clone(), "http://127.0.0.1:1".into()));
        let (active, history) = fixture(3, 1)?;
        let session = Arc::new(Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?);
        *session.active.write().await = Some(active.clone());
        *session.undo.lock().await = history;
        session.ready.send_replace(Some(Ok(())));
        manager.sessions.lock().await.insert(root.clone(), session.clone());
        manager.close(&session.id, false).await?;
        assert!(session.writer.lock().await.is_none());
        assert!(session.chrome.lock().await.is_none());
        assert_eq!(manager.list().await["historyCache"]["projects"], 1);
        *manager.empty_since.lock().unwrap() = std::time::Instant::now() - lifecycle::DAEMON_IDLE;
        assert!(!manager.reap_idle().await);
        let failed = Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?;
        failed.ready.send_replace(Some(Err("Initialization failed".into())));
        failed.close().await;
        assert_eq!(manager.list().await["historyCache"]["projects"], 1);
        let reopened = Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?;
        *reopened.active.write().await = Some(active);
        reopened.restore_history().await;
        assert_eq!(reopened.undo.lock().await.read(), json!({"undo":2,"redo":1}));
        assert!(manager.histories.lock().await.is_empty());
        reopened.close().await;
        manager.shutdown().await;
        assert!(manager.histories.lock().await.is_empty());
        Ok(())
    }
}
