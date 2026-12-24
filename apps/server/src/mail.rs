//! Correspondence games: days for each move, and nobody has to be there at
//! the same time. They are asked for over HTTP, under `/api/mail`, and take
//! a kilobyte each. They are not rated.
//!
//! | Request | Does |
//! | --- | --- |
//! | `GET /api/mail` | The person's games and offers, and everybody's open offers |
//! | `GET /api/mail/turn` | How many games and offers wait for them |
//! | `POST /api/mail/offers` | Offers a game, to one player or to anyone |
//! | `POST`, `DELETE /api/mail/offers/{id}` | Accepts one; declines it or takes it back |
//! | `GET`, `POST /api/mail/games/{id}` | One game with its moves; a move |
//! | `POST /api/mail/games/{id}/draw`, `resign` | |
//!
//! Nothing runs while nobody asks: a game whose time is up ends when one of
//! its players next looks at it.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sq_rules::{Color, Ending, Game};

use crate::accounts::{Answer, Refused, session};
use crate::hub::{self, Hub};
use crate::store::{Store, StoreError, UserId, unix_now};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS mail_games (
    id TEXT PRIMARY KEY,
    white INTEGER NOT NULL,
    black INTEGER NOT NULL,
    days INTEGER NOT NULL,
    moves TEXT NOT NULL,
    fen TEXT NOT NULL,
    -- When the player to move got the turn.
    since INTEGER NOT NULL,
    -- Who offers a draw: 0 White, 1 Black.
    draw INTEGER,
    result TEXT,
    reason TEXT,
    ended INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS mail_by_white ON mail_games (white);
CREATE INDEX IF NOT EXISTS mail_by_black ON mail_games (black);
CREATE INDEX IF NOT EXISTS mail_by_end ON mail_games (ended);
CREATE TABLE IF NOT EXISTS mail_offers (
    id TEXT PRIMARY KEY,
    by_user INTEGER NOT NULL REFERENCES users(id),
    -- Empty: anyone may accept.
    to_user INTEGER REFERENCES users(id),
    days INTEGER NOT NULL,
    -- What the one who offers plays: white, black or random.
    color TEXT NOT NULL,
    made INTEGER NOT NULL
) WITHOUT ROWID;
";

const DAY: i64 = 24 * 3600;
const DAYS: [i64; 4] = [1, 3, 7, 14];
/// Games one person can have going, and offers they can have out.
const MAX_GAMES: i64 = 50;
const MAX_OFFERS: i64 = 10;
/// Open offers of others that are shown.
const SHOWN: i64 = 50;
/// Finished games are kept this long; the app can save them for good.
const KEEP: i64 = 90 * DAY;
/// An offer nobody takes goes after this.
const OFFER_LASTS: i64 = 30 * DAY;

/// What a person can be told; anything else is the server's fault.
pub(crate) enum No {
    Said(StatusCode, &'static str),
    Broken(StoreError),
}
impl From<rusqlite::Error> for No {
    fn from(e: rusqlite::Error) -> No {
        No::Broken(e.into())
    }
}
impl From<No> for Refused {
    fn from(no: No) -> Refused {
        match no {
            No::Said(status, text) => Refused::new(status, text),
            No::Broken(e) => hub::internal(e).into(),
        }
    }
}
pub(crate) type Done<T> = Result<T, No>;
pub(crate) const fn conflict(text: &'static str) -> No {
    No::Said(StatusCode::CONFLICT, text)
}
const NO_GAME: No = No::Said(StatusCode::NOT_FOUND, "There is no such game.");
const NO_OFFER: No = No::Said(StatusCode::NOT_FOUND, "That offer is gone.");

struct Letter {
    id: String,
    players: [UserId; 2],
    names: [String; 2],
    days: i64,
    moves: String,
    fen: String,
    since: i64,
    draw: Option<usize>,
    result: Option<String>,
    reason: Option<String>,
    ended: Option<i64>,
}

const COLUMNS: &str =
    "g.id, g.white, g.black, COALESCE(w.name, 'Deleted player'), COALESCE(b.name, 'Deleted player'),
     g.days, g.moves, g.fen, g.since, g.draw, g.result, g.reason, g.ended
     FROM mail_games g LEFT JOIN users w ON w.id = g.white LEFT JOIN users b ON b.id = g.black";

impl Letter {
    fn read(r: &Row<'_>) -> rusqlite::Result<Letter> {
        Ok(Letter {
            id: r.get(0)?,
            players: [r.get(1)?, r.get(2)?],
            names: [r.get(3)?, r.get(4)?],
            days: r.get(5)?,
            moves: r.get(6)?,
            fen: r.get(7)?,
            since: r.get(8)?,
            draw: r.get::<_, Option<i64>>(9)?.map(|d| usize::from(d == 1)),
            result: r.get(10)?,
            reason: r.get(11)?,
            ended: r.get(12)?,
        })
    }

    fn ply(&self) -> usize {
        self.moves.split_whitespace().count()
    }

    fn turn(&self) -> Color {
        if self.ply().is_multiple_of(2) {
            Color::White
        } else {
            Color::Black
        }
    }

    fn side_of(&self, user: UserId) -> Option<Color> {
        Color::ALL
            .into_iter()
            .find(|c| self.players[c.index()] == user)
    }

    fn deadline(&self) -> i64 {
        self.since + self.days * DAY
    }

    fn json(&self, user: UserId, now: i64) -> Value {
        json!({
            "id": self.id,
            "white": self.names[0],
            "black": self.names[1],
            "you": self.side_of(user).map(name_of),
            "days": self.days,
            "ply": self.ply(),
            "fen": self.fen,
            "last": self.moves.split_whitespace().next_back(),
            "turn": name_of(self.turn()),
            // Seconds, not a time of day: clocks differ.
            "left": self.ended.is_none().then(|| (self.deadline() - now).max(0)),
            "draw": self.draw.map(|d| if d == 0 { "white" } else { "black" }),
            "result": self.result,
            "reason": self.reason,
            "ended": self.ended,
        })
    }

    /// The board, from the moves.
    fn game(&self) -> Game {
        let mut game = Game::default();
        for uci in self.moves.split_whitespace() {
            let Ok(m) = game.position().parse_uci(uci) else {
                break;
            };
            if game.play(m).is_err() {
                break;
            }
        }
        game
    }
}

fn name_of(c: Color) -> &'static str {
    match c {
        Color::White => "white",
        Color::Black => "black",
    }
}

fn load(conn: &Connection, id: &str, user: UserId) -> Done<Letter> {
    conn.prepare_cached(&format!(
        "SELECT {COLUMNS} WHERE g.id = ?1 AND ?2 IN (g.white, g.black)"
    ))?
    .query_row(params![id, user], Letter::read)
    .optional()?
    .ok_or(NO_GAME)
}

fn end(conn: &Connection, id: &str, ending: Ending, at: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE mail_games SET result = ?2, reason = ?3, ended = ?4, draw = NULL
         WHERE id = ?1 AND ended IS NULL",
        params![
            id,
            ending.result().map_or("*", |r| r.as_str()),
            ending.termination().code(),
            at
        ],
    )?;
    Ok(())
}

/// Ends the person's games whose time is up, and forgets what is long over.
fn settle(conn: &Connection, user: UserId, now: i64) -> rusqlite::Result<()> {
    let late: Vec<Letter> = conn
        .prepare_cached(&format!(
            "SELECT {COLUMNS} WHERE ?1 IN (g.white, g.black) AND g.ended IS NULL
             AND g.since + g.days * {DAY} <= ?2"
        ))?
        .query_map(params![user, now], Letter::read)?
        .collect::<Result<_, _>>()?;
    for g in late {
        // Somebody who never began did not lose a game.
        let ending = if g.ply() < 2 {
            Ending::aborted()
        } else {
            Ending::timeout(g.game().position(), g.turn())
        };
        end(conn, &g.id, ending, now)?;
    }
    conn.execute("DELETE FROM mail_games WHERE ended < ?1", [now - KEEP])?;
    conn.execute(
        "DELETE FROM mail_offers WHERE made < ?1",
        [now - OFFER_LASTS],
    )?;
    Ok(())
}

fn running(conn: &Connection, user: UserId) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM mail_games WHERE ?1 IN (white, black) AND ended IS NULL",
        [user],
        |r| r.get(0),
    )
}

/// An account goes: whoever it was playing wins, as if it had resigned.
pub(crate) fn forget_user(conn: &Connection, user: UserId) -> rusqlite::Result<()> {
    let going: Vec<Letter> = conn
        .prepare(&format!(
            "SELECT {COLUMNS} WHERE ?1 IN (g.white, g.black) AND g.ended IS NULL"
        ))?
        .query_map([user], Letter::read)?
        .collect::<Result<_, _>>()?;
    for g in going {
        let ending = match g.side_of(user) {
            Some(side) if g.ply() >= 2 => Ending::resignation(side),
            _ => Ending::aborted(),
        };
        end(conn, &g.id, ending, unix_now())?;
    }
    conn.execute(
        "DELETE FROM mail_offers WHERE by_user = ?1 OR to_user = ?1",
        [user],
    )?;
    Ok(())
}

impl Store {
    /// Runs `work` on the person's games after ending those out of time.
    fn mail<T>(
        &self,
        user: UserId,
        now: i64,
        work: impl FnOnce(&Connection) -> Done<T>,
    ) -> Done<T> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        settle(&tx, user, now)?;
        // What was settled stays, also when the request itself is refused.
        tx.execute_batch("SAVEPOINT work")?;
        let done = work(&tx);
        if done.is_err() {
            tx.execute_batch("ROLLBACK TO work")?;
        }
        tx.commit()?;
        done
    }

    pub(crate) fn mail_list(&self, user: UserId, now: i64) -> Done<Value> {
        self.mail(user, now, |c| {
            let games: Vec<Value> = c
                .prepare_cached(&format!(
                    "SELECT {COLUMNS} WHERE ?1 IN (g.white, g.black)
                     ORDER BY g.ended IS NOT NULL, COALESCE(-g.ended, g.since + g.days * {DAY})"
                ))?
                .query_map([user], Letter::read)?
                .map(|g| g.map(|g| g.json(user, now)))
                .collect::<Result<_, _>>()?;
            let offers: Vec<Value> = c
                .prepare_cached(
                    "SELECT o.id, b.name, t.name, o.days, o.color, o.by_user = ?1 FROM mail_offers o
                     JOIN users b ON b.id = o.by_user LEFT JOIN users t ON t.id = o.to_user
                     WHERE (o.by_user = ?1 OR o.to_user = ?1 OR o.to_user IS NULL)
                       AND NOT EXISTS (SELECT 1 FROM ties x WHERE x.kind = 4
                         AND ((x.user_id = ?1 AND x.other = o.by_user) OR (x.user_id = o.by_user AND x.other = ?1)))
                     ORDER BY o.to_user IS NULL, o.made DESC LIMIT ?2",
                )?
                .query_map(params![user, SHOWN], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "from": r.get::<_, String>(1)?,
                        "to": r.get::<_, Option<String>>(2)?,
                        "days": r.get::<_, i64>(3)?,
                        "color": r.get::<_, String>(4)?,
                        "mine": r.get::<_, bool>(5)?,
                    }))
                })?
                .collect::<Result<_, _>>()?;
            Ok(json!({ "games": games, "offers": offers }))
        })
    }

    pub(crate) fn mail_turn(&self, user: UserId) -> Done<Value> {
        // Asked for every few minutes by everyone who is signed in, so it
        // only reads.
        let conn = self.reader();
        let (games, offers): (i64, i64) = conn.prepare_cached(&format!(
            "SELECT (SELECT COUNT(*) FROM mail_games WHERE ended IS NULL AND since + days * {DAY} > ?2
                       AND CASE WHEN substr(fen, instr(fen, ' ') + 1, 1) = 'w' THEN white ELSE black END = ?1
                       AND ?1 IN (white, black)),
                    (SELECT COUNT(*) FROM mail_offers WHERE to_user = ?1)"
        ))?.query_row(params![user, unix_now()], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(json!({ "games": games, "offers": offers }))
    }

    pub(crate) fn mail_offer(
        &self,
        user: UserId,
        id: &str,
        to: Option<UserId>,
        days: i64,
        color: &str,
        now: i64,
    ) -> Done<()> {
        if !DAYS.contains(&days) || !["white", "black", "random"].contains(&color) {
            return Err(No::Said(
                StatusCode::BAD_REQUEST,
                "That is not a kind of game there is.",
            ));
        }
        if to == Some(user) {
            return Err(conflict("You cannot play against yourself."));
        }
        self.mail(user, now, |c| {
            if let Some(to) = to
                && crate::people::apart(c, user, to)?
            {
                return Err(conflict("You cannot offer them a game."));
            }
            let added = c.execute(
                "INSERT INTO mail_offers (id, by_user, to_user, days, color, made)
                 SELECT ?1, ?2, ?3, ?4, ?5, ?6
                 WHERE (SELECT COUNT(*) FROM mail_offers WHERE by_user = ?2) < ?7",
                params![id, user, to, days, color, now, MAX_OFFERS],
            )?;
            if added == 0 {
                return Err(conflict(
                    "You have many offers out already. Take one back first.",
                ));
            }
            Ok(())
        })
    }

    pub(crate) fn mail_accept(&self, user: UserId, offer: &str, game: &str, now: i64) -> Done<()> {
        self.mail(user, now, |c| {
            let (by, days, color): (UserId, i64, String) = c
                .query_row(
                    "SELECT by_user, days, color FROM mail_offers
                     WHERE id = ?1 AND by_user <> ?2 AND COALESCE(to_user, ?2) = ?2",
                    params![offer, user],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?
                .ok_or(NO_OFFER)?;
            if crate::people::apart(c, user, by)? {
                return Err(NO_OFFER);
            }
            if running(c, user)? >= MAX_GAMES {
                return Err(conflict("You have many games going. Finish one first."));
            }
            if running(c, by)? >= MAX_GAMES {
                return Err(conflict("They have many games going. Try again later."));
            }
            let first = match color.as_str() {
                "white" => true,
                "black" => false,
                _ => rand::random(),
            };
            let (white, black) = if first { (by, user) } else { (user, by) };
            c.execute("DELETE FROM mail_offers WHERE id = ?1", [offer])?;
            c.execute(
                "INSERT INTO mail_games (id, white, black, days, moves, fen, since)
                 VALUES (?1, ?2, ?3, ?4, '', ?5, ?6)",
                params![
                    game,
                    white,
                    black,
                    days,
                    Game::default().position().to_fen(),
                    now
                ],
            )?;
            Ok(())
        })
    }

    /// Declines an offer, or takes one's own back.
    pub(crate) fn mail_drop_offer(&self, user: UserId, offer: &str) -> Done<()> {
        // Gone already is as good.
        self.conn().execute(
            "DELETE FROM mail_offers WHERE id = ?1 AND ?2 IN (by_user, to_user)",
            params![offer, user],
        )?;
        Ok(())
    }

    pub(crate) fn mail_game(&self, user: UserId, id: &str, now: i64) -> Done<Value> {
        self.mail(user, now, |c| {
            let letter = load(c, id, user)?;
            let game = letter.game();
            let moves: Vec<Value> = game
                .moves()
                .iter()
                .enumerate()
                .map(|(i, &m)| {
                    let [before, after] = [&game.positions()[i], &game.positions()[i + 1]];
                    json!({ "uci": before.uci(m), "san": before.san(m), "fen": after.to_fen() })
                })
                .collect();
            let mut json = letter.json(user, now);
            json["moves"] = moves.into();
            Ok(json)
        })
    }

    /// Plays a move; `ply` is how many moves the player saw.
    pub(crate) fn mail_move(
        &self,
        user: UserId,
        id: &str,
        uci: &str,
        ply: usize,
        now: i64,
    ) -> Done<()> {
        self.mail(user, now, |c| {
            let letter = load(c, id, user)?;
            // The answer to the first try may have been lost on its way.
            if ply + 1 == letter.ply() && letter.moves.split_whitespace().next_back() == Some(uci) {
                return Ok(());
            }
            if letter.ended.is_some() {
                return Err(conflict("That game is over."));
            }
            if ply != letter.ply() {
                return Err(conflict("That move was for an earlier position."));
            }
            let turn = letter.turn();
            if letter.players[turn.index()] != user {
                return Err(conflict("It is not your turn."));
            }
            let mut game = letter.game();
            let illegal = || No::Said(StatusCode::BAD_REQUEST, "That move is not legal.");
            let m = game.position().parse_uci(uci).map_err(|_| illegal())?;
            let uci = game.position().uci(m);
            let ending = game.play(m).map_err(|_| illegal())?;
            c.execute(
                // Moving declines the opponent's offer of a draw.
                "UPDATE mail_games SET moves = trim(moves || ' ' || ?2), fen = ?3, since = ?4,
                   draw = CASE WHEN draw = ?5 THEN draw END WHERE id = ?1",
                params![id, uci, game.position().to_fen(), now, turn.index() as i64],
            )?;
            if let Some(ending) = ending {
                end(c, id, ending, now)?;
            }
            Ok(())
        })
    }

    /// Offers a draw or agrees to one; or declines the opponent's, or takes one's own back.
    pub(crate) fn mail_draw(&self, user: UserId, id: &str, yes: bool, now: i64) -> Done<()> {
        self.mail(user, now, |c| {
            let letter = load(c, id, user)?;
            if letter.ended.is_some() {
                return Err(conflict("That game is over."));
            }
            let side = letter.side_of(user).ok_or(NO_GAME)?.index();
            if yes && letter.draw == Some(1 - side) {
                end(c, id, Ending::agreement(), now)?;
            } else {
                c.execute(
                    "UPDATE mail_games SET draw = ?2 WHERE id = ?1",
                    params![id, yes.then_some(side as i64)],
                )?;
            }
            Ok(())
        })
    }

    pub(crate) fn mail_resign(&self, user: UserId, id: &str, now: i64) -> Done<()> {
        self.mail(user, now, |c| {
            let letter = load(c, id, user)?;
            if letter.ended.is_some() {
                return Err(conflict("That game is over."));
            }
            let side = letter.side_of(user).ok_or(NO_GAME)?;
            let ending = if letter.ply() < 2 {
                Ending::aborted()
            } else {
                Ending::resignation(side)
            };
            end(c, id, ending, now)?;
            Ok(())
        })
    }
}

// ---- Requests ----

pub(crate) fn routes() -> Router<Arc<Hub>> {
    Router::new()
        .route("/api/mail", get(list))
        .route("/api/mail/turn", get(turn))
        .route("/api/mail/offers", post(offer))
        .route("/api/mail/offers/{id}", post(accept).delete(drop_offer))
        .route("/api/mail/games/{id}", get(game).post(play))
        .route("/api/mail/games/{id}/draw", post(draw))
        .route("/api/mail/games/{id}/resign", post(resign))
}

fn nothing() -> Response {
    StatusCode::NO_CONTENT.into_response()
}

async fn list(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    Ok(Json(hub.store().mail_list(me.user, unix_now())?).into_response())
}

async fn turn(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    Ok(Json(hub.store().mail_turn(me.user)?).into_response())
}

#[derive(Deserialize)]
struct OfferArgs {
    #[serde(default)]
    to: Option<String>,
    days: i64,
    color: String,
}

async fn offer(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Json(a): Json<OfferArgs>,
) -> Answer {
    let me = session(&hub, &headers)?;
    let to = match a.to.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        None => None,
        Some(name) => match hub.known_user(name)? {
            Some((id, ..)) => Some(id),
            None => {
                return Err(Refused::new(
                    StatusCode::NOT_FOUND,
                    "There is no account with that name.",
                ));
            }
        },
    };
    let id = hub::random_id(12);
    hub.store()
        .mail_offer(me.user, &id, to, a.days, &a.color, unix_now())?;
    Ok(Json(json!({ "id": id })).into_response())
}

async fn accept(State(hub): State<Arc<Hub>>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let me = session(&hub, &headers)?;
    let game = hub::random_id(12);
    hub.store().mail_accept(me.user, &id, &game, unix_now())?;
    Ok(Json(json!({ "game": game })).into_response())
}

async fn drop_offer(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Answer {
    let me = session(&hub, &headers)?;
    hub.store().mail_drop_offer(me.user, &id)?;
    Ok(nothing())
}

/// Every change answers with the game as it is then.
fn as_it_is(hub: &Hub, user: UserId, id: &str) -> Answer {
    Ok(Json(hub.store().mail_game(user, id, unix_now())?).into_response())
}

async fn game(State(hub): State<Arc<Hub>>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let me = session(&hub, &headers)?;
    as_it_is(&hub, me.user, &id)
}

#[derive(Deserialize)]
struct MoveArgs {
    uci: String,
    ply: usize,
}

async fn play(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(a): Json<MoveArgs>,
) -> Answer {
    let me = session(&hub, &headers)?;
    hub.store()
        .mail_move(me.user, &id, &a.uci, a.ply, unix_now())?;
    as_it_is(&hub, me.user, &id)
}

#[derive(Deserialize)]
struct DrawArgs {
    yes: bool,
}

async fn draw(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(a): Json<DrawArgs>,
) -> Answer {
    let me = session(&hub, &headers)?;
    hub.store().mail_draw(me.user, &id, a.yes, unix_now())?;
    as_it_is(&hub, me.user, &id)
}

async fn resign(State(hub): State<Arc<Hub>>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let me = session(&hub, &headers)?;
    hub.store().mail_resign(me.user, &id, unix_now())?;
    as_it_is(&hub, me.user, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_800_000_000;

    fn two() -> (Store, UserId, UserId) {
        let s = Store::open_in_memory().unwrap();
        let [a, b] = ["Anna", "Ben"].map(|n| s.create_user(n, "x").unwrap());
        (s, a, b)
    }

    fn ok<T>(r: Done<T>) -> T {
        match r {
            Ok(v) => v,
            Err(No::Said(_, text)) => panic!("{text}"),
            Err(No::Broken(e)) => panic!("{e}"),
        }
    }

    fn said<T>(r: Done<T>) -> &'static str {
        match r {
            Err(No::Said(_, text)) => text,
            Err(No::Broken(e)) => panic!("{e}"),
            Ok(_) => "",
        }
    }

    /// Anna has White.
    fn begin(s: &Store, a: UserId, b: UserId) {
        ok(s.mail_offer(a, "o", Some(b), 3, "white", T));
        ok(s.mail_accept(b, "o", "g", T));
    }

    #[test]
    fn a_game_is_offered_played_and_won() {
        let (s, a, b) = two();
        let c = s.create_user("Cleo", "x").unwrap();
        ok(s.mail_offer(a, "o", Some(b), 3, "white", T));
        assert_eq!(said(s.mail_accept(a, "o", "g", T)), "That offer is gone.");
        assert_eq!(said(s.mail_accept(c, "o", "g", T)), "That offer is gone.");
        assert_eq!(ok(s.mail_list(c, T))["offers"], json!([]));
        assert_eq!(ok(s.mail_turn(b))["offers"], 1);
        ok(s.mail_accept(b, "o", "g", T));
        // Taken once, not twice.
        assert_eq!(said(s.mail_accept(b, "o", "h", T)), "That offer is gone.");

        assert_eq!(
            said(s.mail_move(b, "g", "e7e5", 0, T)),
            "It is not your turn."
        );
        assert_eq!(
            said(s.mail_move(a, "g", "e2e5", 0, T)),
            "That move is not legal."
        );
        assert_eq!(
            said(s.mail_move(a, "g", "é", 0, T)),
            "That move is not legal."
        );
        assert_eq!(
            said(s.mail_move(c, "g", "e2e4", 0, T)),
            "There is no such game."
        );
        for (i, uci) in ["f2f3", "e7e5", "g2g4", "d8h4"].iter().enumerate() {
            let who = [a, b][i % 2];
            ok(s.mail_move(who, "g", uci, i, T + i as i64));
            // Sent again because the answer was lost.
            ok(s.mail_move(who, "g", uci, i, T + i as i64));
        }
        let g = ok(s.mail_game(a, "g", T + 9));
        assert_eq!(
            (&g["result"], &g["reason"]),
            (&json!("0-1"), &json!("checkmate"))
        );
        assert_eq!(g["moves"][3]["san"], "Qh4#");
        assert_eq!((&g["you"], &g["left"]), (&json!("white"), &Value::Null));
        assert_eq!(
            said(s.mail_move(a, "g", "a2a3", 4, T)),
            "That game is over."
        );
        assert_eq!(said(s.mail_resign(b, "g", T)), "That game is over.");
        // Kept for a while, then forgotten.
        assert_eq!(ok(s.mail_list(a, T + KEEP))["games"][0]["black"], "Ben");
        assert_eq!(ok(s.mail_list(a, T + KEEP + 9))["games"], json!([]));
    }

    #[test]
    fn whoever_lets_the_days_pass_loses() {
        let (s, a, b) = two();
        begin(&s, a, b);
        // Nobody began: no result.
        let g = ok(s.mail_game(b, "g", T + 3 * DAY));
        assert_eq!(
            (&g["result"], &g["reason"]),
            (&json!("*"), &json!("aborted"))
        );

        ok(s.mail_offer(a, "o2", None, 3, "white", T));
        ok(s.mail_accept(b, "o2", "g2", T));
        ok(s.mail_move(a, "g2", "e2e4", 0, T));
        ok(s.mail_move(b, "g2", "e7e5", 1, T + 3 * DAY - 1));
        let late = T + 6 * DAY;
        assert_eq!(ok(s.mail_game(a, "g2", late - 2))["left"], 1);
        assert_eq!(
            said(s.mail_move(a, "g2", "g1f3", 2, late)),
            "That game is over."
        );
        let g = ok(s.mail_game(b, "g2", late));
        assert_eq!(
            (&g["result"], &g["reason"]),
            (&json!("0-1"), &json!("timeout"))
        );
    }

    #[test]
    fn draws_are_offered_declined_and_agreed() {
        let (s, a, b) = two();
        begin(&s, a, b);
        ok(s.mail_draw(b, "g", true, T));
        assert_eq!(ok(s.mail_game(a, "g", T))["draw"], "black");
        // A move is a no to the other's offer, and leaves one's own standing.
        ok(s.mail_move(a, "g", "e2e4", 0, T));
        assert_eq!(ok(s.mail_game(a, "g", T))["draw"], Value::Null);
        ok(s.mail_draw(b, "g", true, T));
        ok(s.mail_move(b, "g", "e7e5", 1, T));
        ok(s.mail_draw(b, "g", true, T));
        assert_eq!(ok(s.mail_game(b, "g", T))["ended"], Value::Null);
        ok(s.mail_draw(a, "g", false, T));
        assert_eq!(ok(s.mail_game(b, "g", T))["draw"], Value::Null);
        ok(s.mail_draw(a, "g", true, T));
        ok(s.mail_draw(b, "g", true, T));
        assert_eq!(ok(s.mail_game(b, "g", T))["reason"], "agreement");
    }

    #[test]
    fn there_are_limits_and_a_deleted_account_leaves_no_game_hanging() {
        let (s, a, b) = two();
        assert_eq!(
            said(s.mail_offer(a, "x", Some(a), 3, "white", T)),
            "You cannot play against yourself."
        );
        assert!(!said(s.mail_offer(a, "x", None, 2, "white", T)).is_empty());
        for i in 0..MAX_OFFERS {
            ok(s.mail_offer(a, &format!("o{i}"), None, 7, "random", T));
        }
        assert!(said(s.mail_offer(a, "more", None, 7, "random", T)).starts_with("You have many"));
        ok(s.mail_drop_offer(b, "o0"));
        assert_eq!(
            ok(s.mail_list(b, T))["offers"].as_array().unwrap().len(),
            10,
            "nobody takes back an open offer of somebody else"
        );
        ok(s.mail_drop_offer(a, "o0"));
        ok(s.mail_offer(a, "g", Some(b), 7, "white", T));
        ok(s.mail_accept(b, "g", "g", T));
        ok(s.mail_move(a, "g", "d2d4", 0, T));
        ok(s.mail_move(b, "g", "d7d5", 1, T));
        s.delete_user(a).unwrap();
        let list = ok(s.mail_list(b, T));
        assert_eq!(list["offers"], json!([]));
        let g = &list["games"][0];
        assert_eq!(
            (&g["white"], &g["result"], &g["reason"]),
            (
                &json!("Deleted player"),
                &json!("0-1"),
                &json!("resignation")
            )
        );
    }
}
