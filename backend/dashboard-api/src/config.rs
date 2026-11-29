use anyhow::{ensure, Result};
use clap::Parser;
use ipnet::IpNet;
use std::path::PathBuf;

/// Read a saved rrudrok analysis in the local dashboard.
#[derive(Debug, Parser)]
pub struct Config {
    /// Directory containing analysis.db and its companion evidence.
    #[arg(long)]
    pub case_dir: PathBuf,
    /// Case name shown in the dashboard. Defaults to the result directory name.
    #[arg(long)]
    case_id: Option<String>,
    /// Read-only IoC database populated by a separate worker.
    #[arg(long)]
    pub ioc_db: Option<PathBuf>,
    #[arg(long, default_value = "8765")]
    pub port: u16,
    #[arg(long, default_value = "dist")]
    pub gui_dir: PathBuf,
    /// Network ranges known to belong to the captured cluster. Repeat as needed.
    #[arg(long)]
    pub cluster_cidr: Vec<IpNet>,
}

impl Config {
    pub fn resolve(mut self) -> Result<Self> {
        self.case_dir = std::path::absolute(&self.case_dir)?;
        ensure!(
            self.case_dir.is_dir(),
            "The result directory does not exist"
        );
        if self.ioc_db.is_none() {
            self.ioc_db = Some(self.case_dir.join("ioc.db"));
        }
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
