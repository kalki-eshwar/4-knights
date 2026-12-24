//! Accounts and encrypted files over HTTP, against a real server.

use std::path::PathBuf;
use std::sync::Arc;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use sq_server::cloud::Settings;
use sq_server::store::Store;
use sq_server::{Config, Hub};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

struct Server {
    addr: String,
    hub: Arc<Hub>,
    dir: PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Got {
    status: u16,
    head: String,
    body: Vec<u8>,
}

impl Got {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    fn error(&self) -> String {
        self.json()["error"].as_str().unwrap_or("").to_owned()
    }
}

async fn start(name: &str, change: impl FnOnce(&mut Settings, &mut Config)) -> Server {
    let dir = std::env::temp_dir().join(format!("sq-cloud-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut settings = Settings::new(dir.clone());
    settings.keep_free = 0;
    settings.by_invitation = false;
    let mut config = Config {
        accounts_per_hour: 100,
        ..Config::default()
    };
    change(&mut settings, &mut config);
    let hub = Hub::with_cloud(Store::open_in_memory().unwrap(), config, settings).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(sq_server::serve(
        listener,
        Arc::clone(&hub),
        std::future::pending(),
    ));
    Server { addr, hub, dir }
}

fn keys(password: &str) -> Value {
    // What the app would derive; here only its shape matters.
    let hex = |c: &str, n: usize| c.repeat(n);
    let digit = format!("{:x}", password.len() % 16);
    json!({
        "salt": hex("a", 32), "auth": hex(&digit, 64), "wrapped": hex("b", 120),
        "recovery_auth": hex("c", 64), "recovery_wrapped": hex("d", 120),
    })
}

impl Server {
    async fn ask(&self, method: &str, path: &str, token: &str, body: &[u8]) -> Got {
        self.ask_sized(method, path, token, body, body.len()).await
    }

    /// `says`: the length the request claims to have.
    async fn ask_sized(
        &self,
        method: &str,
        path: &str,
        token: &str,
        body: &[u8],
        says: usize,
    ) -> Got {
        let mut s = TcpStream::connect(&self.addr).await.unwrap();
        let head = format!(
            "{method} {path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {says}\r\nAuthorization: Bearer {token}\r\n\r\n",
        );
        s.write_all(head.as_bytes()).await.unwrap();
        let _ = s.write_all(body).await;
        if says > body.len() {
            s.shutdown().await.unwrap();
        }
        let mut all = Vec::new();
        let _ = s.read_to_end(&mut all).await;
        let at = all
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .unwrap_or(all.len().saturating_sub(4));
        let head = String::from_utf8_lossy(&all[..at]).to_lowercase();
        Got {
            status: head
                .split(' ')
                .nth(1)
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            head,
            body: all[at + 4..].to_vec(),
        }
    }

    async fn post(&self, path: &str, token: &str, body: Value) -> Got {
        self.ask("POST", path, token, body.to_string().as_bytes())
            .await
    }

    async fn register(&self, name: &str) -> String {
        let mut body = keys("password");
        body["name"] = json!(name);
        let got = self.post("/api/account/register", "", body).await;
        assert_eq!(got.status, 200, "{}", got.error());
        got.json()["token"].as_str().unwrap().to_owned()
    }

    fn files_on_disk(&self) -> usize {
        fn count(dir: &std::path::Path) -> usize {
            std::fs::read_dir(dir)
                .unwrap()
                .flatten()
                .map(|e| {
                    if e.path().is_dir() {
                        count(&e.path())
                    } else {
                        1
                    }
                })
                .sum()
        }
        count(&self.dir)
    }
}

const A: &str = "0123456789abcdef0123456789abcdef";
const B: &str = "ffffffffffffffffffffffffffffffff";

#[tokio::test]
async fn an_account_is_made_signed_in_to_and_recovered() {
    let s = start("account", |_, _| {}).await;
    let token = s.register("Magnus").await;
    let mut again = keys("password");
    again["name"] = json!("magnus");
    let taken = s.post("/api/account/register", "", again).await;
    assert_eq!(taken.error(), "That name is taken.");

    let salt = s
        .post("/api/account/salt", "", json!({"name": "MAGNUS"}))
        .await;
    assert_eq!(salt.json()["salt"], "a".repeat(32));
    let nobody = s
        .post("/api/account/salt", "", json!({"name": "Nobody"}))
        .await;
    assert_eq!(nobody.status, 404);

    let auth = keys("password")["auth"].clone();
    let signed = s
        .post(
            "/api/account/login",
            "",
            json!({"name": "Magnus", "auth": auth}),
        )
        .await;
    assert_eq!(signed.json()["wrapped"], "b".repeat(120));
    let second = signed.json()["token"].as_str().unwrap().to_owned();
    let wrong = s
        .post(
            "/api/account/login",
            "",
            json!({"name": "Magnus", "auth": "0"}),
        )
        .await;
    assert_eq!((wrong.status, wrong.json()["token"].is_null()), (400, true));

    // A new password with the recovery code ends every session.
    let recover = |code: &str| json!({"name": "Magnus", "recovery_auth": code.repeat(64)});
    let bad = s.post("/api/account/recover", "", recover("e")).await;
    assert_eq!(bad.error(), "Wrong name or recovery code.");
    let good = s.post("/api/account/recover", "", recover("c")).await;
    assert_eq!(good.json()["recovery_wrapped"], "d".repeat(120));
    let mut new = keys("a longer password");
    new["recovery_auth"] = json!("f".repeat(64));
    let reset = json!({"name": "Magnus", "code": "c".repeat(64), "keys": new});
    let done = s.post("/api/account/reset", "", reset.clone()).await;
    assert_eq!(done.status, 200, "{}", done.error());
    // The old code is used up.
    assert_eq!(
        s.post("/api/account/reset", "", reset).await.error(),
        "Wrong name or recovery code."
    );
    for old in [&token, &second] {
        assert_eq!(s.ask("GET", "/api/account", old, b"").await.status, 401);
    }
    let fresh = done.json()["token"].as_str().unwrap().to_owned();
    let me = s.ask("GET", "/api/account", &fresh, b"").await.json();
    assert_eq!(
        (&me["name"], &me["used"], &me["limit"]),
        (&json!("Magnus"), &json!(0), &json!(10_000_000_000u64))
    );
}

#[tokio::test]
async fn changing_the_password_needs_the_old_one_and_keeps_only_this_session() {
    let s = start("password", |_, _| {}).await;
    let here = s.register("Magnus").await;
    let auth = keys("password")["auth"].clone();
    let there = s
        .post(
            "/api/account/login",
            "",
            json!({"name": "Magnus", "auth": auth}),
        )
        .await
        .json()["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let new = keys("a longer password");
    let wrong = s
        .post(
            "/api/account/password",
            &here,
            json!({"auth": "1".repeat(64), "keys": new}),
        )
        .await;
    assert_eq!(wrong.error(), "Wrong name or password.");
    let ok = s
        .post(
            "/api/account/password",
            &here,
            json!({"auth": auth, "keys": new}),
        )
        .await;
    assert_eq!(ok.status, 204, "{}", ok.error());
    assert_eq!(s.ask("GET", "/api/account", &here, b"").await.status, 200);
    assert_eq!(s.ask("GET", "/api/account", &there, b"").await.status, 401);
}

#[tokio::test]
async fn files_have_versions_and_belong_to_one_person() {
    let s = start("files", |_, _| {}).await;
    let (me, other) = (s.register("Magnus").await, s.register("Hikaru").await);
    let at = |id: &str, was: u64| format!("/api/cloud/{id}?was={was}");
    let put = s.ask("PUT", &at(A, 0), &me, b"first").await;
    assert_eq!(put.json(), json!({"version": 1, "used": 5}));
    // Someone who has not seen version 1 cannot replace it.
    let stale = s.ask("PUT", &at(A, 0), &me, b"stale").await;
    assert_eq!((stale.status, &stale.json()["version"]), (409, &json!(1)));
    assert_eq!(
        s.ask("PUT", &at(A, 1), &me, b"second!").await.json(),
        json!({"version": 2, "used": 7})
    );
    let got = s.ask("GET", &format!("/api/cloud/{A}"), &me, b"").await;
    assert_eq!(got.body, b"second!");
    assert!(got.head.contains("x-version: 2"));
    assert!(got.head.contains("access-control-allow-origin: *"));
    // The version before is not kept on the disk.
    assert_eq!(s.files_on_disk(), 1);

    // Another person sees nothing of it, and can use the same name.
    let path = format!("/api/cloud/{A}");
    assert_eq!(s.ask("GET", &path, &other, b"").await.status, 404);
    assert_eq!(s.ask("DELETE", &at(A, 2), &other, b"").await.status, 200);
    assert_eq!(s.ask("GET", &path, &me, b"").await.status, 200);
    assert_eq!(s.ask("PUT", &at(A, 0), &other, b"mine").await.status, 200);
    assert_eq!(s.ask("GET", &path, "", b"").await.status, 401);
    assert_eq!(s.ask("GET", "/api/cloud", "", b"").await.status, 401);

    let list = s.ask("GET", "/api/cloud", &me, b"").await.json();
    assert_eq!(list["files"].as_array().unwrap().len(), 1);
    assert_eq!(list["files"][0]["size"], 7);
    assert!(
        list["files"][0]["file"].is_null(),
        "names on disk stay here"
    );
    assert_eq!(s.ask("DELETE", &at(A, 1), &me, b"").await.status, 409);
    assert_eq!(s.ask("DELETE", &at(A, 2), &me, b"").await.json()["used"], 0);
}

#[tokio::test]
async fn a_shared_file_is_for_whoever_has_the_link_until_it_is_deleted() {
    let s = start("share", |_, _| {}).await;
    let (me, other) = (s.register("Magnus").await, s.register("Hikaru").await);
    let at = |id: &str, was: u64| format!("/api/cloud/{id}?was={was}");
    let share = |token: String, file: &'static str| {
        let s = &s;
        async move { s.post("/api/share", &token, json!({ "file": file })).await }
    };
    assert_eq!(share(me.clone(), A).await.status, 404);
    s.ask("PUT", &at(A, 0), &me, b"locked").await;
    s.ask("PUT", &at(B, 0), &me, b"mine").await;
    // Only its owner can share a file, and needs to be signed in.
    assert_eq!(share(other.clone(), A).await.status, 404);
    assert_eq!(share(String::new(), A).await.status, 401);
    let id = share(me.clone(), A).await.json()["id"].clone();
    let path = format!("/api/share/{}", id.as_str().unwrap());
    // Sharing it again gives the same link.
    assert_eq!(share(me.clone(), A).await.json()["id"], id);

    let got = s.ask("GET", &path, "", b"").await;
    assert_eq!((got.status, got.body.as_slice()), (200, &b"locked"[..]));
    // The name it is kept under gives nothing away, nor does a wrong link.
    for wrong in [A, "x", "%27%20OR%201=1"] {
        let got = s.ask("GET", &format!("/api/share/{wrong}"), "", b"").await;
        assert_eq!(got.status, 404, "{wrong}");
    }

    // Syncing does not see it, but it takes up its owner's room.
    let list = s.ask("GET", "/api/cloud", &me, b"").await.json();
    assert_eq!(list["files"].as_array().unwrap().len(), 1);
    assert_eq!(
        (&list["files"][0]["id"], &list["used"]),
        (&json!(B), &json!(10))
    );
    let mine = s.ask("GET", "/api/share", &me, b"").await.json();
    assert_eq!(
        (
            &mine["shares"][0]["id"],
            &mine["shares"][0]["file"]["version"]
        ),
        (&id, &json!(1))
    );
    let theirs = s.ask("GET", "/api/share", &other, b"").await.json();
    assert_eq!(theirs["shares"], json!([]));

    // The link gives the newest version, and nothing once it is deleted.
    s.ask("PUT", &at(A, 1), &me, b"newer").await;
    assert_eq!(s.ask("GET", &path, "", b"").await.body, b"newer");
    assert_eq!(s.ask("DELETE", &at(A, 2), &me, b"").await.status, 200);
    assert_eq!(s.ask("GET", &path, "", b"").await.status, 404);
    s.ask("PUT", &at(A, 0), &me, b"another").await;
    assert_eq!(s.ask("GET", &path, "", b"").await.status, 404);
}

#[tokio::test]
async fn names_that_could_leave_the_folder_and_cut_off_uploads_are_refused() {
    let s = start("bad", |_, _| {}).await;
    let me = s.register("Magnus").await;
    for id in ["..%2f..%2fetc", "ABCDEF0123456789abcdef0123456789", "x"] {
        let got = s
            .ask("PUT", &format!("/api/cloud/{id}?was=0"), &me, b"x")
            .await;
        assert_eq!(got.status, 400, "{id}");
    }
    let path = format!("/api/cloud/{A}?was=0");
    s.ask_sized("PUT", &path, &me, b"only part", 100).await;
    assert_eq!(s.ask("PUT", &path, &me, b"").await.status, 413);
    assert_eq!(
        s.ask_sized("PUT", &path, &me, b"", 40_000_000).await.status,
        413
    );
    for _ in 0..50 {
        if s.files_on_disk() == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(s.files_on_disk(), 0);
    let list = s.ask("GET", "/api/cloud", &me, b"").await.json();
    assert_eq!(list["used"], 0);
}

#[tokio::test]
async fn storage_stops_at_each_persons_limit_and_at_everybodys() {
    let s = start("limits", |settings, _| {
        settings.per_person = 10;
        settings.total = 15;
    })
    .await;
    let (me, other) = (s.register("Magnus").await, s.register("Hikaru").await);
    let a = format!("/api/cloud/{A}");
    let b = format!("/api/cloud/{B}?was=0");
    assert_eq!(
        s.ask("PUT", &format!("{a}?was=0"), &me, &[1; 8])
            .await
            .status,
        200
    );
    let full = s.ask("PUT", &b, &me, &[1; 8]).await;
    assert_eq!(
        (full.status, full.error().as_str()),
        (507, "Your cloud storage is full.")
    );
    // Replacing a file counts only the difference for its owner; the disk
    // holds both for a moment, so it must have room.
    assert_eq!(
        s.ask("PUT", &format!("{a}?was=1"), &me, &[1; 7])
            .await
            .status,
        200
    );
    let no_room = s.ask("PUT", &b, &other, &[1; 9]).await;
    assert_eq!(no_room.status, 507);
    assert!(no_room.error().starts_with("The server has no room left"));
    assert_eq!(s.ask("PUT", &b, &other, &[1; 6]).await.status, 200);
    let status = s.ask("GET", "/api/status", "", b"").await.json();
    assert_eq!(status, json!({"storage": 86, "month": 0, "warn": true}));
}

#[tokio::test]
async fn deleting_an_account_removes_everything_of_it() {
    let s = start("delete", |_, _| {}).await;
    let me = s.register("Magnus").await;
    let path = format!("/api/cloud/{A}?was=0");
    assert_eq!(s.ask("PUT", &path, &me, b"x").await.status, 200);
    let link = s.post("/api/share", &me, json!({ "file": A })).await.json();
    let link = format!("/api/share/{}", link["id"].as_str().unwrap());
    let no = s
        .post("/api/account/delete", &me, json!({"auth": "9".repeat(64)}))
        .await;
    assert_eq!(no.status, 400);
    let auth = keys("password")["auth"].clone();
    let done = s
        .post("/api/account/delete", &me, json!({"auth": auth}))
        .await;
    assert_eq!(done.status, 204, "{}", done.error());
    assert_eq!(s.files_on_disk(), 0);
    assert_eq!(s.ask("GET", "/api/account", &me, b"").await.status, 401);
    assert_eq!(s.ask("GET", &link, "", b"").await.status, 404);
    // The name is free again, but the new account is another one.
    let new = s.register("Magnus").await;
    let list = s.ask("GET", "/api/cloud", &new, b"").await.json();
    assert_eq!(list["files"], json!([]));
    let id = s.hub.store().user_by_name("Magnus").unwrap().unwrap().0;
    assert_eq!(id, 2);
}

#[tokio::test]
async fn leftovers_of_a_crash_are_cleared_at_the_next_start() {
    let dir = std::env::temp_dir().join(format!("sq-cloud-crash-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("7")).unwrap();
    std::fs::create_dir_all(dir.join("tmp")).unwrap();
    std::fs::write(dir.join("7/old"), b"x").unwrap();
    std::fs::write(dir.join("tmp/half"), b"x").unwrap();
    std::fs::write(dir.join("notes.txt"), b"not ours").unwrap();
    let store = Store::open_in_memory().unwrap();
    Hub::with_cloud(store, Config::default(), Settings::new(dir.clone())).unwrap();
    assert!(!dir.join("7").exists());
    assert!(!dir.join("tmp/half").exists());
    assert!(dir.join("notes.txt").exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn guessing_and_flooding_are_slowed_down() {
    let s = start("guess", |_, _| {}).await;
    s.register("Magnus").await;
    let mut last = 0;
    for _ in 0..7 {
        let body = json!({"name": "Magnus", "recovery_auth": "e".repeat(64)});
        last = s.post("/api/account/recover", "", body).await.status;
    }
    assert_eq!(last, 429);
    let mut refused = false;
    for _ in 0..600 {
        if s.ask("GET", "/api/server", "", b"").await.status == 429 {
            refused = true;
            break;
        }
    }
    assert!(refused);
}

#[tokio::test]
async fn the_same_account_plays_online_and_old_apps_are_told_to_update() {
    let s = start("online", |_, _| {}).await;
    let token = s.register("Magnus").await;
    let (mut ws, _) = connect_async(format!("ws://{}/ws", s.addr)).await.unwrap();
    let mut next = async |send: Option<Value>, want: &str| -> Value {
        if let Some(v) = send {
            ws.send(Message::text(v.to_string())).await.unwrap();
        }
        loop {
            let m = ws.next().await.unwrap().unwrap();
            if let Message::Text(t) = m {
                let v: Value = serde_json::from_str(&t).unwrap();
                if v["t"] == want {
                    return v;
                }
            }
        }
    };
    next(None, "welcome").await;
    for t in ["login", "register"] {
        let old = json!({"t": t, "name": "Magnus", "password": "my real password"});
        let told = next(Some(old), "error").await;
        assert!(told["message"].as_str().unwrap().contains("newer version"));
    }
    let back = next(Some(json!({"t": "resume", "token": token})), "session").await;
    assert_eq!(back["user"]["name"], "Magnus");
    // Signing out of the account ends online play with it.
    let out = s.post("/api/account/logout", &token, json!({})).await;
    assert_eq!(out.status, 204);
    next(None, "logged_out").await;
}

#[tokio::test]
async fn files_take_an_invitation_and_an_account_does_not() {
    let s = start("invited", |c, _| c.by_invitation = true).await;
    let about = s.ask("GET", "/api/server", "", b"").await.json();
    assert_eq!(about["cloud"]["by_invitation"], true);
    let (owner, anna, ben) = (
        s.register("Owner").await,
        s.register("Anna").await,
        s.register("Ben").await,
    );
    let put = |t: String, was: u64| {
        let s = &s;
        async move {
            let path = format!("/api/cloud/{A}?was={was}");
            s.ask("PUT", &path, &t, b"locked").await
        }
    };
    // Without one: signed in, told so, and nothing is kept.
    let list = s.ask("GET", "/api/cloud", &anna, b"").await;
    let said = (&list.json()["invited"], &list.json()["limit"], list.status);
    assert_eq!(said, (&json!(false), &json!(0), 200));
    let refused = put(anna.clone(), 0).await;
    assert_eq!(refused.status, 403);
    assert!(refused.error().contains("by invitation"));
    assert_eq!(s.files_on_disk(), 0);
    let share = s.post("/api/share", &anna, json!({"file": A})).await;
    assert_eq!(share.status, 403);

    // Only the owner has anything to do with invitations.
    let id = s.hub.store().user_by_name("owner").unwrap().unwrap().0;
    for (method, path) in [
        ("GET", "/api/invitations"),
        ("DELETE", "/api/invitations/1"),
    ] {
        assert_eq!(s.ask(method, path, &owner, b"").await.status, 403);
    }
    let make = json!({"note": "  Anna,\n from the club "});
    let no = s.post("/api/invitations", &anna, make.clone()).await;
    assert_eq!(no.status, 403);
    s.hub.store().set_owner(id, true).unwrap();
    assert_eq!(put(owner.clone(), 0).await.status, 200);
    let code = s.post("/api/invitations", &owner, make).await.json()["code"].clone();

    // It is good for one account, once, however it is typed.
    let wrong = s
        .post("/api/invitation", &anna, json!({"code": "AAAA-AAAA-AAAA"}))
        .await;
    assert_eq!(wrong.status, 404);
    let typed = json!({"code": code.as_str().unwrap().to_lowercase()});
    for _ in 0..2 {
        let used = s.post("/api/invitation", &anna, typed.clone()).await;
        assert_eq!(used.status, 200, "{}", used.error());
    }
    assert_eq!(
        s.post("/api/invitation", &ben, typed.clone()).await.status,
        404
    );
    assert_eq!(put(anna.clone(), 0).await.status, 200);
    let file = json!({ "file": A });
    let link = s.post("/api/share", &anna, file).await.json()["id"].clone();
    let link = format!("/api/share/{}", link.as_str().unwrap());
    assert_eq!(s.ask("GET", &link, "", b"").await.status, 200);
    let all = s.ask("GET", "/api/invitations", &owner, b"").await.json();
    let i = &all["invitations"][0];
    assert_eq!(
        (&i["note"], &i["used_by"], &i["stored"]),
        (&json!("Anna, from the club"), &json!("Anna"), &json!(6))
    );

    // Taken back: nothing in, nothing out, and nothing deleted.
    let path = format!("/api/invitations/{}", i["id"]);
    assert_eq!(s.ask("DELETE", &path, &owner, b"").await.status, 204);
    let read = format!("/api/cloud/{A}");
    assert_eq!(put(anna.clone(), 1).await.status, 403);
    assert_eq!(s.ask("GET", &read, &anna, b"").await.status, 403);
    assert_eq!(s.ask("GET", &link, "", b"").await.status, 404);
    assert_eq!(
        s.post("/api/invitation", &anna, typed).await.status,
        404,
        "a code that was taken back works no more"
    );
    let again = s.post("/api/invitations", &owner, json!({})).await.json();
    s.post("/api/invitation", &anna, again).await;
    assert_eq!(s.ask("GET", &read, &anna, b"").await.body, b"locked");
    // Her account goes, and what was hers of the invitation with it.
    let auth = keys("password")["auth"].clone();
    let gone = s
        .post("/api/account/delete", &anna, json!({ "auth": auth }))
        .await;
    assert_eq!(gone.status, 204, "{}", gone.error());
    assert!(s.hub.store().invitations().unwrap().is_empty());
}

#[tokio::test]
async fn correspondence_games_need_an_account_and_no_invitation() {
    let s = start("mail", |c, _| c.by_invitation = true).await;
    assert_eq!(s.ask("GET", "/api/mail", "", b"").await.status, 401);
    assert_eq!(s.ask("GET", "/api/mail/turn", "x", b"").await.status, 401);
    let anna = s.register("Anna").await;
    let ben = s.register("Ben").await;
    let cleo = s.register("Cleo").await;
    let offer = |to: &str| json!({ "to": to, "days": 3, "color": "white" });
    let got = s.post("/api/mail/offers", &anna, offer("Nobody")).await;
    assert_eq!(
        (got.status, got.error()),
        (404, "There is no account with that name.".into())
    );
    let got = s.post("/api/mail/offers", &anna, offer("ben")).await;
    let id = got.json()["id"].as_str().unwrap().to_owned();
    let path = format!("/api/mail/offers/{id}");
    assert_eq!(s.post(&path, &cleo, json!({})).await.status, 404);
    let game = s.post(&path, &ben, json!({})).await.json()["game"]
        .as_str()
        .unwrap()
        .to_owned();
    let path = format!("/api/mail/games/{game}");
    assert_eq!(s.ask("GET", &path, &cleo, b"").await.status, 404);
    let waits = s.ask("GET", "/api/mail/turn", &anna, b"").await.json();
    assert_eq!(waits, json!({ "games": 1, "offers": 0 }));
    let got = s
        .post(&path, &anna, json!({ "uci": "e2e4", "ply": 0 }))
        .await;
    assert_eq!(got.json()["moves"][0]["san"], "e4", "{}", got.error());
    let got = s
        .post(&path, &anna, json!({ "uci": "d2d4", "ply": 1 }))
        .await;
    assert_eq!(
        (got.status, got.error()),
        (409, "It is not your turn.".into())
    );
    let got = s
        .post(&path, &ben, json!({ "uci": "e7e5", "ply": 1 }))
        .await;
    assert_eq!(got.json()["turn"], "white");
    s.post(&format!("{path}/draw"), &ben, json!({ "yes": true }))
        .await;
    let got = s.post(&format!("{path}/resign"), &anna, json!({})).await;
    assert_eq!(
        (&got.json()["result"], &got.json()["you"]),
        (&json!("0-1"), &json!("white"))
    );
    let list = s.ask("GET", "/api/mail", &ben, b"").await.json();
    assert_eq!(list["games"][0]["reason"], "resignation");
}

#[test]
fn who_had_files_before_invitations_keeps_them() {
    let path = std::env::temp_dir().join(format!("sq-before-{}.sqlite", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let (with, without) = {
        let store = Store::open(&path).unwrap();
        let with = store.create_user("With", "x").unwrap();
        let without = store.create_user("Without", "x").unwrap();
        store.put_object(with, A, 0, 5, "f").unwrap();
        (with, without)
    };
    // As a server from before left it.
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute_batch("DROP TABLE invitations; DROP TABLE owners")
        .unwrap();
    drop(conn);
    for _ in 0..2 {
        let store = Store::open(&path).unwrap();
        assert!(store.invited(with).unwrap());
        assert!(!store.invited(without).unwrap());
        assert_eq!(store.invitations().unwrap().len(), 1);
    }
    let _ = std::fs::remove_file(&path);
}

#[tokio::test]
async fn shared_games_stop_with_the_months_traffic_but_not_for_people_with_an_account() {
    let line = br#"{"moves":["e4","e7e5"]}"#;
    let s = start("show", |_, _| ()).await;
    let got = s.ask("POST", "/api/line", "", line).await;
    assert_eq!(
        (got.status, &got.json()["moves"][1]["san"]),
        (200, &json!("e5"))
    );
    assert_eq!(
        s.ask("GET", "/api/games/nothere1", "", b"").await.status,
        404
    );
    assert_eq!(
        s.ask("GET", "/games/nothere1.pgn", "", b"").await.status,
        404
    );

    let s = start("show-full", |c, _| c.monthly_download = 0).await;
    assert_eq!(s.ask("POST", "/api/line", "", line).await.status, 503);
    assert_eq!(
        s.ask("GET", "/api/games/nothere1", "", b"").await.status,
        503
    );
    let mut new = keys("long enough");
    new["name"] = json!("Ann");
    let body = serde_json::to_vec(&new).unwrap();
    let got = s.ask("POST", "/api/account/register", "", &body).await;
    let token = got.json()["token"].as_str().unwrap().to_owned();
    assert_eq!(s.ask("POST", "/api/line", &token, line).await.status, 200);
}
