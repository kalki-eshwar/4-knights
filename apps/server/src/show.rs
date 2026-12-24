//! Games and positions for people who were sent a link and have no account:
//! the page they get has no chess rules in it, so it asks here.
//!
//! | Request | Does |
//! | --- | --- |
//! | `GET /api/games/{id}` | An online game, being played or over, with its positions |
//! | `POST /api/line` | The moves of a line (UCI or SAN) with the position after each |

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use sq_rules::Position;

use crate::accounts::{Answer, Refused, signed_in};
use crate::hub::Hub;
use crate::mail::No;
use crate::protocol::TimeControl;
use crate::store::{Store, reason_code};

/// Moves in a line. The longest games on record have about 540.
const MOST: usize = 1200;

pub(crate) fn routes() -> Router<Arc<Hub>> {
    Router::new()
        .route("/api/games/{id}", get(game))
        .route("/api/line", post(line))
}

/// The moves with their positions, as far as they are legal, and whether all are.
fn play<'a>(start: &Position, moves: impl Iterator<Item = &'a str>) -> (Vec<Value>, bool) {
    let mut pos = start.clone();
    let mut out = Vec::new();
    for text in moves {
        let Ok(m) = pos.parse_uci(text).or_else(|_| pos.parse_san(text)) else {
            return (out, false);
        };
        let (uci, san) = (pos.uci(m), pos.san(m));
        pos.play(m);
        out.push(json!({ "uci": uci, "san": san, "fen": pos.to_fen() }));
    }
    (out, true)
}

#[derive(Deserialize)]
struct Line {
    #[serde(default)]
    fen: Option<String>,
    moves: Vec<String>,
}

/// Nobody needs an account for these, so they stop when the month's traffic
/// is used up, but for people with one; games being played go on.
fn may_show(hub: &Hub, headers: &HeaderMap) -> Result<(), Refused> {
    if hub.traffic_used_up() && signed_in(hub, headers).is_err() {
        return Err(Refused::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "The server has sent all it may this month. Sign in to see this in the app.",
        ));
    }
    Ok(())
}

async fn line(State(hub): State<Arc<Hub>>, headers: HeaderMap, Json(a): Json<Line>) -> Answer {
    may_show(&hub, &headers)?;
    let bad = |text| Refused::new(StatusCode::BAD_REQUEST, text);
    if a.moves.len() > MOST {
        return Err(bad("That game is too long to show."));
    }
    let start = match a.fen.as_deref() {
        None => Position::default(),
        Some(fen) => Position::from_fen(fen).map_err(|_| bad("That is not a position."))?,
    };
    let (moves, all) = play(&start, a.moves.iter().map(String::as_str));
    if !all {
        return Err(bad("The moves of that game are damaged."));
    }
    Ok(Json(json!({ "fen": start.to_fen(), "moves": moves })).into_response())
}

impl Store {
    fn finished_game(&self, id: &str) -> Result<Option<Value>, No> {
        Ok(self
            .reader()
            .prepare_cached(
                "SELECT white, black, result, reason, initial, increment, rated, ended, moves
                 FROM games WHERE id = ?1",
            )?
            .query_row([id], |r| {
                let time = TimeControl {
                    initial: r.get(4)?,
                    increment: r.get(5)?,
                };
                let moves: String = r.get(8)?;
                let (moves, _) = play(&Position::default(), moves.split_whitespace());
                Ok(json!({
                    "white": { "name": r.get::<_, String>(0)? },
                    "black": { "name": r.get::<_, String>(1)? },
                    "result": r.get::<_, String>(2)?,
                    "reason": reason_code(r.get(3)?),
                    "time": time,
                    "category": time.category(),
                    "rated": r.get::<_, bool>(6)?,
                    "ended": r.get::<_, i64>(7)?,
                    "moves": moves,
                    "clock": null,
                }))
            })
            .optional()?)
    }
}

async fn game(State(hub): State<Arc<Hub>>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    may_show(&hub, &headers)?;
    // From memory while it is played, and for a while after.
    if let Some(g) = hub.game_state(&id) {
        let moves: Vec<Value> = (0..g.moves.len())
            .map(|i| json!({ "uci": g.moves[i], "san": g.sans[i], "fen": g.fens[i] }))
            .collect();
        return Ok(Json(json!({
            "white": g.white, "black": g.black, "result": g.result, "reason": g.reason,
            "time": g.time, "category": g.category, "rated": g.rated, "ended": null,
            "moves": moves, "clock": g.clock,
        }))
        .into_response());
    }
    let found = hub.store().finished_game(&id)?;
    match found {
        Some(g) => Ok(Json(g).into_response()),
        None => Err(Refused::new(
            StatusCode::NOT_FOUND,
            "There is no such game.",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_are_read_in_either_notation_and_checked() {
        let start = Position::default();
        let (moves, all) = play(&start, ["e4", "e7e5", "Nf3", "b8c6"].into_iter());
        assert!(all);
        assert_eq!(
            (&moves[1]["san"], &moves[2]["uci"]),
            (&json!("e5"), &json!("g1f3"))
        );
        assert!(!play(&start, ["e4", "e4"].into_iter()).1);
        assert!(!play(&start, ["é"].into_iter()).1);
        assert!(!play(&start, ["<script>"].into_iter()).1);
    }
}
