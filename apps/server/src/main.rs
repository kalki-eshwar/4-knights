//! `sq-server`: runs the online play server.

use std::net::IpAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use clap::{Parser, Subcommand};
use sq_server::cloud::{GB, Settings};
use sq_server::store::Store;
use sq_server::{Config, Hub, Waited, clean_note, invitation_code};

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
    #[arg(long, global = true, default_value = "sq-server.sqlite")]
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
    /// Let everyone with an account keep files, not only those with an
    /// invitation.
    #[arg(long)]
    cloud_for_everyone: bool,
    #[command(subcommand)]
    command: Option<Command>,
}

/// For whoever runs the server. They work while it runs.
#[derive(Subcommand)]
enum Command {
    /// Let an account make and take back invitations in the app.
    Owner {
        name: String,
        /// It no longer may.
        #[arg(long)]
        remove: bool,
    },
    /// Make an invitation to cloud storage and print its code.
    Invite {
        /// Whom it is for.
        note: Vec<String>,
    },
    /// List the invitations.
    Invitations,
    /// Take an invitation back, by its number or its code.
    Uninvite { which: String },
    /// Delete an account that was never used: no game, no file, no friend.
    /// Anything else its owner deletes in the app.
    RemoveUnused { name: String },
    /// Tell everybody that the server restarts in so many minutes. It then
    /// ends the games still going, without a result.
    RestartIn {
        minutes: u32,
        /// At once when nobody is connected.
        #[arg(long)]
        if_empty: bool,
        /// Leave a sooner restart that is announced already as it is.
        #[arg(long)]
        keep_sooner: bool,
    },
    /// Call the restart off.
    RestartOff,
    /// Wait until the server is ready to be restarted. Fails if that is
    /// called off meanwhile.
    RestartWait,
}

fn run(command: Command, store: &Store) -> Result<(), String> {
    let text = |e: sq_server::store::StoreError| e.to_string();
    match command {
        Command::Owner { name, remove } => {
            let (id, name, _) = store
                .user_by_name(&name)
                .map_err(text)?
                .ok_or("There is no account with that name.")?;
            store.set_owner(id, !remove).map_err(text)?;
            println!(
                "{name} {} make invitations.",
                if remove { "can no longer" } else { "can now" }
            );
        }
        Command::Invite { note } => {
            let code = invitation_code();
            store
                .invite(&code, &clean_note(&note.join(" ")), u64::MAX >> 1)
                .map_err(text)?;
            println!("{code}");
        }
        Command::Invitations => {
            for i in store.invitations().map_err(text)? {
                let who = i.used_by.map_or("not used yet".into(), |n| {
                    format!("used by {n}, {} KB stored", i.stored.div_ceil(1000))
                });
                println!("{}\t{}\t{who}\t{}", i.id, i.code, i.note);
            }
        }
        Command::Uninvite { which } => {
            let found = store
                .invitations()
                .map_err(text)?
                .into_iter()
                .find(|i| i.id.to_string() == which || i.code.eq_ignore_ascii_case(&which))
                .ok_or("There is no such invitation.")?;
            store.uninvite(found.id).map_err(text)?;
            println!("Taken back.");
        }
        Command::RemoveUnused { name } => {
            let (id, name, _) = store
                .user_by_name(&name)
                .map_err(text)?
                .ok_or("There is no account with that name.")?;
            if !store.is_unused(id).map_err(text)? {
                return Err(format!("{name} has games, files or friends, so it stays."));
            }
            store.delete_user(id).map_err(text)?;
            println!("{name} was deleted.");
        }
        Command::RestartIn {
            minutes,
            if_empty,
            keep_sooner,
        } => {
            let at = store
                .plan_restart(i64::from(minutes) * 60, if_empty, keep_sooner)
                .map_err(text)?;
            let left = (at - sq_server::store::unix_now()).max(0);
            println!(
                "The server restarts in {} min{}.",
                (left + 59) / 60,
                if if_empty {
                    ", or at once if nobody is connected"
                } else {
                    ""
                }
            );
        }
        Command::RestartOff => {
            println!(
                "{}",
                if store.no_restart().map_err(text)? {
                    "Called off."
                } else {
                    "No restart was announced."
                }
            );
        }
        Command::RestartWait => {
            if store.wait_for_restart().map_err(text)? == Waited::CalledOff {
                return Err("The restart was called off.".into());
            }
        }
    }
    Ok(())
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
    if let Some(command) = args.command {
        return match run(command, &store) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("{e}");
                ExitCode::FAILURE
            }
        };
    }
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
                by_invitation: !args.cloud_for_everyone,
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
    let serving = Arc::clone(&hub);
    let served = {
        let hub = Arc::clone(&hub);
        let stop = async move {
            stop_requested().await;
            // Without an announcement too, nobody loses by it.
            let _ = tokio::task::spawn_blocking(move || hub.end_all_games()).await;
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        };
        sq_server::serve(listener, serving, stop).await
    };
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
