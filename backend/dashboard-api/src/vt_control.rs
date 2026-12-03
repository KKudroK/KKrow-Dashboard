use crate::config::Config;
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    fs::OpenOptions,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
};

struct WorkerState {
    child: Option<Child>,
    problem: Option<String>,
}

pub struct WorkerControl {
    config: std::sync::Arc<Config>,
    state: Mutex<WorkerState>,
}

impl WorkerControl {
    pub fn new(config: std::sync::Arc<Config>) -> Self {
        let control = Self {
            config,
            state: Mutex::new(WorkerState {
                child: None,
                problem: None,
            }),
        };
        if !control.config.no_worker_autostart && (rrudrok_ioc_credentials::has_saved_key()
            || std::env::var_os("VIRUSTOTAL_API_KEY_FILE").is_some()
            || std::env::var_os("VIRUSTOTAL_API_KEY").is_some())
        {
            let result = rrudrok_ioc_credentials::load_key().and_then(|key| control.start(&key));
            if let Err(error) = result {
                control.state.lock().unwrap().problem = Some(error.to_string());
            }
        }
        control
    }

    pub fn save_and_start(&self, key: &str) -> Result<()> {
        rrudrok_ioc_credentials::save_key(key)?;
        self.start(key)
    }

    fn start(&self, key: &str) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        if let Some(mut child) = state.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        state.problem = None;
        match self.spawn(key) {
            Ok(child) => {
                state.child = Some(child);
                Ok(())
            }
            Err(error) => {
                state.problem = Some(error.to_string());
                Err(error)
            }
        }
    }

    fn spawn(&self, key: &str) -> Result<Child> {
        let worker = std::env::current_exe()
            .context("Could not locate the Dashboard executable")?
            .with_file_name(if cfg!(windows) {
                "rrudrok-ioc-worker.exe"
            } else {
                "rrudrok-ioc-worker"
            });
        anyhow::ensure!(worker.is_file(), "IoC Worker executable is missing");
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
            .arg("--watch")
            .env("VIRUSTOTAL_API_KEY", key)
            .env_remove("VIRUSTOTAL_API_KEY_FILE")
            .stdin(Stdio::null())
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
        let mut state = self.state.lock().unwrap();
        if let Some(child) = state.child.as_mut() {
            match child.try_wait() {
                Ok(Some(exit)) => {
                    state.child = None;
                    state.problem = Some(format!("IoC Worker stopped ({exit})"));
                }
                Ok(None) => {}
                Err(error) => {
                    state.child = None;
                    state.problem = Some(format!("Could not inspect IoC Worker: {error}"));
                }
            }
        }
        json!({
            "configured": rrudrok_ioc_credentials::has_saved_key()
                || std::env::var_os("VIRUSTOTAL_API_KEY_FILE").is_some()
                || std::env::var_os("VIRUSTOTAL_API_KEY").is_some(),
            "can_save": cfg!(windows) || cfg!(target_os = "linux"),
            "save_method": if cfg!(windows) { "dpapi" } else if cfg!(target_os = "linux") { "private_file" } else { "external_only" },
            "running": state.child.is_some(),
            "problem": state.problem,
        })
    }
}

fn worker_log_path() -> Result<PathBuf> {
    if let Ok(path) = rrudrok_ioc_credentials::saved_path() {
        return Ok(path.with_file_name("ioc-worker.log"));
    }
    let base = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state")))
        .context("Could not locate the user state directory")?;
    Ok(base.join("kkudrok").join("ioc-worker.log"))
}

impl Drop for WorkerControl {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            if let Some(mut child) = state.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}
