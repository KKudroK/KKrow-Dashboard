mod policy;
mod store;
mod virustotal;

use anyhow::{bail, ensure, Context, Result};
use clap::Parser;
use ipnet::IpNet;
use rrudrok_storage::{AnalysisReader, QueryFilter};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};
use store::{RateGate, Store};
use virustotal::{Outcome, VirusTotal};

/// Populate local IoC reputation from existing VirusTotal reports.
#[derive(Parser)]
struct Args {
    #[arg(long)]
    case_dir: PathBuf,
    #[arg(long)]
    case_id: Option<String>,
    #[arg(long)]
    ioc_db: Option<PathBuf>,
    #[arg(long)]
    rate_db: Option<PathBuf>,
    #[arg(long)]
    cluster_cidr: Vec<IpNet>,
    /// Allow one exact, verified public hostname to be sent to VirusTotal.
    #[arg(long)]
    allow_domain: Vec<String>,
    /// Exclude an internal DNS domain and all of its subdomains.
    #[arg(long)]
    exclude_domain: Vec<String>,
    /// Default limits match the VirusTotal public API.
    #[arg(long, default_value_t = 16, value_parser = clap::value_parser!(u32).range(1..=3600))]
    interval_secs: u32,
    #[arg(long, default_value_t = 500, value_parser = clap::value_parser!(u32).range(1..))]
    requests_per_day: u32,
    /// Record candidates and queue eligibility locally without making API requests.
    #[arg(long, conflicts_with = "watch")]
    prepare: bool,
    /// Continue watching the queue for retries and expired cached reports.
    #[arg(long)]
    watch: bool,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn next_utc_day(at: i64) -> i64 {
    (at.div_euclid(86400) + 1) * 86400
}

fn api_key() -> Result<String> {
    let raw = if let Some(path) = env::var_os("VIRUSTOTAL_API_KEY_FILE") {
        fs::read_to_string(path).context("Could not read the VirusTotal key file")?
    } else {
        env::var("VIRUSTOTAL_API_KEY")
            .context("Set VIRUSTOTAL_API_KEY or VIRUSTOTAL_API_KEY_FILE")?
    };
    let key = raw.trim().trim_start_matches('\u{feff}').trim();
    ensure!(!key.is_empty(), "VirusTotal API key is empty");
    Ok(key.into())
}

fn rate_path(given: Option<PathBuf>) -> Result<PathBuf> {
    let path = match given {
        Some(path) => path,
        None => {
            let base = env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .or_else(|| env::var_os("XDG_STATE_HOME").map(PathBuf::from))
                .or_else(|| {
                    env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state"))
                })
                .context("Supply --rate-db when no per-user state directory is configured")?;
            base.join("kkudrok").join("vt-rate.db")
        }
    };
    let path = std::path::absolute(path)?;
    fs::create_dir_all(path.parent().context("Rate database path has no parent")?)?;
    Ok(path)
}

fn case_label(given: Option<String>, path: &Path) -> Result<String> {
    let id = given.unwrap_or_else(|| {
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("rrudrok")
            .into()
    });
    ensure!(
        !id.trim().is_empty() && id.chars().count() <= 160,
        "Case ID must contain 1 to 160 characters"
    );
    Ok(id)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args = Args::parse();
    let auth = if args.prepare {
        None
    } else {
        let key = api_key()?;
        let fingerprint = hex::encode(Sha256::digest(key.as_bytes()));
        Some((VirusTotal::new(&key)?, fingerprint))
    };
    let case_dir = args
        .case_dir
        .canonicalize()
        .context("Could not open the analysis result directory")?;
    let case_id = case_label(args.case_id, &case_dir)?;
    let reader = AnalysisReader::open_for_dashboard(&case_dir)?;
    ensure!(
        reader.caps.has_table("indicator_candidates"),
        "This result format has no stored indicator candidates"
    );
    let run_id: String =
        reader
            .conn
            .query_row("SELECT run_id FROM analysis_runs LIMIT 1", [], |r| r.get(0))?;
    let mut cidrs = args.cluster_cidr;
    cidrs.extend(
        reader
            .pods(&QueryFilter {
                all: true,
                ..Default::default()
            })?
            .into_iter()
            .filter_map(|pod| pod.pod_ip?.parse::<std::net::IpAddr>().ok())
            .map(|ip| IpNet::from(policy::canonical_ip(ip))),
    );
    let rows = rrudrok_ioc_candidates::read(&reader, None)?;
    drop(reader);
    let ioc_path = args.ioc_db.unwrap_or_else(|| case_dir.join("ioc.db"));
    let mut store = Store::open(&ioc_path, &case_id, &run_id)?;
    let excluded_domains: Vec<_> = args
        .exclude_domain
        .iter()
        .map(|s| s.trim_matches('.').to_ascii_lowercase())
        .collect();
    ensure!(
        excluded_domains.iter().all(|s| !s.is_empty()),
        "Empty domain exclusion"
    );
    let approved_domains = args
        .allow_domain
        .iter()
        .map(|domain| {
            policy::domain_key(domain.trim())
                .context("Each --allow-domain value must be a public DNS hostname")
        })
        .collect::<Result<Vec<_>>>()?;
    let scope = policy::LookupScope {
        cluster_cidrs: &cidrs,
        approved_domains: &approved_domains,
        local_domains: &excluded_domains,
    };
    let eligible = store.seed(&rows, &scope)?;
    println!(
        "Prepared {} evidence rows and {eligible} eligible indicators.",
        rows.len()
    );
    let Some((client, fingerprint)) = auth else {
        return Ok(());
    };
    if eligible == 0 {
        return Ok(());
    }
    let mut gate = RateGate::open(
        &rate_path(args.rate_db)?,
        fingerprint,
        i64::from(args.interval_secs),
        i64::from(args.requests_per_day),
    )?;
    process(&mut store, &mut gate, &client, args.watch).await
}

async fn process(
    store: &mut Store,
    gate: &mut RateGate,
    client: &VirusTotal,
    watch: bool,
) -> Result<()> {
    loop {
        store.reconcile()?;
        let Some((job, due)) = store.next()? else {
            if !watch {
                return Ok(());
            }
            wait(30).await;
            continue;
        };
        let at = now();
        if due > at {
            if !watch {
                return Ok(());
            }
            wait(due - at).await;
            continue;
        }
        if let Some(until) = gate.reserve(at)? {
            if !watch && until - at > 60 {
                println!("Provider budget is paused; queued work has been saved.");
                return Ok(());
            }
            wait(until - at).await;
            continue;
        }
        if !store.claim(&job, at)? {
            wait(1).await;
            continue;
        }
        let reply = client.lookup(&job.kind, &job.value).await;
        if let Outcome::RateLimited { until, .. } = &reply.outcome {
            gate.pause(*until)?;
        }
        let status = reply.status;
        let state = store.finish(&job, at, reply)?;
        println!(
            "Lookup job {}: {state} (HTTP {}).",
            job.id,
            status.map_or_else(|| "-".into(), |code| code.to_string())
        );
        if state == "configuration_error" {
            bail!("VirusTotal rejected the API key or its permissions");
        }
    }
}

async fn wait(seconds: i64) {
    tokio::time::sleep(Duration::from_secs(seconds.clamp(1, 30) as u64)).await;
}
