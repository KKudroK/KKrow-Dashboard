mod policy;
mod store;
mod virustotal;

use anyhow::{ensure, Context, Result};
use clap::Parser;
use ipnet::IpNet;
use rrudrok_ioc_runtime::{CaseLock, KEY_REJECTED_EXIT_CODE};
use rrudrok_storage::{AnalysisReader, QueryFilter};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};
use store::{RateGate, Store};
use virustotal::{Outcome, VirusTotal};

/// Populate local IoC reputation from existing VirusTotal reports.
#[derive(Parser)]
struct Args {
    #[arg(
        long,
        conflicts_with = "results_root",
        required_unless_present = "results_root"
    )]
    case_dir: Option<PathBuf>,
    /// Watch completed analyses in immediate child directories of this root.
    #[arg(long, conflicts_with = "case_dir")]
    results_root: Option<PathBuf>,
    #[arg(long, conflicts_with = "results_root")]
    case_id: Option<String>,
    #[arg(long, conflicts_with = "results_root")]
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
    /// Stop when the Dashboard that launched this process closes its control pipe.
    #[arg(long, hide = true, requires_all = ["watch", "case_dir"])]
    managed: bool,
    #[arg(long, default_value_t = 10, value_parser = clap::value_parser!(u32).range(1..=3600))]
    scan_interval_secs: u32,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn next_utc_day(at: i64) -> i64 {
    (at.div_euclid(86400) + 1) * 86400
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
        let folder = if path.file_name().is_some_and(|name| name == "analysis") {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        folder
            .file_name()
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
async fn main() -> ExitCode {
    let args = Args::parse();
    let result = if args.managed {
        let (closed, parent) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let _ = std::io::stdin().lock().read_exact(&mut [0]);
            let _ = closed.send(());
        });
        tokio::select! {
            result = run(&args) => result,
            _ = parent => Ok(()),
        }
    } else {
        run(&args).await
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("IoC Worker: {error:#}");
            if error.is::<KeyRejected>() {
                ExitCode::from(KEY_REJECTED_EXIT_CODE)
            } else {
                ExitCode::FAILURE
            }
        }
    }
}

#[derive(Debug)]
struct KeyRejected;

impl std::fmt::Display for KeyRejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("VirusTotal rejected the API key or its permissions")
    }
}

impl std::error::Error for KeyRejected {}

fn database_path(args: &Args, case_dir: &Path) -> PathBuf {
    args.ioc_db
        .clone()
        .unwrap_or_else(|| case_dir.join("ioc.db"))
}

async fn run(args: &Args) -> Result<()> {
    if let Some(root) = &args.results_root {
        return run_root(args, root).await;
    }
    let case_dir = args
        .case_dir
        .as_ref()
        .context("Supply --case-dir or --results-root")?
        .canonicalize()
        .context("Could not open the analysis result directory")?;
    let case_id = case_label(args.case_id.clone(), &case_dir)?;
    let Some(_case_lock) = CaseLock::new(&database_path(args, &case_dir), &case_id)?.acquire()?
    else {
        println!("An IoC Worker already owns {case_id}.");
        return Ok(());
    };
    let auth = if args.prepare {
        None
    } else {
        let key = rrudrok_ioc_credentials::load_key()?;
        let fingerprint = hex::encode(Sha256::digest(key.as_bytes()));
        Some((VirusTotal::new(&key)?, fingerprint))
    };
    let (_, mut store, eligible) = load_case(args, &case_dir, &case_id)?;
    let Some((client, fingerprint)) = auth else {
        return Ok(());
    };
    if eligible == 0 && !args.watch {
        return Ok(());
    }
    let mut gate = RateGate::open(
        &rate_path(args.rate_db.clone())?,
        fingerprint,
        i64::from(args.interval_secs),
        i64::from(args.requests_per_day),
    )?;
    process(&mut store, &mut gate, &client, args.watch).await
}

fn load_case(args: &Args, case_dir: &Path, case_id: &str) -> Result<(String, Store, usize)> {
    let reader = AnalysisReader::open_for_dashboard(&case_dir)?;
    let has_candidates = reader.caps.has_table("indicator_candidates");
    let run_id: String =
        reader
            .conn
            .query_row("SELECT run_id FROM analysis_runs LIMIT 1", [], |r| r.get(0))?;
    let mut cidrs = args.cluster_cidr.clone();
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
    if !has_candidates {
        eprintln!("This result format has no stored indicator candidates; waiting with no lookup targets for {case_id}.");
    }
    let ioc_path = database_path(args, case_dir);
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
        "Prepared {} evidence rows and {eligible} eligible indicators for {case_id}.",
        rows.len()
    );
    Ok((run_id, store, eligible))
}

fn result_dirs(root: &Path) -> Result<Vec<PathBuf>> {
    let mut dirs = Vec::new();
    if root.join("analysis.db").is_file() {
        dirs.push(root.to_path_buf());
    }
    for entry in fs::read_dir(root)? {
        let path = entry?.path();
        if !path.is_dir() {
            continue;
        }
        let direct = path.join("analysis.db");
        let nested = path.join("analysis").join("analysis.db");
        if direct.is_file() {
            dirs.push(path);
        } else if nested.is_file() {
            dirs.push(path.join("analysis"));
        }
    }
    dirs.sort();
    dirs.dedup();
    Ok(dirs)
}

fn ready_run_id(path: &Path) -> Option<String> {
    let reader = AnalysisReader::open_for_dashboard(path).ok()?;
    if !reader.caps.has_table("indicator_candidates") {
        return None;
    }
    reader
        .conn
        .query_row("SELECT run_id FROM analysis_runs LIMIT 1", [], |r| r.get(0))
        .ok()
}

fn existing_case_id(path: &Path, run_id: &str) -> Option<String> {
    let db =
        Connection::open_with_flags(path.join("ioc.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    db.query_row(
        "SELECT case_id FROM evidence_links WHERE run_id=?1 LIMIT 1",
        [run_id],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
    .or_else(|| {
        db.query_row(
            "SELECT case_id FROM evidence_links ORDER BY rowid DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten()
    })
}

async fn run_root(args: &Args, root: &Path) -> Result<()> {
    ensure!(
        args.prepare || args.watch,
        "Use --prepare or --watch with --results-root"
    );
    let root = root
        .canonicalize()
        .context("Could not open the results root")?;
    let auth = if args.prepare {
        None
    } else {
        let key = rrudrok_ioc_credentials::load_key()?;
        let fingerprint = hex::encode(Sha256::digest(key.as_bytes()));
        Some((VirusTotal::new(&key)?, fingerprint))
    };
    let mut gate = if let Some((_, fingerprint)) = &auth {
        Some(RateGate::open(
            &rate_path(args.rate_db.clone())?,
            fingerprint.clone(),
            i64::from(args.interval_secs),
            i64::from(args.requests_per_day),
        )?)
    } else {
        None
    };
    struct WatchedCase {
        run_id: String,
        store: Store,
        _lock: fs::File,
    }
    let mut cases: HashMap<PathBuf, WatchedCase> = HashMap::new();
    let mut rotation = 0usize;
    loop {
        let dirs = result_dirs(&root)?;
        cases.retain(|path, _| dirs.binary_search(path).is_ok());
        for path in dirs {
            let Some(run_id) = ready_run_id(&path) else {
                continue;
            };
            if cases.get(&path).is_some_and(|known| known.run_id == run_id) {
                continue;
            }
            let case_id = existing_case_id(&path, &run_id)
                .or_else(|| case_label(None, &path).ok())
                .context("Could not identify the case")?;
            cases.remove(&path);
            let acquired = (|| {
                let Some(lock) = CaseLock::new(&database_path(args, &path), &case_id)?.acquire()?
                else {
                    return Ok::<_, anyhow::Error>(None);
                };
                let (run_id, store, _) = load_case(args, &path, &case_id)?;
                Ok(Some(WatchedCase {
                    run_id,
                    store,
                    _lock: lock,
                }))
            })();
            match acquired {
                Ok(Some(case)) => {
                    cases.insert(path, case);
                }
                Ok(None) => {}
                Err(error) => eprintln!("Could not prepare {}: {error:#}", path.display()),
            }
        }
        if args.prepare {
            return Ok(());
        }
        let (client, _) = auth.as_ref().context("VirusTotal client missing")?;
        let gate = gate.as_mut().context("Request budget missing")?;
        let mut paths: Vec<_> = cases.keys().cloned().collect();
        paths.sort();
        if !paths.is_empty() {
            let count = paths.len();
            paths.rotate_left(rotation % count);
            rotation = rotation.wrapping_add(1);
        }
        for path in paths {
            if let Some(case) = cases.get_mut(&path) {
                match process_ready(&mut case.store, gate, client).await {
                    Ok(true) => return Err(KeyRejected.into()),
                    Ok(false) => {}
                    Err(error) => eprintln!("Could not process {}: {error:#}", path.display()),
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(u64::from(args.scan_interval_secs))).await;
    }
}

async fn process_ready(
    store: &mut Store,
    gate: &mut RateGate,
    client: &VirusTotal,
) -> Result<bool> {
    store.reconcile()?;
    let Some((job, due)) = store.next()? else {
        return Ok(false);
    };
    let at = now();
    if due > at || !store.claim(&job, at)? {
        return Ok(false);
    }
    if let Some(until) = gate.reserve(at)? {
        store.defer_for_budget(&job, at, until)?;
        return Ok(false);
    }
    let reply = client.lookup(&job.kind, &job.value).await;
    if let Outcome::RateLimited { until, .. } = &reply.outcome {
        gate.pause(*until)?;
    }
    let status = reply.status;
    let state = store.finish(&job, at, reply)?;
    println!(
        "Lookup job {} for {}: {state} (HTTP {}).",
        job.id,
        store.case_label(),
        status.map_or_else(|| "-".into(), |code| code.to_string())
    );
    Ok(state == "configuration_error")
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
        if !store.claim(&job, at)? {
            wait(1).await;
            continue;
        }
        if let Some(until) = gate.reserve(at)? {
            store.defer_for_budget(&job, at, until)?;
            if !watch && until - at > 60 {
                println!("Provider budget is paused; queued work has been saved.");
                return Ok(());
            }
            wait(until - at).await;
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
            return Err(KeyRejected.into());
        }
    }
}

async fn wait(seconds: i64) {
    tokio::time::sleep(Duration::from_secs(seconds.clamp(1, 30) as u64)).await;
}
