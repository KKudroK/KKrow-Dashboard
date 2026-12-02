use anyhow::{ensure, Context, Result};
use axum::{extract::Query, http::Uri};
use clap::Parser;
use ipnet::IpNet;
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashMap},
    fs,
    io::ErrorKind,
    net::IpAddr,
    path::PathBuf,
    str::FromStr,
};

#[derive(Clone, Debug, Default)]
pub struct CfgStartupLink {
    pub target_id: Option<String>,
    pub process_id: Option<String>,
    pub function_id: Option<String>,
    pub pseudocode: bool,
    pub page: Option<usize>,
    pub target_page: Option<usize>,
}

impl FromStr for CfgStartupLink {
    type Err = anyhow::Error;

    fn from_str(link: &str) -> Result<Self> {
        let route = link.split_once('#').map_or(link, |(_, fragment)| fragment);
        let (screen, query) = route.split_once('?').unwrap_or((route, ""));
        ensure!(
            matches!(screen, "cfg" | "/cfg"),
            "Expected a Dashboard CFG link"
        );
        let uri: Uri = format!("/?{query}").parse()?;
        let Query(mut params) = Query::<HashMap<String, String>>::try_from_uri(&uri)?;
        let mut take = |key| params.remove(key).filter(|value| !value.is_empty());
        Ok(Self {
            target_id: take("target_id"),
            process_id: take("process_id"),
            function_id: take("function_id"),
            pseudocode: take("view").as_deref() == Some("pseudocode"),
            page: take("page").and_then(|value| value.trim().parse().ok()),
            target_page: take("target_page").and_then(|value| value.trim().parse().ok()),
        })
    }
}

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
    /// Use this IoC Worker executable instead of the one shipped with Dashboard.
    #[arg(long)]
    pub ioc_worker: Option<PathBuf>,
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
    /// Network ranges known to belong to the captured cluster. Repeat as needed.
    #[arg(long)]
    pub cluster_cidr: Vec<IpNet>,
    #[arg(skip)]
    pub service_ips: BTreeSet<IpAddr>,
    /// Dashboard CFG link to preload at startup. Repeat as needed.
    #[arg(long, value_name = "LINK")]
    pub preload_cfg: Vec<CfgStartupLink>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cfg_link_fragment_and_decodes_target_id() {
        let link: CfgStartupLink = concat!(
            "http://localhost:8765/#/cfg?target_id=worker%3A42%3A18",
            "&process_id=process_a&function_id=function_b",
            "&page=2&target_page=3&view=pseudocode&block=0x10"
        )
        .parse()
        .unwrap();
        assert_eq!(link.target_id.as_deref(), Some("worker:42:18"));
        assert_eq!(link.process_id.as_deref(), Some("process_a"));
        assert_eq!(link.function_id.as_deref(), Some("function_b"));
        assert_eq!((link.page, link.target_page), (Some(2), Some(3)));
        assert!(link.pseudocode);
        assert!("#/network".parse::<CfgStartupLink>().is_err());
    }
}

impl Config {
    pub fn resolve(mut self) -> Result<Self> {
        self.case_dir = std::path::absolute(&self.case_dir)?;
        ensure!(
            self.case_dir.is_dir(),
            "The result directory does not exist"
        );
        #[derive(Deserialize)]
        struct CaseScope {
            #[serde(default)]
            service_ips: Vec<IpAddr>,
        }
        let scope_path = self.case_dir.join("case_scope.json");
        match fs::read(&scope_path) {
            Ok(bytes) => {
                let scope: CaseScope = serde_json::from_slice(&bytes)
                    .with_context(|| format!("Invalid case scope {}", scope_path.display()))?;
                self.service_ips = scope.service_ips.iter().map(IpAddr::to_canonical).collect();
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(error).with_context(|| format!("Read {}", scope_path.display()))
            }
        }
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
