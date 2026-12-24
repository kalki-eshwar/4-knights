//! Restarting without spoiling anybody's game.
//!
//! Whoever runs the server says when it will restart (`sq-server restart-in
//! 60`, which `4knights-install` does for an update). That is written into
//! the database, where the running server sees it within seconds. It then
//! tells everybody connected and counts down; starts no game that could not
//! be finished in time; at the hour ends the games still going without a
//! result, so no rating changes; and writes down that it is done, which
//! `sq-server restart-wait` waits for before the program is replaced.

use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OptionalExtension, params};

use crate::hub::Hub;
use crate::protocol::TimeControl;
use crate::store::{Store, StoreError, unix_now};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS restart (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    -- When, in seconds since 1970.
    at INTEGER NOT NULL,
    -- Do not wait for the time when nobody is connected.
    if_empty INTEGER NOT NULL,
    -- When the server had ended all games.
    done INTEGER
);
-- When the server last ran, so that time it was off is nobody's loss.
CREATE TABLE IF NOT EXISTS alive (one INTEGER PRIMARY KEY CHECK (one = 1), at INTEGER NOT NULL);
";

/// How often the running server looks.
const LOOK: Duration = Duration::from_secs(2);
/// No new game this shortly before, however fast it is.
const LAST_GAMES: u64 = 5 * 60;
/// Games longer than this are not kept from starting earlier.
const LONG_GAME: u64 = 30 * 60;
/// A server that ended its games and was not restarted goes on after this.
const GIVE_UP: i64 = 10 * 60;
/// Off for less than this, nobody's days were touched.
const SHORT_BREAK: i64 = 5 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Restart {
    pub at: i64,
    pub if_empty: bool,
    pub done: Option<i64>,
}

/// What came of waiting.
#[derive(Debug, PartialEq, Eq)]
pub enum Waited {
    /// All games are over, or no server is running.
    Ready,
    /// It was called off.
    CalledOff,
}

fn read(conn: &Connection) -> rusqlite::Result<Option<Restart>> {
    conn.prepare_cached("SELECT at, if_empty, done FROM restart")?
        .query_row([], |r| {
            Ok(Restart {
                at: r.get(0)?,
                if_empty: r.get(1)?,
                done: r.get(2)?,
            })
        })
        .optional()
}

impl Store {
    pub fn restart(&self) -> Result<Option<Restart>, StoreError> {
        Ok(read(&self.reader())?)
    }

    /// Asks for a restart in `seconds`. With `keep`, one that is asked for
    /// already and comes sooner stays. Returns when it will be.
    pub fn plan_restart(
        &self,
        seconds: i64,
        if_empty: bool,
        keep: bool,
    ) -> Result<i64, StoreError> {
        let at = unix_now() + seconds;
        let conn = self.conn();
        if keep
            && let Some(r) = read(&conn)?
            && r.done.is_none()
            && r.at > unix_now()
            && r.at <= at
        {
            return Ok(r.at);
        }
        conn.execute(
            "INSERT OR REPLACE INTO restart (one, at, if_empty, done) VALUES (1, ?1, ?2, NULL)",
            params![at, if_empty],
        )?;
        Ok(at)
    }

    /// Calls a restart off. Returns whether there was one.
    pub fn no_restart(&self) -> Result<bool, StoreError> {
        Ok(self.conn().execute("DELETE FROM restart", [])? > 0)
    }

    fn restart_done(&self, now: i64) -> Result<(), StoreError> {
        self.conn()
            .execute("UPDATE restart SET done = ?1 WHERE done IS NULL", [now])?;
        Ok(())
    }

    /// Waits until the server has ended its games. Blocks.
    pub fn wait_for_restart(&self) -> Result<Waited, StoreError> {
        let mut asked: Option<i64> = None;
        loop {
            match self.restart()? {
                // After its time it was not called off: a server that starts
                // again after a crash takes it as done.
                None if asked.is_some_and(|at| unix_now() < at) => return Ok(Waited::CalledOff),
                None => return Ok(Waited::Ready),
                Some(r) if r.done.is_some() => return Ok(Waited::Ready),
                // No server is there to do it.
                Some(r) if unix_now() > r.at + 60 => return Ok(Waited::Ready),
                Some(r) => asked = Some(r.at),
            }
            std::thread::sleep(LOOK);
        }
    }

    pub(crate) fn still_alive(&self, now: i64) -> Result<(), StoreError> {
        self.conn().execute(
            "INSERT OR REPLACE INTO alive (one, at) VALUES (1, ?1)",
            [now],
        )?;
        Ok(())
    }

    /// The server begins to run. The restart that was asked for is this
    /// one, unless its time is still to come (after a crash). Whoever was to
    /// move in a correspondence game while it was off gets that time back.
    pub(crate) fn started(&self, now: i64) -> Result<(), StoreError> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM restart WHERE done IS NOT NULL OR at <= ?1",
            [now],
        )?;
        let last: Option<i64> = tx
            .query_row("SELECT at FROM alive", [], |r| r.get(0))
            .optional()?;
        if let Some(off) = last.map(|at| now - at).filter(|off| *off >= SHORT_BREAK) {
            tx.execute(
                "UPDATE mail_games SET since = since + ?1 WHERE ended IS NULL",
                [off],
            )?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO alive (one, at) VALUES (1, ?1)",
            [now],
        )?;
        tx.commit()?;
        Ok(())
    }
}

/// Why a game cannot begin now, if it cannot.
pub(crate) fn too_late(left: Option<i64>, time: TimeControl) -> Option<String> {
    let left = left?.max(0) as u64;
    let takes = 2 * (u64::from(time.initial) + 40 * u64::from(time.increment));
    if left >= takes.clamp(LAST_GAMES, LONG_GAME) {
        return None;
    }
    let when = match left {
        0..60 => "in a moment".to_owned(),
        60..120 => "in a minute".to_owned(),
        _ => format!("in {} minutes", left / 60),
    };
    Some(format!(
        "The server restarts {when}, which is too soon for this game. Try again after that."
    ))
}

/// Looks for a restart until the hub is gone.
pub(crate) fn watch(hub: &Weak<Hub>) {
    let mut alive: Option<Instant> = None;
    while let Some(hub) = hub.upgrade() {
        look(&hub, unix_now());
        if alive.is_none_or(|t| t.elapsed() >= Duration::from_secs(60)) {
            alive = Some(Instant::now());
            if let Err(e) = hub.store().still_alive(unix_now()) {
                eprintln!("store error: {e}");
            }
        }
        drop(hub);
        std::thread::sleep(LOOK);
    }
}

pub(crate) fn look(hub: &Arc<Hub>, now: i64) {
    let asked = match hub.store().restart() {
        Ok(asked) => asked,
        Err(e) => return eprintln!("store error: {e}"),
    };
    let Some(r) = asked else {
        return hub.set_restart(None);
    };
    if let Some(done) = r.done {
        if now > done + GIVE_UP {
            eprintln!("the restart that was announced did not come; going on");
            if let Err(e) = hub.store().no_restart() {
                eprintln!("store error: {e}");
            }
        }
        return;
    }
    let at = if r.if_empty && hub.nobody_here() {
        now
    } else {
        r.at
    };
    hub.set_restart(Some(at));
    if now >= at {
        hub.end_all_games();
        if let Err(e) = hub.store().restart_done(now) {
            eprintln!("store error: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::Config;

    const T: i64 = 1_800_000_000;

    #[test]
    fn a_game_that_could_not_be_finished_does_not_begin() {
        let game = |initial, increment| TimeControl { initial, increment };
        assert_eq!(too_late(None, game(5400, 30)), None);
        assert_eq!(too_late(Some(3600), game(5400, 30)), None);
        assert_eq!(too_late(Some(600), game(180, 0)), None);
        assert!(too_late(Some(299), game(60, 0)).is_some());
        assert!(
            too_late(Some(900), game(600, 0))
                .unwrap()
                .contains("in 15 minutes")
        );
        assert!(too_late(Some(-3), game(60, 0)).is_some());
    }

    #[test]
    fn the_server_does_what_was_asked_for_and_says_when() {
        let hub = Hub::new(Store::open_in_memory().unwrap(), Config::default());
        let s = hub.store();
        s.no_restart().unwrap();
        // Nobody is here, but that was not to matter.
        let at = s.plan_restart(3600, false, false).unwrap();
        look(&hub, at - 3600);
        assert_eq!(hub.restart_in(at - 3600), Some(3600));
        assert_eq!(s.restart().unwrap().unwrap().done, None);
        // Sooner stays; without `keep` the new time counts.
        assert_eq!(s.plan_restart(7200, true, true).unwrap(), at);
        let later = s.plan_restart(7200, false, false).unwrap();
        assert!(later > at);
        look(&hub, later);
        assert!(s.restart().unwrap().unwrap().done.is_some());
        assert_eq!(s.wait_for_restart().unwrap(), Waited::Ready);
        // It never came: games may start again.
        look(&hub, unix_now() + 7200 + GIVE_UP + 5);
        look(&hub, unix_now());
        assert_eq!(hub.restart_in(unix_now()), None);
        assert!(!s.no_restart().unwrap());
        // Nobody to wait for.
        s.plan_restart(3600, true, false).unwrap();
        look(&hub, unix_now());
        assert!(s.restart().unwrap().unwrap().done.is_some());
    }

    #[test]
    fn time_the_server_was_off_costs_nobody_a_game() {
        let s = Store::open_in_memory().unwrap();
        let [a, b] = ["a", "b"].map(|n| s.create_user(n, "x").unwrap());
        s.conn()
            .execute(
                "INSERT INTO mail_games (id, white, black, days, moves, fen, since)
                 VALUES ('g', ?1, ?2, 1, '', '', ?3)",
                params![a, b, T],
            )
            .unwrap();
        let since = || -> i64 {
            s.conn()
                .query_row("SELECT since FROM mail_games", [], |r| r.get(0))
                .unwrap()
        };
        s.started(T).unwrap();
        s.still_alive(T + 100).unwrap();
        s.started(T + 130).unwrap();
        assert_eq!(since(), T);
        s.started(T + 130 + 7200).unwrap();
        assert_eq!(since(), T + 7200);
    }

    #[test]
    fn a_server_that_crashes_at_the_hour_does_not_call_the_update_off() {
        let hub = Hub::new(Store::open_in_memory().unwrap(), Config::default());
        let s = hub.store();
        for (seconds, waited) in [(1, Waited::Ready), (3600, Waited::CalledOff)] {
            s.plan_restart(seconds, false, false).unwrap();
            std::thread::scope(|scope| {
                let waiting = scope.spawn(|| s.wait_for_restart().unwrap());
                std::thread::sleep(Duration::from_millis(1500));
                s.no_restart().unwrap();
                assert_eq!(waiting.join().unwrap(), waited);
            });
        }
    }
}
