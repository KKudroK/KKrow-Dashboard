use crate::config::Config;
use anyhow::{ensure, Context, Result};
use rrudrok_ioc_runtime::{CaseLock, KEY_REJECTED_EXIT_CODE};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::OpenOptions,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const CHECK_INTERVAL: Duration = Duration::from_secs(2);
const RETRY_DELAY: Duration = Duration::from_secs(15);

#[derive(Default)]
struct WorkerState {
    child: Option<Child>,
    key_digest: Option<[u8; 32]>,
    key_rejected: bool,
    retry_at: Option<Instant>,
    running: bool,
    problem: Option<String>,
}

impl WorkerState {
    fn stop_child(&mut self) {
        if let Some(mut child) = self.child.take() {
            drop(child.stdin.take());
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn retry_later(&mut self, problem: String) {
        self.problem = Some(problem);
        self.retry_at = Some(Instant::now() + RETRY_DELAY);
    }
}

pub struct WorkerControl {
    config: Arc<Config>,
    state: Mutex<WorkerState>,
}

impl WorkerControl {
    pub fn new(config: Arc<Config>) -> Arc<Self> {
        let control = Arc::new(Self {
            config,
            state: Mutex::new(WorkerState::default()),
        });
        control.reconcile();
        let weak = Arc::downgrade(&control);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(CHECK_INTERVAL).await;
                let Some(control) = weak.upgrade() else { break };
                if tokio::task::spawn_blocking(move || control.reconcile())
                    .await
                    .is_err()
                {
                    break;
                }
            }
        });
        control
    }

    pub fn save_and_start(&self, key: &str) -> Result<()> {
        ensure!(
            !external_key(),
            "VirusTotal is configured through the environment"
        );
        rrudrok_ioc_credentials::save_key(key)?;
        {
            let mut state = self.state.lock().unwrap();
            state.stop_child();
            state.key_rejected = false;
            state.retry_at = None;
        }
        self.reconcile();
        Ok(())
    }

    fn reconcile(&self) {
        let mut state = self.state.lock().unwrap();
        if let Err(error) = self.update(&mut state) {
            state.retry_later(error.to_string());
        }
    }

    fn update(&self, state: &mut WorkerState) -> Result<()> {
        state.running = false;
        if let Some(child) = state.child.as_mut() {
            let exited = child.try_wait().context("Could not inspect IoC Worker")?;
            if let Some(exit) = exited {
                state.child = None;
                if exit.code() == Some(i32::from(KEY_REJECTED_EXIT_CODE)) {
                    state.key_rejected = true;
                    state.problem =
                        Some("VirusTotal rejected the API key or its permissions".into());
                } else if !exit.success() {
                    state.retry_later(format!(
                        "IoC Worker stopped ({exit}). Check ioc-worker.log."
                    ));
                }
            }
        }

        let Some(db) = &self.config.ioc_db else {
            return Ok(());
        };
        let lock = CaseLock::new(db, self.config.case_id())?;
        state.running = lock.is_held()?;
        if !configured_key() {
            state.stop_child();
            state.running = lock.is_held()?;
            state.key_digest = None;
            state.key_rejected = false;
            state.retry_at = None;
            state.problem = None;
            return Ok(());
        }
        if state.running && state.child.is_none() {
            state.problem = None;
            return Ok(());
        }

        let key = rrudrok_ioc_credentials::load_key()?;
        let digest = Sha256::digest(key.as_bytes()).into();
        if state.key_digest != Some(digest) {
            state.stop_child();
            state.running = lock.is_held()?;
            state.key_digest = Some(digest);
            state.key_rejected = false;
            state.retry_at = None;
            state.problem = None;
        }
        if state.running || state.child.is_some() {
            state.problem = None;
            state.retry_at = None;
            return Ok(());
        }
        if state.key_rejected || state.retry_at.is_some_and(|at| at > Instant::now()) {
            return Ok(());
        }

        state.child = Some(self.spawn(&key)?);
        state.retry_at = None;
        state.problem = None;
        Ok(())
    }

    fn spawn(&self, key: &str) -> Result<Child> {
        let worker = worker_executable(self.config.ioc_worker.as_deref())?;
        let log_path = worker_log_path()?;
        std::fs::create_dir_all(log_path.parent().context("Worker log path has no parent")?)?;
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_path)?;
        let mut command = Command::new(worker);
        command
            .arg("--case-dir")
            .arg(&self.config.case_dir)
            .arg("--case-id")
            .arg(self.config.case_id())
            .args(["--watch", "--managed"])
            .env("VIRUSTOTAL_API_KEY", key)
            .env_remove("VIRUSTOTAL_API_KEY_FILE")
            .stdin(Stdio::piped())
            .stdout(log.try_clone()?)
            .stderr(log);
        if let Some(db) = &self.config.ioc_db {
            command.arg("--ioc-db").arg(db);
        }
        for cidr in &self.config.cluster_cidr {
            command.arg("--cluster-cidr").arg(cidr.to_string());
        }
        command.spawn().context("Could not start IoC Worker")
    }

    pub fn status(&self) -> Value {
        let state = self.state.lock().unwrap();
        json!({
            "configured": configured_key(),
            "external_key": external_key(),
            "can_save": !external_key() && cfg!(any(windows, target_os = "linux")),
            "save_method": if cfg!(windows) { "dpapi" } else if cfg!(target_os = "linux") { "private_file" } else { "external_only" },
            "running": state.running,
            "shared": state.running && state.child.is_none(),
            "starting": !state.running && state.child.is_some(),
            "problem": state.problem,
        })
    }
}

fn external_key() -> bool {
    env::var_os("VIRUSTOTAL_API_KEY_FILE").is_some() || env::var_os("VIRUSTOTAL_API_KEY").is_some()
}

fn configured_key() -> bool {
    external_key() || rrudrok_ioc_credentials::has_saved_key()
}

fn worker_executable(explicit: Option<&Path>) -> Result<PathBuf> {
    let explicit = explicit
        .map(Path::to_path_buf)
        .or_else(|| env::var_os("RRUDROK_IOC_WORKER").map(PathBuf::from));
    if let Some(path) = explicit {
        ensure!(
            path.is_file(),
            "IoC Worker executable was not found at {}",
            path.display()
        );
        return Ok(path.canonicalize()?);
    }
    let executable = env::current_exe().context("Could not locate the Dashboard executable")?;
    let name = if cfg!(windows) {
        "rrudrok-ioc-worker.exe"
    } else {
        "rrudrok-ioc-worker"
    };
    let sibling = executable.with_file_name(name);
    if sibling.is_file() {
        return Ok(sibling);
    }
    // Workspace previews can sit in a separate target directory under the common build folder.
    if let Some(root) = executable.ancestors().find(|path| {
        path.file_name()
            .is_some_and(|name| name == "kkudrok_GUI-build")
    }) {
        let standard = root.join("rust").join("debug").join(name);
        if standard.is_file() {
            return Ok(standard);
        }
    }
    anyhow::bail!("IoC Worker executable is missing. Install it alongside Dashboard or set RRUDROK_IOC_WORKER.")
}

fn worker_log_path() -> Result<PathBuf> {
    if let Ok(path) = rrudrok_ioc_credentials::saved_path() {
        return Ok(path.with_file_name("ioc-worker.log"));
    }
    let base = env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state")))
        .context("Could not locate the user state directory")?;
    Ok(base.join("kkudrok").join("ioc-worker.log"))
}

impl Drop for WorkerControl {
    fn drop(&mut self) {
        if let Ok(state) = self.state.get_mut() {
            state.stop_child();
        }
    }
}
