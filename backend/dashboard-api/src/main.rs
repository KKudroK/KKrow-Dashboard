mod bootstrap;
mod config;
mod ioc_reader;
mod network;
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
    let startup = bootstrap::prepare(&config);
    println!("Dashboard: http://{}", listener.local_addr()?);
    axum::serve(listener, routes::router(Arc::new(config), startup)).await?;
    Ok(())
}
