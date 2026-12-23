//! The website: the app for a browser, built into this program when it is
//! compiled with `SQ_WEBSITE_DIR` naming the client's built files (see
//! `build.rs`). Without them `/` is one line of text.
//!
//! The page itself is open to everybody, as it is where people sign up. Its
//! core (`core.wasm`, without which it does nothing) goes only to people
//! with an account.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Instant;

use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};

use crate::accounts::signed_in;
use crate::hub::Hub;
use crate::limits::{IpKey, client_ip};

/// One file of the website; `gz` is the same, compressed, where that helps.
struct Page {
    path: &'static str,
    kind: &'static str,
    plain: &'static [u8],
    gz: Option<&'static [u8]>,
}

include!(concat!(env!("OUT_DIR"), "/website.rs"));

/// The file only people with an account get.
const CORE: &str = "/core.wasm";

/// What the page may load and talk to: itself, and the chess services the
/// app uses. No script from anywhere else, and none written into the page.
const POLICY: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; \
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; \
media-src 'self' data: blob:; worker-src 'self' blob:; manifest-src 'self'; \
connect-src 'self' SOCKET https://lichess.org https://explorer.lichess.ovh https://tablebase.lichess.ovh \
https://raw.githubusercontent.com/lichess-org/chess-openings/ https://api.chess.com/pub/player/; \
base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// The rules with this server's address for online play in them: not every
/// browser takes 'self' to mean its WebSocket too.
fn policy(headers: &HeaderMap) -> header::HeaderValue {
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .filter(|h| {
            !h.is_empty()
                && h.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
        });
    let socket = host.map_or(String::new(), |h| format!("wss://{h} ws://{h}"));
    header::HeaderValue::from_str(&POLICY.replace("SOCKET", &socket))
        .unwrap_or_else(|_| header::HeaderValue::from_static("default-src 'none'"))
}

pub(crate) async fn serve(
    State(hub): State<Arc<Hub>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    uri: Uri,
) -> Response {
    let ip = client_ip(peer.ip(), &headers, hub.config().trust_proxy);
    find(&hub, IpKey::from(ip), &headers, uri.path(), PAGES)
}

fn find(
    hub: &Hub,
    from: IpKey,
    headers: &HeaderMap,
    path: &str,
    pages: &'static [Page],
) -> Response {
    let wanted = if path == "/" { "/index.html" } else { path };
    let Some(page) = pages.iter().find(|p| p.path == wanted) else {
        if path == "/" {
            return format!(
                "{} online play server. Clients connect to /ws.\n",
                hub.config().name
            )
            .into_response();
        }
        return (StatusCode::NOT_FOUND, "There is no such page.\n").into_response();
    };
    if page.path == CORE
        && let Err(refused) = signed_in(hub, headers)
    {
        return refused.into_response();
    }
    let squeezed = page.gz.filter(|_| {
        headers
            .get(header::ACCEPT_ENCODING)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| {
                v.split(',')
                    .any(|e| e.trim().split(';').next() == Some("gzip"))
            })
    });
    let body = squeezed.unwrap_or(page.plain);
    if !hub
        .requests
        .allow_page(from, body.len() as u64, Instant::now())
    {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests from your network. Try again later.\n",
        )
            .into_response();
    }
    if let Some(cloud) = hub.cloud()
        && let Err(full) = cloud.send(hub.store(), body.len() as u64)
    {
        return (StatusCode::SERVICE_UNAVAILABLE, full.message()).into_response();
    }
    // Built files carry a hash of their contents in their names.
    let cache = if page.path.starts_with("/assets/") {
        "public, max-age=31536000, immutable"
    } else if page.path == CORE {
        "private, no-cache"
    } else {
        "no-cache"
    };
    let mut response = (
        [
            (header::CONTENT_TYPE, page.kind),
            (header::CACHE_CONTROL, cache),
            (header::VARY, "accept-encoding"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        body,
    )
        .into_response();
    let policy = policy(headers);
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    if squeezed.is_some() {
        headers.insert(
            header::CONTENT_ENCODING,
            header::HeaderValue::from_static("gzip"),
        );
    }
    headers.insert(
        header::HeaderName::from_static("cross-origin-opener-policy"),
        header::HeaderValue::from_static("same-origin"),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::Config;
    use crate::store::Store;

    static TEST: &[Page] = &[
        Page {
            path: "/index.html",
            kind: "text/html; charset=utf-8",
            plain: b"<p>hello",
            gz: Some(b"squeezed"),
        },
        Page {
            path: "/core.wasm",
            kind: "application/wasm",
            plain: b"core",
            gz: None,
        },
    ];

    #[tokio::test]
    async fn the_core_is_only_for_people_with_an_account() {
        let hub = Hub::new(Store::open_in_memory().unwrap(), Config::default());
        let from = IpKey::from("192.0.2.1".parse::<std::net::IpAddr>().unwrap());
        let mut headers = HeaderMap::new();
        let page = find(&hub, from, &headers, "/", TEST);
        assert_eq!(page.status(), StatusCode::OK);
        assert!(page.headers().get(header::CONTENT_ENCODING).is_none());
        assert!(
            page.headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .is_some()
        );
        headers.insert(header::ACCEPT_ENCODING, "br, gzip;q=0.8".parse().unwrap());
        let page = find(&hub, from, &headers, "/", TEST);
        assert_eq!(page.headers()[header::CONTENT_ENCODING], "gzip");
        assert_eq!(find(&hub, from, &headers, "/core.wasm", TEST).status(), 401);
        assert_eq!(find(&hub, from, &headers, "/other", TEST).status(), 404);
        let id = hub.store().create_user("Someone", "x").unwrap();
        hub.store().create_session("tok", id).unwrap();
        headers.insert(header::AUTHORIZATION, "Bearer tok".parse().unwrap());
        assert_eq!(find(&hub, from, &headers, "/core.wasm", TEST).status(), 200);
    }
}
