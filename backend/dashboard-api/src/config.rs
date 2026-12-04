use anyhow::{ensure, Result};
use clap::Parser;
use std::{net::IpAddr, path::PathBuf};

/// Read a completed rrudrok Schema v13 analysis in the local dashboard.
#[derive(Debug, Parser)]
pub struct Config {
    /// Directory containing analysis.db and its companion evidence.
    #[arg(long)]
    pub case_dir: PathBuf,
    // Accepted for older read-only launch commands.
    #[arg(long = "no-worker-autostart", hide = true)]
    _no_worker_autostart: bool,
    /// Case name shown in the dashboard. Defaults to the result directory name.
    #[arg(long)]
    case_id: Option<String>,
    #[arg(long, default_value = "8765")]
    pub port: u16,
    /// Listen address. Keep loopback for local runs; Docker binds all container interfaces.
    #[arg(long, default_value = "127.0.0.1")]
    pub bind: IpAddr,
    #[arg(long, default_value = "dist")]
    pub gui_dir: PathBuf,
    /// Serve only the API when the frontend runs separately.
    #[arg(long, conflicts_with = "gui_dir")]
    pub api_only: bool,
}

impl Config {
    pub fn resolve(mut self) -> Result<Self> {
        self.case_dir = std::path::absolute(&self.case_dir)?;
        ensure!(
            self.case_dir.is_dir(),
            "The result directory does not exist"
        );
        ensure!(
            !self.case_id().trim().is_empty() && self.case_id().chars().count() <= 160,
            "Case ID must contain 1 to 160 characters"
        );
        Ok(self)
    }

    pub fn case_id(&self) -> &str {
        self.case_id
            .as_deref()
            .or_else(|| self.case_dir.file_name().and_then(|name| name.to_str()))
            .unwrap_or("rrudrok")
    }
}
