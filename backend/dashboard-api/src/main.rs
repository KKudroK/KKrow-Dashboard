mod config;
mod evidence;
mod function_focus;
mod function_flow;
mod ioc_reader;
mod memory;
mod provenance;
mod repository;
mod vt_control;
mod routes;
mod v13;
mod bootstrap;

use anyhow::{ensure, Context, Result};
use clap::Parser;
use config::Config;
use std::sync::Arc;

#[tokio::main]
async fn main() -> Result<()> {
    let config = Config::parse().resolve()?;
    // Reject incompatible or incomplete catalogs before accepting requests.
    rrudrok_storage_v13::AnalysisReader::open(&config.case_dir)?.summary()?;
    if config.api_only {
        ensure!(
            config.case_dir.join("analysis.db").is_file(),
            "The result directory must contain analysis.db"
        );
    } else {
        ensure!(
            config.gui_dir.join("index.html").is_file(),
            "Build the GUI first or specify --gui-dir"
        );
    }
    let listener = tokio::net::TcpListener::bind((config.bind, config.port))
        .await
        .context("Could not bind the local dashboard port")?;
    let shared = Arc::new(repository::SharedCatalogData::load(&config)?);
    let cache = Arc::new(routes::ResponseCache::new());
    let startup = bootstrap::prepare(&config, &shared, &cache);
    println!("Dashboard: http://{}", listener.local_addr()?);
    axum::serve(
        listener,
        routes::router(Arc::new(config), shared, cache, startup),
    )
    .await?;
    Ok(())
}
