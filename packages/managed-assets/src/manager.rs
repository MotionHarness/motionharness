use crate::engine::{AssetError, AssetStatus};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, PoisonError,
    },
    time::Duration,
};

pub trait AssetProvider: Send + Sync {
    fn find_installed(&self) -> Option<PathBuf>;

    fn find_verified(&self, cancel: &AtomicBool) -> Result<Option<PathBuf>, AssetError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(AssetError::Cancelled);
        }
        Ok(self.find_installed())
    }

    fn has_local_seed(&self) -> bool {
        false
    }

    fn provision(
        &self,
        cancel: &AtomicBool,
        on_status: &mut dyn FnMut(AssetStatus),
    ) -> Result<PathBuf, AssetError>;

    fn initial_part_progress(&self) -> (u64, Option<u64>) {
        (0, None)
    }

    fn disabled_error(&self) -> Option<String> {
        None
    }

    fn config_error(&self) -> Option<String> {
        None
    }
}

struct InFlight {
    generation: u64,
    active_waiters: usize,
    worker_cancel: Arc<AtomicBool>,
}

struct ManagerState {
    status: AssetStatus,
    generation: u64,
    in_flight: Option<InFlight>,
}

type StatusListener = Box<dyn Fn(&AssetStatus) + Send + Sync>;

struct ManagerInner {
    state: Mutex<ManagerState>,
    cv: Condvar,
    listeners: Mutex<Vec<StatusListener>>,
}

impl ManagerInner {
    fn set_status(&self, next: AssetStatus) {
        let changed = {
            let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            if guard.status == next {
                false
            } else {
                guard.status = next.clone();
                true
            }
        };
        if changed {
            self.notify_listeners(&next);
        }
    }

    fn notify_listeners(&self, status: &AssetStatus) {
        let listeners = self
            .listeners
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        for listener in listeners.iter() {
            listener(status);
        }
    }
}

pub struct AssetManager {
    provider: Arc<dyn AssetProvider>,
    inner: Arc<ManagerInner>,
}

impl AssetManager {
    pub fn new(provider: Arc<dyn AssetProvider>) -> Self {
        let initial_status = provider
            .find_installed()
            .map_or(AssetStatus::NotInstalled, |dir| AssetStatus::Ready { dir });
        Self {
            provider,
            inner: Arc::new(ManagerInner {
                state: Mutex::new(ManagerState {
                    status: initial_status,
                    generation: 0,
                    in_flight: None,
                }),
                cv: Condvar::new(),
                listeners: Mutex::new(Vec::new()),
            }),
        }
    }

    pub fn status(&self) -> AssetStatus {
        self.inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .status
            .clone()
    }

    pub fn subscribe(&self, listener: impl Fn(AssetStatus) + Send + Sync + 'static) {
        self.inner
            .listeners
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(Box::new(move |status| listener(status.clone())));
    }

    pub fn ensure_ready(&self, cancel: &AtomicBool) -> Result<PathBuf, AssetError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(AssetError::Cancelled);
        }

        if let Some(dir) = self.provider.find_verified(cancel)? {
            self.inner.set_status(AssetStatus::Ready { dir: dir.clone() });
            return Ok(dir);
        }

        if !self.provider.has_local_seed() {
            if let Some(disabled) = self.provider.disabled_error() {
                return Err(AssetError::Disabled(disabled));
            }
            if let Some(error) = self.provider.config_error() {
                self.inner.set_status(AssetStatus::Failed {
                    error: error.clone(),
                });
                return Err(AssetError::Other(anyhow::anyhow!(error)));
            }
        }

        let (my_gen, start_worker) = {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(dir) = self.provider.find_verified(cancel)? {
                state.status = AssetStatus::Ready { dir: dir.clone() };
                let status = state.status.clone();
                drop(state);
                self.inner.notify_listeners(&status);
                return Ok(dir);
            }

            if let Some(flight) = state
                .in_flight
                .as_mut()
                .filter(|f| !f.worker_cancel.load(Ordering::SeqCst))
            {
                flight.active_waiters += 1;
                (flight.generation, None)
            } else {
                state.generation = state.generation.wrapping_add(1);
                let generation = state.generation;
                let worker_cancel = Arc::new(AtomicBool::new(false));
                state.in_flight = Some(InFlight {
                    generation,
                    active_waiters: 1,
                    worker_cancel: worker_cancel.clone(),
                });
                let initial = if self.provider.has_local_seed() {
                    AssetStatus::Installing
                } else {
                    let (downloaded_bytes, total_bytes) = self.provider.initial_part_progress();
                    AssetStatus::Downloading {
                        downloaded_bytes,
                        total_bytes,
                    }
                };
                state.status = initial.clone();
                (generation, Some((initial, worker_cancel)))
            }
        };

        if let Some((initial, worker_cancel)) = start_worker {
            self.inner.notify_listeners(&initial);
            let inner = self.inner.clone();
            let provider = self.provider.clone();
            std::thread::spawn(move || {
                run_worker(inner, my_gen, provider, worker_cancel);
            });
        }

        struct WaiterGuard {
            inner: Arc<ManagerInner>,
            generation: u64,
            armed: bool,
        }
        impl Drop for WaiterGuard {
            fn drop(&mut self) {
                if !self.armed {
                    return;
                }
                let mut state = self
                    .inner
                    .state
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                if let Some(flight) = state.in_flight.as_mut() {
                    if flight.generation == self.generation {
                        flight.active_waiters = flight.active_waiters.saturating_sub(1);
                        if flight.active_waiters == 0 {
                            flight.worker_cancel.store(true, Ordering::SeqCst);
                        }
                    }
                }
            }
        }

        let mut waiter = WaiterGuard {
            inner: self.inner.clone(),
            generation: my_gen,
            armed: true,
        };

        let mut state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        loop {
            let still_running = state
                .in_flight
                .as_ref()
                .is_some_and(|flight| flight.generation == my_gen);
            if !still_running {
                waiter.armed = false;
                return match &state.status {
                    AssetStatus::Ready { dir } => Ok(dir.clone()),
                    AssetStatus::Failed { error } => {
                        Err(AssetError::Other(anyhow::anyhow!(error.clone())))
                    }
                    _ => Err(AssetError::Cancelled),
                };
            }
            if cancel.load(Ordering::Relaxed) {
                drop(state);
                drop(waiter);
                return Err(AssetError::Cancelled);
            }
            let (next_state, _) = self
                .inner
                .cv
                .wait_timeout(state, Duration::from_millis(50))
                .unwrap_or_else(PoisonError::into_inner);
            state = next_state;
        }
    }
}

fn run_worker(
    inner: Arc<ManagerInner>,
    generation: u64,
    provider: Arc<dyn AssetProvider>,
    cancel: Arc<AtomicBool>,
) {
    let progress_inner = inner.clone();
    let result = provider.provision(&cancel, &mut |status| {
        let should_notify = {
            let mut state = progress_inner
                .state
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if state
                .in_flight
                .as_ref()
                .is_some_and(|f| f.generation == generation)
                && state.status != status
            {
                state.status = status.clone();
                true
            } else {
                false
            }
        };
        if should_notify {
            progress_inner.notify_listeners(&status);
        }
    });

    let notify_status = {
        let mut state = inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        let is_current = state
            .in_flight
            .as_ref()
            .is_some_and(|f| f.generation == generation);
        if is_current {
            let next = match result {
                Ok(dir) => AssetStatus::Ready { dir },
                Err(AssetError::Cancelled) => AssetStatus::NotInstalled,
                Err(error) => AssetStatus::Failed {
                    error: error.to_string(),
                },
            };
            state.in_flight = None;
            state.status = next.clone();
            inner.cv.notify_all();
            Some(next)
        } else {
            inner.cv.notify_all();
            None
        }
    };
    if let Some(status) = notify_status {
        inner.notify_listeners(&status);
    }
}
