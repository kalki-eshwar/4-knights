//! `sq-server`: runs the online play server.

use std::net::IpAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use clap::Parser;
use sq_server::cloud::{GB, Settings};
use sq_server::store::Store;
use sq_server::{Config, Hub};

#[derive(Parser)]
#[command(name = "sq-server", about = format!("Online play server for {}", sq_server::PRODUCT_NAME))]
struct Args {
    /// Address to listen on. Use 0.0.0.0 to accept connections from other
    /// machines (put TLS in front, for example with a reverse proxy).
    #[arg(long, default_value = "127.0.0.1")]
    bind: IpAddr,
    #[arg(long, default_value_t = 8165)]
    port: u16,
    /// SQLite file for accounts, ratings and games; created if missing.
    #[arg(long, default_value = "sq-server.sqlite")]
    db: PathBuf,
    /// Connections allowed from one address (IPv4, or IPv6 /64).
    #[arg(long, default_value_t = 50)]
    max_per_address: usize,
    /// Behind a reverse proxy: take each client's address from the
    /// X-Forwarded-For or X-Real-IP header the proxy sets. Without this
    /// every client looks like the proxy.
    #[arg(long)]
    trust_proxy: bool,
    /// Offer cloud storage: keep people's files, which the app encrypts
    /// before sending, in this folder.
    #[arg(long)]
    cloud: Option<PathBuf>,
    /// Room for each person, in GB.
    #[arg(long, default_value_t = 10)]
    cloud_each_gb: u64,
    /// Room for everybody together, in GB. New uploads are refused beyond it.
    #[arg(long, default_value_t = 30)]
    cloud_total_gb: u64,
    /// Disk space always left free, in GB.
    #[arg(long, default_value_t = 6)]
    cloud_keep_free_gb: u64,
    /// What the server may send in a month, in GB. Beyond it downloads and
    /// the website stop until the next one; games go on.
    #[arg(long, default_value_t = 4000)]
    cloud_monthly_gb: u64,
}

#[tokio::main]
async fn main() -> ExitCode {
    let args = Args::parse();
    let store = match Store::open(&args.db) {
        Ok(store) => store,
        Err(e) => {
            eprintln!("could not open {}: {e}", args.db.display());
            return ExitCode::FAILURE;
        }
    };
    let config = Config {
        max_per_address: args.max_per_address,
        trust_proxy: args.trust_proxy,
        ..Config::default()
    };
    let hub = match args.cloud {
        None => Hub::new(store, config),
        Some(dir) => {
            let settings = Settings {
                per_person: args.cloud_each_gb * GB,
                total: args.cloud_total_gb * GB,
                keep_free: args.cloud_keep_free_gb * GB,
                monthly_download: args.cloud_monthly_gb * GB,
                ..Settings::new(dir.clone())
            };
            match Hub::with_cloud(store, config, settings) {
                Ok(hub) => hub,
                Err(e) => {
                    eprintln!("could not open the cloud folder {}: {e}", dir.display());
                    return ExitCode::FAILURE;
                }
            }
        }
    };
    let listener = match tokio::net::TcpListener::bind((args.bind, args.port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("could not listen on {}:{}: {e}", args.bind, args.port);
            return ExitCode::FAILURE;
        }
    };
    let addr = listener.local_addr().expect("bound address");
    println!(
        "{} online play on ws://{addr}/ws (database {})",
        hub.config().name,
        args.db.display()
    );
    let served = sq_server::serve(listener, Arc::clone(&hub), stop_requested()).await;
    // Games that just ended may still be waiting to be saved.
    let _ = tokio::task::spawn_blocking(move || {
        hub.wait_for_saves();
        if let Some(cloud) = hub.cloud() {
            cloud.flush(hub.store());
        }
    })
    .await;
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("server error: {e}");
            ExitCode::FAILURE
        }
    }
}

/// Completes on Ctrl-C, or on SIGTERM: what service managers (systemd,
/// Docker, Kubernetes) send to stop a server. Without it they would end
/// the process at once, with finished games still waiting to be saved.
async fn stop_requested() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
