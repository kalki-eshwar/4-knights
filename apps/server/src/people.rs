//! Friends, people one follows, people one blocks, and anybody's profile
//! with how their games went. Asked for over HTTP, under `/api/people`.
//!
//! | Request | Does |
//! | --- | --- |
//! | `GET /api/people` | Friends, requests, and who the person follows, with who is here |
//! | `GET /api/people/asks` | How many ask to be friends |
//! | `POST /api/people/profile` | Somebody's profile |
//! | `POST /api/people/friend` | Asks, or says yes; `yes: false` says no, takes back or ends it |
//! | `POST /api/people/follow`, `block` | `yes: false` ends it |
//! | `POST /api/people/hide` | Whether others see when one is here |
//!
//! Names are in the body, not the address, which proxies write down.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::accounts::{Answer, Refused, session};
use crate::hub::{self, Hub, Presence};
use crate::mail::{Done, No, conflict};
use crate::protocol::Category;
use crate::store::{Store, UserId, reason_code, unix_now};

pub(crate) const SCHEMA: &str = "
-- What one account is to another. Friends are written down both ways.
CREATE TABLE IF NOT EXISTS ties (
    user_id INTEGER NOT NULL,
    other INTEGER NOT NULL,
    -- 1 friends, 2 asks to be, 3 follows, 4 blocks.
    kind INTEGER NOT NULL,
    made INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, other)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ties_by_other ON ties (other, kind);
-- Accounts that do not show when they are here.
CREATE TABLE IF NOT EXISTS hidden (user_id INTEGER PRIMARY KEY);
-- A rating after each rated game.
CREATE TABLE IF NOT EXISTS rating_log (
    user_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    at INTEGER NOT NULL,
    rating INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rating_log_by_user ON rating_log (user_id, category, at);
-- Everything the count of somebody's results needs, so that it reads no games.
CREATE INDEX IF NOT EXISTS games_white_record ON games (white_user, initial, increment, result, reason);
CREATE INDEX IF NOT EXISTS games_black_record ON games (black_user, initial, increment, result, reason);
";

const FRIEND: i64 = 1;
const ASK: i64 = 2;
const FOLLOW: i64 = 3;
const BLOCK: i64 = 4;
/// The most of each that one account can have.
const MOST: i64 = 500;
/// Friend requests waiting for an answer.
const MOST_ASKS: i64 = 50;
/// Games listed in a profile, and points of each rating's line.
const GAMES: u32 = 30;
const POINTS: i64 = 200;

const NOBODY: No = No::Said(StatusCode::NOT_FOUND, "There is no account with that name.");

fn is(conn: &Connection, user: UserId, kind: i64, other: UserId) -> rusqlite::Result<bool> {
    conn.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM ties WHERE user_id = ?1 AND kind = ?2 AND other = ?3)",
    )?
    .query_row([user, kind, other], |r| r.get(0))
}

fn untie(conn: &Connection, user: UserId, kind: i64, other: UserId) -> rusqlite::Result<()> {
    conn.prepare_cached("DELETE FROM ties WHERE user_id = ?1 AND kind = ?2 AND other = ?3")?
        .execute([user, kind, other])?;
    Ok(())
}

fn tie(conn: &Connection, user: UserId, kind: i64, other: UserId, now: i64) -> Done<()> {
    if is(conn, user, kind, other)? {
        return Ok(());
    }
    let has: i64 = conn
        .prepare_cached("SELECT COUNT(*) FROM ties WHERE user_id = ?1 AND kind = ?2")?
        .query_row([user, kind], |r| r.get(0))?;
    if kind == ASK && has >= MOST_ASKS {
        return Err(conflict(
            "Many people have not answered you yet. Wait, or take a request back.",
        ));
    }
    if has >= MOST {
        return Err(conflict("That list is full."));
    }
    conn.prepare_cached("INSERT INTO ties (user_id, kind, other, made) VALUES (?1, ?2, ?3, ?4)")?
        .execute([user, kind, other, now])?;
    Ok(())
}

/// Whether one of the two blocks the other.
pub(crate) fn apart(conn: &Connection, a: UserId, b: UserId) -> rusqlite::Result<bool> {
    Ok(is(conn, a, BLOCK, b)? || is(conn, b, BLOCK, a)?)
}

/// An account goes, and with it everything about it here.
pub(crate) fn forget_user(conn: &Connection, user: UserId) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM ties WHERE user_id = ?1 OR other = ?1", [user])?;
    conn.execute("DELETE FROM hidden WHERE user_id = ?1", [user])?;
    conn.execute("DELETE FROM rating_log WHERE user_id = ?1", [user])?;
    Ok(())
}

pub(crate) fn log_rating(
    conn: &Connection,
    user: UserId,
    category: Category,
    rating: i32,
) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "INSERT INTO rating_log (user_id, category, at, rating) VALUES (?1, ?2, ?3, ?4)",
    )?
    .execute(params![user, category.as_str(), unix_now(), rating])?;
    Ok(())
}

/// Somebody in a list.
struct Person {
    id: UserId,
    name: String,
    hidden: bool,
}

fn people(conn: &Connection, sql: &str, user: UserId, kind: i64) -> rusqlite::Result<Vec<Person>> {
    conn.prepare_cached(&format!(
        "SELECT u.id, u.name, EXISTS (SELECT 1 FROM hidden h WHERE h.user_id = u.id)
                OR EXISTS (SELECT 1 FROM ties b WHERE b.user_id = u.id AND b.kind = {BLOCK} AND b.other = ?1)
         FROM ties t JOIN users u ON u.id = {sql} AND t.kind = ?2
         ORDER BY u.name COLLATE NOCASE"
    ))?
    .query_map([user, kind], |r| {
        Ok(Person {
            id: r.get(0)?,
            name: r.get(1)?,
            hidden: r.get(2)?,
        })
    })?
    .collect()
}
const THEIRS: &str = "t.other WHERE t.user_id = ?1";
const OURS: &str = "t.user_id WHERE t.other = ?1";

impl Store {
    pub(crate) fn blocked_between(&self, a: UserId, b: UserId) -> Result<bool, No> {
        Ok(apart(&self.reader(), a, b)?)
    }

    pub(crate) fn is_hidden(&self, user: UserId) -> Result<bool, No> {
        Ok(self
            .reader()
            .prepare_cached("SELECT EXISTS (SELECT 1 FROM hidden WHERE user_id = ?1)")?
            .query_row([user], |r| r.get(0))?)
    }

    fn set_hidden(&self, user: UserId, hidden: bool) -> Done<()> {
        self.conn().execute(
            if hidden {
                "INSERT OR IGNORE INTO hidden (user_id) VALUES (?1)"
            } else {
                "DELETE FROM hidden WHERE user_id = ?1"
            },
            [user],
        )?;
        Ok(())
    }

    fn change_ties<T>(&self, work: impl FnOnce(&Connection) -> Done<T>) -> Done<T> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let done = work(&tx)?;
        tx.commit()?;
        Ok(done)
    }

    fn befriend(&self, user: UserId, other: UserId, yes: bool, now: i64) -> Done<()> {
        if user == other {
            return Err(conflict("That is you."));
        }
        self.change_ties(|c| {
            if !yes {
                for (a, b) in [(user, other), (other, user)] {
                    untie(c, a, FRIEND, b)?;
                    untie(c, a, ASK, b)?;
                }
                return Ok(());
            }
            if is(c, user, BLOCK, other)? {
                return Err(conflict("You have blocked them. Unblock them first."));
            }
            if is(c, other, BLOCK, user)? {
                return Err(conflict("They do not take requests from you."));
            }
            if is(c, user, FRIEND, other)? {
                return Ok(());
            }
            if is(c, other, ASK, user)? {
                untie(c, other, ASK, user)?;
                untie(c, user, ASK, other)?;
                tie(c, user, FRIEND, other, now)?;
                return tie(c, other, FRIEND, user, now);
            }
            tie(c, user, ASK, other, now)
        })
    }

    fn follow(&self, user: UserId, other: UserId, yes: bool, now: i64) -> Done<()> {
        if user == other {
            return Err(conflict("That is you."));
        }
        self.change_ties(|c| {
            if !yes {
                return Ok(untie(c, user, FOLLOW, other)?);
            }
            if apart(c, user, other)? {
                return Err(conflict("You cannot follow them."));
            }
            tie(c, user, FOLLOW, other, now)
        })
    }

    /// Blocking also ends everything else between the two.
    fn block(&self, user: UserId, other: UserId, yes: bool, now: i64) -> Done<()> {
        if user == other {
            return Err(conflict("That is you."));
        }
        self.change_ties(|c| {
            if !yes {
                return Ok(untie(c, user, BLOCK, other)?);
            }
            for (a, b) in [(user, other), (other, user)] {
                for kind in [FRIEND, ASK, FOLLOW] {
                    untie(c, a, kind, b)?;
                }
                c.execute(
                    "DELETE FROM mail_offers WHERE by_user = ?1 AND to_user = ?2",
                    [a, b],
                )?;
            }
            tie(c, user, BLOCK, other, now)
        })
    }

    fn asks(&self, user: UserId) -> Done<i64> {
        Ok(self
            .reader()
            .prepare_cached("SELECT COUNT(*) FROM ties WHERE other = ?1 AND kind = ?2")?
            .query_row([user, ASK], |r| r.get(0))?)
    }

    /// Everything about somebody that their games tell.
    fn games_of(&self, user: UserId) -> Done<Value> {
        // (side, category, how it went, why) -> games
        let mut record: BTreeMap<(&str, &str, &str, String), i64> = BTreeMap::new();
        let conn = self.reader();
        for (side, win) in [("white", "1-0"), ("black", "0-1")] {
            let mut stmt = conn.prepare_cached(&format!(
                "SELECT initial, increment, result, reason, COUNT(*) FROM games
                 WHERE {side}_user = ?1 GROUP BY initial, increment, result, reason"
            ))?;
            let mut rows = stmt.query([user])?;
            while let Some(r) = rows.next()? {
                let time = crate::protocol::TimeControl {
                    initial: r.get(0)?,
                    increment: r.get(1)?,
                };
                let went = match r.get::<_, String>(2)?.as_str() {
                    "1/2-1/2" => "drawn",
                    result if result == win => "won",
                    _ => "lost",
                };
                let key = (side, time.category().as_str(), went, reason_code(r.get(3)?));
                *record.entry(key).or_default() += r.get::<_, i64>(4)?;
            }
        }
        let mut history = serde_json::Map::new();
        for category in ["bullet", "blitz", "rapid", "classical"] {
            let mut points: Vec<Value> = conn
                .prepare_cached(
                    "SELECT at, rating FROM rating_log WHERE user_id = ?1 AND category = ?2
                     ORDER BY at DESC, rowid DESC LIMIT ?3",
                )?
                .query_map(params![user, category, POINTS], |r| {
                    Ok(json!([r.get::<_, i64>(0)?, r.get::<_, i64>(1)?]))
                })?
                .collect::<Result<_, _>>()?;
            points.reverse();
            if !points.is_empty() {
                history.insert(category.into(), points.into());
            }
        }
        let since: Option<i64> = conn
            .prepare_cached("SELECT created FROM users WHERE id = ?1")?
            .query_row([user], |r| r.get(0))
            .optional()?;
        let record: Vec<Value> = record
            .into_iter()
            .map(|((side, category, went, reason), games)| {
                json!({ "side": side, "category": category, "went": went, "reason": reason, "games": games })
            })
            .collect();
        Ok(json!({ "record": record, "history": history, "since": since }))
    }

    /// How the games between two people went, for the first of them.
    fn between(&self, user: UserId, other: UserId) -> Done<Value> {
        let conn = self.reader();
        let [mut won, mut lost, mut drawn] = [0_i64; 3];
        for (mine, theirs, win) in [
            ("white_user", "black_user", "1-0"),
            ("black_user", "white_user", "0-1"),
        ] {
            let mut stmt = conn.prepare_cached(&format!(
                "SELECT result, COUNT(*) FROM games WHERE {mine} = ?1 AND {theirs} = ?2 GROUP BY result"
            ))?;
            let mut rows = stmt.query([user, other])?;
            while let Some(r) = rows.next()? {
                let n: i64 = r.get(1)?;
                match r.get::<_, String>(0)?.as_str() {
                    "1/2-1/2" => drawn += n,
                    result if result == win => won += n,
                    _ => lost += n,
                }
            }
        }
        Ok(json!({ "won": won, "lost": lost, "drawn": drawn }))
    }
}

// ---- Requests ----

pub(crate) fn routes() -> Router<Arc<Hub>> {
    Router::new()
        .route("/api/people", get(list))
        .route("/api/people/asks", get(asks))
        .route("/api/people/profile", post(profile))
        .route("/api/people/friend", post(friend))
        .route("/api/people/follow", post(follow))
        .route("/api/people/block", post(block))
        .route("/api/people/hide", post(hide))
}

async fn list(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    let (friends, following, asks, asked, blocked) = {
        let conn = hub.store().reader();
        let of = |sql, kind| people(&conn, sql, me.user, kind).map_err(No::from);
        (
            of(THEIRS, FRIEND)?,
            of(THEIRS, FOLLOW)?,
            of(OURS, ASK)?,
            of(THEIRS, ASK)?,
            of(THEIRS, BLOCK)?,
        )
    };
    let here = |list: Vec<Person>| -> Vec<Value> {
        let ids: Vec<UserId> = list.iter().map(|p| p.id).collect();
        let seen = hub.presence(&ids);
        list.into_iter()
            .zip(seen)
            .map(|(p, seen)| {
                let seen = if p.hidden { Presence::default() } else { seen };
                json!({ "name": p.name, "here": seen.here, "ready": seen.ready, "game": seen.game })
            })
            .collect()
    };
    let names = |list: Vec<Person>| list.into_iter().map(|p| p.name).collect::<Vec<_>>();
    Ok(Json(json!({
        "friends": here(friends),
        "following": here(following),
        "asks": names(asks),
        "asked": names(asked),
        "blocked": names(blocked),
        "hidden": hub.store().is_hidden(me.user)?,
    }))
    .into_response())
}

async fn asks(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    Ok(Json(json!({ "asks": hub.store().asks(me.user)? })).into_response())
}

#[derive(Deserialize)]
struct Whom {
    name: String,
    #[serde(default)]
    yes: bool,
}

fn whom(hub: &Hub, name: &str) -> Result<(UserId, String), Refused> {
    let (id, name, _) = hub.known_user(name)?.ok_or(NOBODY)?;
    Ok((id, name))
}

async fn profile(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(a): Json<Whom>) -> Answer {
    let me = session(&hub, &headers)?;
    let (id, name) = whom(&hub, &a.name)?;
    let store = hub.store();
    let mut out = store.games_of(id)?;
    let relation = {
        let c = store.reader();
        let tied = |a, kind, b| is(&c, a, kind, b).map_err(No::from);
        json!({
            "friend": tied(me.user, FRIEND, id)?,
            "asked": tied(me.user, ASK, id)?,
            "asks": tied(id, ASK, me.user)?,
            "following": tied(me.user, FOLLOW, id)?,
            "blocked": tied(me.user, BLOCK, id)?,
        })
    };
    let shown = id == me.user || !(store.is_hidden(id)? || store.blocked_between(id, me.user)?);
    let seen = hub
        .presence(&[id])
        .pop()
        .filter(|_| shown)
        .unwrap_or_default();
    out["name"] = name.into();
    out["you"] = (id == me.user).into();
    out["here"] = seen.here.into();
    out["ready"] = seen.ready.into();
    out["game"] = seen.game.into();
    out["ratings"] = json!(hub.ratings_of(id));
    out["games"] = json!(store.recent_games(id, GAMES).map_err(hub::internal)?);
    out["relation"] = relation;
    if id != me.user {
        out["with_you"] = store.between(me.user, id)?;
    }
    Ok(Json(out).into_response())
}

fn nothing() -> Response {
    StatusCode::NO_CONTENT.into_response()
}

async fn friend(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(a): Json<Whom>) -> Answer {
    let me = session(&hub, &headers)?;
    let (id, _) = whom(&hub, &a.name)?;
    hub.store().befriend(me.user, id, a.yes, unix_now())?;
    Ok(nothing())
}

async fn follow(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(a): Json<Whom>) -> Answer {
    let me = session(&hub, &headers)?;
    let (id, _) = whom(&hub, &a.name)?;
    hub.store().follow(me.user, id, a.yes, unix_now())?;
    Ok(nothing())
}

async fn block(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(a): Json<Whom>) -> Answer {
    let me = session(&hub, &headers)?;
    let (id, _) = whom(&hub, &a.name)?;
    hub.store().block(me.user, id, a.yes, unix_now())?;
    Ok(nothing())
}

#[derive(Deserialize)]
struct Hide {
    yes: bool,
}

async fn hide(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(a): Json<Hide>) -> Answer {
    let me = session(&hub, &headers)?;
    hub.store().set_hidden(me.user, a.yes)?;
    Ok(nothing())
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_800_000_000;

    fn three() -> (Store, [UserId; 3]) {
        let s = Store::open_in_memory().unwrap();
        let ids = ["Anna", "Ben", "Cleo"].map(|n| s.create_user(n, "x").unwrap());
        (s, ids)
    }
    fn ok<T>(r: Done<T>) -> T {
        match r {
            Ok(v) => v,
            Err(No::Said(_, text)) => panic!("{text}"),
            Err(No::Broken(e)) => panic!("{e}"),
        }
    }
    fn refused<T>(r: Done<T>) -> bool {
        matches!(r, Err(No::Said(..)))
    }
    fn names(s: &Store, sql: &str, user: UserId, kind: i64) -> Vec<String> {
        people(&s.reader(), sql, user, kind)
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect()
    }

    #[test]
    fn friends_are_friends_once_both_say_so() {
        let (s, [a, b, c]) = three();
        ok(s.befriend(a, b, true, T));
        ok(s.befriend(a, b, true, T));
        assert_eq!(ok(s.asks(b)), 1);
        assert_eq!(names(&s, OURS, b, ASK), ["Anna"]);
        assert!(names(&s, THEIRS, a, FRIEND).is_empty());
        ok(s.befriend(b, a, true, T));
        assert_eq!(names(&s, THEIRS, a, FRIEND), ["Ben"]);
        assert_eq!(names(&s, THEIRS, b, FRIEND), ["Anna"]);
        assert_eq!(ok(s.asks(b)), 0);
        // Asking again changes nothing.
        ok(s.befriend(a, b, true, T));
        assert_eq!(ok(s.asks(b)), 0);
        ok(s.befriend(b, a, false, T));
        assert!(names(&s, THEIRS, a, FRIEND).is_empty());
        assert!(names(&s, THEIRS, b, FRIEND).is_empty());
        assert!(refused(s.befriend(c, c, true, T)));
    }

    #[test]
    fn blocking_ends_everything_between_two_people() {
        let (s, [a, b, c]) = three();
        ok(s.befriend(a, b, true, T));
        ok(s.befriend(b, a, true, T));
        ok(s.follow(a, b, true, T));
        ok(s.follow(b, a, true, T));
        ok(s.follow(c, b, true, T));
        ok(s.mail_offer(a, "o", Some(b), 3, "white", T));
        ok(s.block(b, a, true, T));
        assert!(names(&s, THEIRS, a, FRIEND).is_empty());
        assert!(names(&s, THEIRS, a, FOLLOW).is_empty());
        assert!(names(&s, THEIRS, b, FOLLOW).is_empty());
        assert_eq!(names(&s, THEIRS, c, FOLLOW), ["Ben"]);
        assert_eq!(ok(s.mail_turn(b))["offers"], 0);
        assert!(refused(s.befriend(a, b, true, T)));
        assert!(refused(s.befriend(b, a, true, T)));
        assert!(refused(s.follow(a, b, true, T)));
        assert!(refused(s.mail_offer(a, "o", Some(b), 3, "white", T)));
        // Nor through an offer to anybody.
        ok(s.mail_offer(b, "p", None, 3, "white", T));
        assert_eq!(ok(s.mail_list(a, T))["offers"], json!([]));
        assert!(refused(s.mail_accept(a, "p", "g", T)));
        ok(s.mail_accept(c, "p", "g", T));
        ok(s.block(b, a, false, T));
        ok(s.befriend(a, b, true, T));
    }

    #[test]
    fn a_deleted_account_leaves_nothing_behind() {
        let (s, [a, b, _]) = three();
        ok(s.befriend(a, b, true, T));
        ok(s.befriend(b, a, true, T));
        ok(s.follow(b, a, true, T));
        ok(s.set_hidden(a, true));
        log_rating(&s.conn(), a, Category::Blitz, 1510).unwrap();
        s.delete_user(a).unwrap();
        for table in ["ties", "hidden", "rating_log"] {
            let n: i64 = s
                .conn()
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 0, "{table}");
        }
    }

    #[test]
    fn results_are_counted_by_colour_and_time() {
        let (s, [a, b, _]) = three();
        let add = |id: &str, w: UserId, b: UserId, initial: u32, result: &str, reason: &str| {
            s.conn()
                .execute(
                    "INSERT INTO games VALUES (?1, 'w', 'b', ?2, ?3, 1, ?4, 0, ?5, ?6, '', '', 1)",
                    params![id, w, b, initial, result, reason],
                )
                .unwrap();
        };
        add("1", a, b, 180, "1-0", "checkmate");
        add("2", a, b, 200, "1-0", "checkmate");
        add("3", b, a, 180, "1-0", "timeout");
        add("4", b, a, 600, "1/2-1/2", "threefold repetition");
        let got = ok(s.games_of(a));
        assert_eq!(
            got["record"],
            json!([
                { "side": "black", "category": "blitz", "went": "lost", "reason": "timeout", "games": 1 },
                { "side": "black", "category": "rapid", "went": "drawn", "reason": "threefold_repetition", "games": 1 },
                { "side": "white", "category": "blitz", "went": "won", "reason": "checkmate", "games": 2 },
            ])
        );
        assert_eq!(
            ok(s.between(b, a)),
            json!({ "won": 1, "lost": 2, "drawn": 1 })
        );
        // Read from the indexes alone, however many games there are.
        let plan: String = s
            .conn()
            .query_row(
                "EXPLAIN QUERY PLAN SELECT initial, increment, result, reason, COUNT(*) FROM games
                 WHERE white_user = 1 GROUP BY initial, increment, result, reason",
                [],
                |r| r.get(3),
            )
            .unwrap();
        assert!(plan.contains("COVERING INDEX games_white_record"), "{plan}");
    }
}
