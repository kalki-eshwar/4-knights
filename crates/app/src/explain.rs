//! Why a move was a mistake, in words.
//!
//! Everything said here is read off the board: the engine's line after the
//! move, and the one it would have played instead, are gone through, and what
//! is taken on the way is counted. Where that explains nothing (a mistake of
//! position, say), nothing is said rather than something vague.

use serde::{Deserialize, Serialize};
use sq_rules::{Bitboard, Color, Move, Position, Role, Square};

#[derive(Deserialize)]
pub struct ExplainArgs {
    /// The position before the move.
    pub fen: String,
    /// The move that was played.
    pub played: String,
    /// The engine's line from there, and the one after the move played.
    #[serde(default)]
    pub best: Vec<String>,
    #[serde(default)]
    pub reply: Vec<String>,
    /// The scores before and after, in centipawns from White's side.
    pub before: i32,
    pub after: i32,
    /// Moves to mate before and after, positive if White mates.
    #[serde(default)]
    pub mate_before: Option<i32>,
    #[serde(default)]
    pub mate_after: Option<i32>,
    /// The opponent's move before it, and the position that was played in.
    #[serde(default)]
    pub last_fen: Option<String>,
    #[serde(default)]
    pub last: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct Explained {
    /// What the move allowed or gave away.
    pub why: Option<String>,
    /// What the better move does.
    pub better: Option<String>,
}

struct Step {
    mv: Move,
    san: String,
    by: Color,
    taken: Option<(Role, Square)>,
    promoted: Option<Role>,
    after: Position,
}

/// What the capture of `m` takes, and where.
fn taken_by(pos: &Position, m: Move) -> Option<(Role, Square)> {
    if m.is_castle() {
        return None;
    }
    if let Some(role) = pos.role_at(m.to()) {
        return Some((role, m.to()));
    }
    // En passant: a pawn that changes file onto an empty square.
    (pos.role_at(m.from()) == Some(Role::Pawn) && m.from().file() != m.to().file()).then(|| {
        (
            Role::Pawn,
            Square::from_coords(m.to().file(), m.from().rank()),
        )
    })
}

fn read(pos: &Position, text: &str) -> Option<Move> {
    pos.parse_san(text)
        .ok()
        .or_else(|| pos.parse_uci(text).ok())
}

fn step(pos: &Position, m: Move) -> Step {
    Step {
        mv: m,
        san: pos.san(m),
        by: pos.turn(),
        taken: taken_by(pos, m),
        promoted: m.promotion_role(),
        after: pos.after(m),
    }
}

fn walk(from: &Position, line: &[String]) -> Vec<Step> {
    let mut pos = from.clone();
    let mut out = Vec::new();
    for text in line {
        let Some(m) = read(&pos, text) else { break };
        let s = step(&pos, m);
        pos = s.after.clone();
        out.push(s);
    }
    out
}

const fn worth(role: Role) -> i32 {
    match role {
        Role::Pawn => 1,
        Role::Knight | Role::Bishop => 3,
        Role::Rook => 5,
        Role::Queen => 9,
        Role::King => 0,
    }
}

const fn name(role: Role) -> &'static str {
    match role {
        Role::Pawn => "pawn",
        Role::Knight => "knight",
        Role::Bishop => "bishop",
        Role::Rook => "rook",
        Role::Queen => "queen",
        Role::King => "king",
    }
}

/// What one side has won once the captures of a line are over.
struct Haul {
    gain: i32,
    /// The number of half-moves until then.
    upto: usize,
    words: String,
}

/// Half-moves within which something must be won for a move to be said to win
/// it: much later than that, it has more to do with the moves between.
const SOON: usize = 12;

/// What `side` wins in a line. Counted only where the taking has stopped: two
/// quiet half-moves follow, so nothing is about to be taken back.
fn haul(steps: &[Step], side: Color) -> Option<Haul> {
    let loud = |s: &Step| s.taken.is_some() || s.promoted.is_some();
    let mut balance = 0;
    let mut quiet: Vec<(usize, i32)> = Vec::new();
    for (i, s) in steps.iter().enumerate() {
        let got = s.taken.map_or(0, |(r, _)| worth(r)) + s.promoted.map_or(0, |r| worth(r) - 1);
        balance += if s.by == side { got } else { -got };
        let rest = &steps[i + 1..];
        if rest.len() >= 2 && !loud(&rest[0]) && !loud(&rest[1]) {
            quiet.push((i + 1, balance));
        }
    }
    let end = quiet.last()?.1;
    // The first moment from which it is not given back.
    let &(upto, gain) = quiet
        .iter()
        .find(|(n, b)| *n <= SOON && *b >= 1 && *b <= end)?;
    let words = spoils(&steps[..upto], side)?;
    Some(Haul { gain, upto, words })
}

/// "a rook for a bishop": what `side` took less what it gave.
fn spoils(steps: &[Step], side: Color) -> Option<String> {
    let mut got: Vec<Role> = Vec::new();
    let mut gave: Vec<Role> = Vec::new();
    let mut made = None;
    for s in steps {
        if let Some((r, _)) = s.taken {
            if s.by == side {
                got.push(r);
            } else {
                gave.push(r);
            }
        }
        if s.by == side {
            made = s.promoted.or(made);
        }
    }
    // Like for like is no gain, and a knight for a bishop is like for like.
    got.retain(|g| match gave.iter().position(|v| worth(*v) == worth(*g)) {
        Some(i) => {
            gave.remove(i);
            false
        }
        None => true,
    });
    let mut words = match (list(&got), list(&gave)) {
        (Some(g), Some(v)) => format!("wins {g} for {v}"),
        (Some(g), None) => format!("wins {g}"),
        (None, _) => String::new(),
    };
    if let Some(r) = made {
        if !words.is_empty() {
            words += " and ";
        }
        words += &format!("gets a new {}", name(r));
    }
    (!words.is_empty()).then_some(words)
}

/// "a knight and two pawns".
fn list(roles: &[Role]) -> Option<String> {
    const MANY: [&str; 7] = ["", "a", "two", "three", "four", "five", "six"];
    let parts: Vec<String> = [
        Role::Queen,
        Role::Rook,
        Role::Bishop,
        Role::Knight,
        Role::Pawn,
    ]
    .into_iter()
    .filter_map(|r| {
        let n = roles.iter().filter(|x| **x == r).count();
        (n > 0).then(|| {
            format!(
                "{} {}{}",
                MANY.get(n).unwrap_or(&"many"),
                name(r),
                if n > 1 { "s" } else { "" }
            )
        })
    })
    .collect();
    join(parts)
}

fn join(mut parts: Vec<String>) -> Option<String> {
    let last = parts.pop()?;
    Some(if parts.is_empty() {
        last
    } else {
        format!("{} and {last}", parts.join(", "))
    })
}

fn guards(pos: &Position, sq: Square, by: Color) -> Bitboard {
    pos.attackers_to(sq, pos.occupied()) & pos.by_color(by)
}

/// A move whose piece attacks two things at once, one of which it goes on to
/// take in the line: "attacks the king and the rook on a8 at once".
fn fork(steps: &[Step], upto: usize) -> Option<String> {
    let first = steps.first()?;
    if first.mv.is_castle() {
        return None;
    }
    let (pos, at) = (&first.after, first.mv.to());
    let me = pos.role_at(at)?;
    let them = first.by.other();
    let hit: Vec<(Role, Square)> = pos
        .by_color(them)
        .into_iter()
        .filter(|sq| guards(pos, *sq, first.by).contains(at))
        .filter_map(|sq| Some((pos.role_at(sq)?, sq)))
        .filter(|(r, sq)| {
            *r == Role::King
                || worth(*r) > worth(me)
                || (*r != Role::Pawn && guards(pos, *sq, them).is_empty())
        })
        .collect();
    if hit.len() < 2 {
        return None;
    }
    // Followed, as it may go somewhere else first.
    let mut here = at;
    let takes = steps[1..upto].iter().filter(|s| s.by == first.by).any(|s| {
        if s.mv.from() != here {
            return false;
        }
        here = s.mv.to();
        s.taken.is_some_and(|t| hit.contains(&t))
    });
    if !takes {
        return None;
    }
    let mut hit = hit;
    hit.sort_by_key(|(r, _)| if *r == Role::King { -100 } else { -worth(*r) });
    join(
        hit.iter()
            .map(|(r, sq)| match r {
                Role::King => "the king".into(),
                _ => format!("the {} on {sq}", name(*r)),
            })
            .collect(),
    )
    .map(|what| format!("attacks {what} at once"))
}

pub fn explain(a: &ExplainArgs) -> Result<Explained, String> {
    let pos = Position::from_fen(&a.fen).map_err(|e| e.to_string())?;
    let played = read(&pos, &a.played).ok_or("That move is not possible there.")?;
    let me = pos.turn();
    let sign = if me.is_white() { 1 } else { -1 };
    // The move and what follows, as what it took itself counts too.
    let mut line = vec![a.played.clone()];
    line.extend(a.reply.iter().cloned());
    let line = walk(&pos, &line);
    let (Some(first), reply) = (line.first(), &line[1..]) else {
        return Ok(Explained::default());
    };
    let best = walk(&pos, &a.best);
    let lost = sign * (a.before - a.after);
    // A gain on the board that the score knows nothing of explains nothing.
    let counts = |gain: i32| lost >= 40 * gain.min(9);
    // Whose mate it is: ours is positive.
    let mate = |m: Option<i32>| m.map(|m| m * sign).filter(|m| *m != 0);
    let (had, have) = (mate(a.mate_before), mate(a.mate_after));

    let theirs = haul(&line, me.other());
    let with_best = haul(&best, me.other()).map_or(0, |h| h.gain);
    let why = if first.after.is_stalemate() && sign * a.before > 0 {
        Some("It is stalemate: the game is drawn.".into())
    } else if let (Some(n), false) = (
        have.filter(|n| *n < 0).map(i32::abs),
        had.is_some_and(|n| n < 0),
    ) {
        reply.first().map(|r| {
            if n == 1 {
                format!("It allows mate at once: {}.", r.san)
            } else {
                format!("It allows mate in {n}, starting with {}.", r.san)
            }
        })
    } else {
        theirs
            .filter(|h| h.gain > with_best && counts(h.gain))
            .and_then(|h| gave_away(&pos, first, reply, &h))
    };

    let better = best.first().filter(|b| b.mv != played).and_then(|b| {
        if let (Some(n), false) = (had.filter(|n| *n > 0), have.is_some_and(|n| n > 0)) {
            return Some(if n == 1 {
                format!("{} was mate.", b.san)
            } else {
                format!("{} was the start of mate in {n}.", b.san)
            });
        }
        let ours = haul(&best, me)?;
        let anyway = haul(&line, me).map_or(0, |h| h.gain);
        if ours.gain <= anyway || !counts(ours.gain - anyway) {
            return None;
        }
        if let Some((role, sq)) = retakes(a, &pos, b) {
            return Some(format!("{} takes back the {} on {sq}.", b.san, name(role)));
        }
        Some(match fork(&best, ours.upto) {
            Some(f) => format!("{} {f} and {}.", b.san, ours.words),
            None => format!("{} {}.", b.san, ours.words),
        })
    });
    Ok(Explained { why, better })
}

/// The opponent's move before took something, and `b` takes back there.
fn retakes(a: &ExplainArgs, pos: &Position, b: &Step) -> Option<(Role, Square)> {
    let before = Position::from_fen(a.last_fen.as_deref()?).ok()?;
    let last = read(&before, a.last.as_deref()?)?;
    if !before.after(last).same_position(pos) {
        return None;
    }
    let (role, _) = taken_by(&before, last)?;
    (b.taken?.1 == last.to()).then_some((role, last.to()))
}

/// How the opponent wins something after the move `first`.
fn gave_away(pos: &Position, first: &Step, reply: &[Step], h: &Haul) -> Option<String> {
    let r = reply.first()?;
    let (me, them) = (first.by, r.by);
    let Some((role, sq)) = r.taken else {
        return Some(match fork(reply, h.upto - 1) {
            Some(f) => format!("It allows {}, which {f} and {}.", r.san, h.words),
            None => format!("It allows {}, which {}.", r.san, h.words),
        });
    };
    // Only taken back there: what is won comes later.
    if !first.mv.is_castle()
        && sq == first.mv.to()
        && first.taken.is_some_and(|(t, _)| worth(t) >= worth(role))
    {
        return Some(format!(
            "After {} the opponent {} in the moves that follow.",
            r.san, h.words
        ));
    }
    let what = name(role);
    let after = &first.after;
    let bare = guards(after, sq, me).is_empty();
    let moved = after.role_at(first.mv.to()).map_or("piece", name);
    let end = format!("{} {}.", r.san, h.words);
    Some(if !first.mv.is_castle() && sq == first.mv.to() {
        if bare {
            format!("Nothing protects the {what} on {sq}: {end}")
        } else {
            format!("The {what} can be taken on {sq}: {end}")
        }
    } else if guards(pos, sq, them).is_empty() {
        // Something stood in the way, or the piece only came under attack now.
        if after.role_at(first.mv.from()).is_none() && !first.mv.is_castle() {
            format!("It opens the way to the {what} on {sq}: {end}")
        } else {
            format!("It leaves the {what} on {sq} to be taken: {end}")
        }
    } else if !first.mv.is_castle()
        && guards(pos, sq, me).contains(first.mv.from())
        && !guards(after, sq, me).contains(first.mv.to())
    {
        format!("The {moved} no longer protects the {what} on {sq}: {end}")
    } else if bare {
        format!("It leaves the {what} on {sq} without protection: {end}")
    } else {
        format!("It leaves the {what} on {sq} to be taken: {end}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(
        fen: &str,
        played: &str,
        best: &str,
        reply: &str,
        scores: (i32, i32),
        mates: (Option<i32>, Option<i32>),
    ) -> Explained {
        let words = |s: &str| s.split_whitespace().map(str::to_owned).collect();
        explain(&ExplainArgs {
            fen: fen.into(),
            played: played.into(),
            best: words(best),
            reply: words(reply),
            before: scores.0,
            after: scores.1,
            mate_before: mates.0,
            mate_after: mates.1,
            last_fen: None,
            last: None,
        })
        .unwrap()
    }
    const NO: (Option<i32>, Option<i32>) = (None, None);

    #[test]
    fn a_piece_put_where_it_can_be_taken() {
        // 1. e4 e5 2. Nf3 Nc6 3. Nxe5? Nxe5.
        let fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
        let e = said(fen, "f3e5", "Bb5 a6 Ba4", "Nxe5 d4 Ng6 Nc3", (30, -250), NO);
        assert_eq!(
            e.why.unwrap(),
            "Nothing protects the knight on e5: Nxe5 wins a knight for a pawn."
        );
        assert_eq!(e.better, None);
    }

    #[test]
    fn a_fork_is_called_what_it_is() {
        // The black king on e8 and the rook on a8 are open to Nc7+.
        let fen = "r3k3/p6p/8/3N4/8/8/7P/6K1 b q - 0 1";
        let e = said(
            fen,
            "h7h6",
            "Kd7 Kf2 Ra1",
            "Nc7+ Kd7 Nxa8 h5 Kf2",
            (20, 500),
            NO,
        );
        assert_eq!(
            e.why.unwrap(),
            "It allows Nc7+, which attacks the king and the rook on a8 at once and wins a rook."
        );
    }

    #[test]
    fn mates_that_were_allowed_or_missed() {
        // Fool's mate.
        let fen = "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2";
        let e = said(
            fen,
            "g2g4",
            "Nc3 Nf6",
            "Qh4#",
            (-50, -1000),
            (None, Some(-1)),
        );
        assert_eq!(e.why.unwrap(), "It allows mate at once: Qh4#.");
        let fen = "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1";
        let e = said(
            fen,
            "a1a2",
            "Ra8#",
            "g6 Ra8+ Kg7",
            (1000, 500),
            (Some(1), None),
        );
        assert_eq!(e.better.unwrap(), "Ra8# was mate.");
        // A slower mate is no mistake to speak of.
        let e = said(fen, "a1a2", "Ra8#", "g6", (1000, 1000), (Some(1), Some(4)));
        assert_eq!(e, Explained::default());
    }

    #[test]
    fn a_protector_that_leaves() {
        // The bishop on d3 keeps the knight on e4 from the rook on e8.
        let fen = "4r1k1/5ppp/8/8/4N3/3B4/5PPP/6K1 w - - 0 1";
        let e = said(fen, "d3a6", "f3 g6 Kf2", "Rxe4 f3 Ra4 Bb5", (50, -400), NO);
        assert_eq!(
            e.why.unwrap(),
            "The bishop no longer protects the knight on e4: Rxe4 wins a knight."
        );
    }

    #[test]
    fn what_is_taken_back_at_once_is_not_won() {
        let fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
        // An exchange, a line that is cut off in the middle of one, and a score that knows of no loss.
        for (reply, after) in [
            ("exd4 Nxd4 Nxd4 Qxd4 d6 Nc3", -60),
            ("exd4", -60),
            ("exd4 c3 d6 Bc4", 25),
        ] {
            let e = said(fen, "d2d4", "Bb5 a6 Ba4", reply, (30, after), NO);
            assert_eq!(e, Explained::default(), "{reply}");
        }
    }

    #[test]
    fn what_the_move_took_itself_counts() {
        // Bxf6 Qxf6 is an exchange, though the reply takes a bishop.
        let fen = "3qr1k1/5ppp/5n2/6B1/8/8/5PPP/3QR1K1 w - - 0 1";
        let e = said(fen, "g5f6", "Rxe8+", "Qxf6 Qa4 Rd8 h3", (100, -100), NO);
        assert_eq!(e.why, None);
    }

    #[test]
    fn a_pawn_taken_back_is_not_the_one_that_is_won() {
        let fen = "r1bqk2r/p1pn2p1/1p3p2/3pP2p/PP1Pp3/2P1b3/1BQ1P1PP/RN1K1B1R w kq - 0 14";
        let reply = "Nxf6 h3 c5 Bc1 cxd4 cxd4 Bxd4 Ra3 O-O";
        let e = said(fen, "e5f6", "", reply, (-164, -543), NO);
        assert_eq!(
            e.why.unwrap(),
            "After Nxf6 the opponent wins a pawn in the moves that follow."
        );
    }

    #[test]
    fn a_missed_capture_and_one_that_takes_back() {
        // Black's queen on d5 is loose.
        let fen = "4k3/pp3ppp/8/3q4/8/2N5/PP3PPP/4K3 w - - 0 1";
        let e = said(fen, "a2a3", "Nxd5 a6 Kd2 h6", "Qxg2 Ne4", (600, -500), NO);
        assert_eq!(e.better.unwrap(), "Nxd5 wins a queen.");
        // The same, when the queen has just taken a rook there.
        let mut a = ExplainArgs {
            fen: fen.into(),
            played: "a2a3".into(),
            best: ["Nxd5", "a6", "Kd2", "h6"].map(String::from).into(),
            reply: vec![],
            before: 600,
            after: -500,
            mate_before: None,
            mate_after: None,
            last_fen: Some("3qk3/pp3ppp/8/3R4/8/2N5/PP3PPP/4K3 b - - 0 1".into()),
            last: Some("Qxd5".into()),
        };
        assert_eq!(
            explain(&a).unwrap().better.unwrap(),
            "Nxd5 takes back the rook on d5."
        );
        // One that has nothing to do with the position is left out.
        a.last = Some("Kf8".into());
        assert_eq!(explain(&a).unwrap().better.unwrap(), "Nxd5 wins a queen.");
    }

    #[test]
    fn stalemate_and_nonsense() {
        let fen = "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1";
        let e = said(fen, "f1f7", "Qf8#", "", (1000, 0), (Some(1), None));
        assert_eq!(e.why.unwrap(), "It is stalemate: the game is drawn.");
        assert_eq!(e.better.unwrap(), "Qf8# was mate.");
        let bad = |fen: &str, played: &str| {
            explain(&ExplainArgs {
                fen: fen.into(),
                played: played.into(),
                best: vec!["xx".into()],
                reply: vec!["é".into()],
                before: i32::MIN / 4,
                after: i32::MAX / 4,
                mate_before: Some(0),
                mate_after: Some(0),
                last_fen: Some("?".into()),
                last: None,
            })
        };
        assert!(bad("nonsense", "e2e4").is_err());
        assert!(bad(Position::STARTPOS_FEN, "e2e5").is_err());
        assert_eq!(
            bad(Position::STARTPOS_FEN, "e2e4").unwrap(),
            Explained::default()
        );
    }
}
