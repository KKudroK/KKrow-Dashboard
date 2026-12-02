mod bootstrap;
mod config;
mod ioc_reader;
mod memory;
mod network;
mod provenance;
mod repository;
mod routes;
mod vt_control;

use anyhow::{ensure, Context, Result};
use clap::Parser;
use config::Config;
use std::sync::Arc;

#[tokio::main]
async fn main() -> Result<()> {
    let config = Config::parse().resolve()?;
    ensure!(
        config.gui_dir.join("index.html").is_file(),
        "Build the GUI first or specify --gui-dir"
    );
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", config.port))
        .await
        .context("Could not bind the local dashboard port")?;
    let shared = Arc::new(
        repository::SharedCatalogData::load(&config)
            .context("Could not load analysis database into memory")?,
    );
    let cache = Arc::new(routes::ResponseCache::new());
    let startup = bootstrap::prepare(&config, &shared, &cache);
    println!("Dashboard: http://{}", listener.local_addr()?);
    axum::serve(
        listener,
        routes::router(Arc::new(config), startup, cache, shared),
    )
    .await?;
    Ok(())
}
