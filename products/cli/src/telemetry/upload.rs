use super::{outbox::{self, Record}, policy};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Default, Deserialize, Serialize)]
struct State {
    endpoint: String,
    next_attempt_ms: u64,
    acknowledged: BTreeSet<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn persist(base: &Path, state: &State) -> io::Result<()> {
    outbox::atomic_write(&base.join("upload-state.json"), &serde_json::to_vec(state)?)
}

fn load(base: &Path, endpoint: &str) -> State {
    let key = format!("{:x}", Sha256::digest(endpoint.as_bytes()));
    let state = fs::read(base.join("upload-state.json"))
        .ok()
        .filter(|bytes| bytes.len() <= 128 * 1024)
        .and_then(|bytes| serde_json::from_slice::<State>(&bytes).ok());
    state
        .filter(|state| state.endpoint == key && state.acknowledged.len() <= 1024)
        .unwrap_or(State {
            endpoint: key,
            ..State::default()
        })
}

fn retry_delay(value: Option<&str>, fallback: Duration) -> Duration {
    value
        .and_then(|value| {
            value
                .parse::<u64>()
                .ok()
                .map(Duration::from_secs)
                .or_else(|| {
                    httpdate::parse_http_date(value)
                        .ok()
                        .map(|date| date.duration_since(SystemTime::now()).unwrap_or_default())
                })
        })
        .unwrap_or(fallback)
        .max(Duration::from_secs(1))
}

fn backoff(
    base: &Path,
    state: &mut State,
    value: Option<&str>,
    fallback: Duration,
) -> io::Result<()> {
    let delay = retry_delay(value, fallback)
        .as_millis()
        .min(u64::MAX as u128) as u64;
    let jitter = u64::from(uuid::Uuid::new_v4().as_bytes()[0]) * 4;
    state.next_attempt_ms = now_ms().saturating_add(delay).saturating_add(jitter);
    persist(base, state)
}

fn body(items: &[(PathBuf, Record)], state: &State) -> Vec<u8> {
    let snapshots = items
        .iter()
        .filter(|(_, record)| !state.acknowledged.contains(&record.context_id))
        .map(|(_, record)| (record.context_id.clone(), record.environment.clone()))
        .collect::<BTreeMap<_, _>>();
    serde_json::to_vec(&json!({
        "context": { "installation_id": items[0].1.installation_id, "schema_version": 1 },
        "snapshots": snapshots,
        "events": items.iter().map(|(_, record)| &record.event).collect::<Vec<_>>()
    }))
    .unwrap()
}

/// Runs under one OS file lock for the whole queue, including ACK/backoff state.
/// Returning, crashing, or exiting releases the lock; no stale-lock deletion is needed.
pub fn flush(base: &Path, endpoint: &url::Url) -> io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let _upload = policy::lock(base, "upload.lock", deadline)?;
    let epoch = {
        let state = policy::Locked::read(base, deadline)?;
        if !state.enabled() { return Ok(()); }
        state.epoch()
    };
    let mut state = load(base, endpoint.as_str());
    if now_ms() < state.next_attempt_ms {
        return Ok(());
    }
    outbox::trim(base)?;
    let mut groups: BTreeMap<String, Vec<(PathBuf, Record)>> = BTreeMap::new();
    for entry in outbox::entries(base)?.into_iter().take(400) {
        match outbox::read(&entry) {
            Some(record) if record.policy_epoch == epoch => groups
                .entry(record.installation_id.clone())
                .or_default()
                .push((entry.path, record)),
            _ => {
                let _ = fs::remove_file(entry.path);
            }
        }
    }
    let agent = ureq::AgentBuilder::new().redirects(0).build();
    let mut requests = 0;
    for mut pending in groups.into_values() {
        let mut width = pending.len().min(100);
        let mut snapshot_retry = false;
        while !pending.is_empty() && requests < 12 && Instant::now() < deadline {
            {
                let state = policy::Locked::read(base, deadline)?;
                if !state.enabled() || state.epoch() != epoch { return Ok(()); }
            }
            // The endpoint accepts at most sixteen new snapshots in a batch.
            while width > 1
                && pending[..width]
                    .iter()
                    .map(|(_, r)| &r.context_id)
                    .collect::<BTreeSet<_>>()
                    .len()
                    > 16
            {
                width /= 2;
            }
            let payload = body(&pending[..width], &state);
            if payload.len() > 256 * 1024 {
                if width > 1 {
                    width /= 2;
                    continue;
                }
                let _ = fs::remove_file(&pending.remove(0).0);
                width = pending.len().min(100);
                continue;
            }
            let timeout = deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(1500));
            if timeout.is_zero() {
                return Ok(());
            }
            requests += 1;
            let response = agent
                .post(endpoint.as_str())
                .timeout(timeout)
                .set("Content-Type", "application/json")
                .send_bytes(&payload);
            let response = match response {
                Ok(response) | Err(ureq::Error::Status(_, response)) => response,
                Err(_) => return backoff(base, &mut state, None, Duration::from_secs(30)),
            };
            match response.status() {
                200 => {
                    // Only the protocol's durable acknowledgment may delete files.
                    let mut bytes = Vec::new();
                    if response
                        .into_reader()
                        .take(4097)
                        .read_to_end(&mut bytes)
                        .is_err()
                    {
                        return backoff(base, &mut state, None, Duration::from_secs(30));
                    }
                    let accepted = serde_json::from_slice::<Value>(&bytes)
                        .ok()
                        .and_then(|value| value.get("accepted")?.as_u64());
                    if bytes.len() > 4096 || !accepted.is_some_and(|count| count <= width as u64) {
                        return backoff(base, &mut state, None, Duration::from_secs(60));
                    }
                    for (path, record) in pending.drain(..width) {
                        let _ = fs::remove_file(path);
                        state.acknowledged.insert(record.context_id);
                    }
                    while state.acknowledged.len() > 1024 {
                        state.acknowledged.pop_first();
                    }
                    state.next_attempt_ms = 0;
                    persist(base, &state)?;
                    width = pending.len().min(100);
                    snapshot_retry = false;
                }
                400 | 413 => {
                    if width > 1 {
                        width /= 2;
                    } else {
                        let _ = fs::remove_file(&pending.remove(0).0);
                        width = pending.len().min(100);
                    }
                }
                409 if !snapshot_retry => {
                    for (_, record) in &pending[..width] {
                        state.acknowledged.remove(&record.context_id);
                    }
                    persist(base, &state)?;
                    snapshot_retry = true;
                }
                status => {
                    return backoff(
                        base,
                        &mut state,
                        response.header("Retry-After"),
                        Duration::from_secs(if status == 429 || status >= 500 {
                            60
                        } else {
                            3600
                        }),
                    )
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_supports_dates_and_does_not_shorten_server_delay() {
        assert_eq!(
            retry_delay(Some("7200"), Duration::ZERO),
            Duration::from_secs(7200)
        );
        let date = httpdate::fmt_http_date(SystemTime::now() + Duration::from_secs(90));
        assert!(retry_delay(Some(&date), Duration::ZERO) >= Duration::from_secs(88));
    }
}
