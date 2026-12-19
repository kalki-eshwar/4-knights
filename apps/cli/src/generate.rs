//! Synthetic games for benchmarks and tests. Moves are random but legal,
//! with a realistic spread of first moves so opening trees have shape.

use std::io::Write;

use rayon::prelude::*;
use sq_rules::{Color, Outcome, Position, Role};

/// xorshift64* — small, fast and reproducible.
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }
}

const FIRST_NAMES: [&str; 40] = [
    "Anna", "Boris", "Chen", "Dana", "Emil", "Farah", "Goran", "Hana", "Ivan", "Jia", "Kofi",
    "Lena", "Mikhail", "Nadia", "Oscar", "Priya", "Quentin", "Rosa", "Sven", "Tara", "Umar",
    "Vera", "Wei", "Ximena", "Yusuf", "Zoe", "Arjun", "Bea", "Carlos", "Dmitri", "Elif", "Femi",
    "Grace", "Hugo", "Ines", "Jonas", "Kira", "Luis", "Maya", "Nikhil",
];

const LAST_NAMES: [&str; 50] = [
    "Abel",
    "Brandt",
    "Costa",
    "Dahl",
    "Eriksen",
    "Fischer",
    "Garcia",
    "Horvat",
    "Ivanov",
    "Jensen",
    "Kowalski",
    "Larsen",
    "Moreau",
    "Novak",
    "Okafor",
    "Petrov",
    "Quinn",
    "Rossi",
    "Sato",
    "Tanaka",
    "Ueda",
    "Varga",
    "Weber",
    "Xu",
    "Yilmaz",
    "Zhang",
    "Andersen",
    "Bauer",
    "Cruz",
    "Dubois",
    "Eze",
    "Fontaine",
    "Gupta",
    "Hansen",
    "Iyer",
    "Jovanovic",
    "Kim",
    "Lopez",
    "Meyer",
    "Nguyen",
    "Olsen",
    "Park",
    "Reyes",
    "Silva",
    "Torres",
    "Ulrich",
    "Vos",
    "Wagner",
    "Young",
    "Ziegler",
];

const EVENTS: [&str; 12] = [
    "City Open",
    "Club Championship",
    "Spring Rapid",
    "Autumn Classic",
    "National League",
    "Online Blitz Arena",
    "University Cup",
    "Masters Invitational",
    "Junior Championship",
    "Seniors Open",
    "Team Cup",
    "Winter Festival",
];

const SITES: [&str; 10] = [
    "Oslo", "Madrid", "Chennai", "Lagos", "Toronto", "Tokyo", "Berlin", "Lima", "Cairo", "Online",
];

/// Popular first moves with rough real-world frequencies (percent).
const FIRST_MOVES: [(&str, usize); 6] = [
    ("e4", 42),
    ("d4", 34),
    ("Nf3", 10),
    ("c4", 9),
    ("g3", 2),
    ("b3", 3),
];

fn pick_weighted(rng: &mut Rng, weights: &[usize]) -> usize {
    let total: usize = weights.iter().sum();
    let mut r = rng.below(total.max(1));
    for (i, &w) in weights.iter().enumerate() {
        if r < w {
            return i;
        }
        r -= w;
    }
    weights.len() - 1
}

fn player(rng: &mut Rng) -> String {
    // A pool of 2000 names; some players appear often, as in real data.
    let i = (rng.below(2000) * rng.below(2000)) / 2000;
    format!("{}, {}", LAST_NAMES[i % 50], FIRST_NAMES[i / 50 % 40])
}

/// One random game as PGN text.
pub fn random_game(seed: u64) -> String {
    let mut rng = Rng::new(seed);
    let mut pos = Position::startpos();
    let mut movetext = String::with_capacity(512);
    let target = 30 + rng.below(110);
    let mut outcome = None;

    for ply in 0..target {
        let moves = pos.legal_moves();
        if moves.is_empty() {
            break;
        }
        let m = if ply == 0 {
            let i = pick_weighted(&mut rng, &FIRST_MOVES.map(|(_, w)| w));
            pos.parse_san(FIRST_MOVES[i].0).expect("legal first move")
        } else {
            let weights: Vec<usize> = moves
                .iter()
                .map(|&m| {
                    if m.promotion_role() == Some(Role::Queen) {
                        12
                    } else if m.promotion_role().is_some() {
                        0
                    } else if pos.occupied().contains(m.to()) {
                        6
                    } else if m.is_castle() {
                        8
                    } else {
                        2
                    }
                })
                .collect();
            moves[pick_weighted(&mut rng, &weights)]
        };
        if pos.turn() == Color::White {
            movetext.push_str(&format!("{}. ", pos.fullmoves()));
        }
        movetext.push_str(&pos.san(m));
        movetext.push(' ');
        pos.play(m);
        if let Some(o) = pos.outcome() {
            outcome = Some(o);
            break;
        }
    }

    let result = match outcome {
        Some(Outcome::Decisive {
            winner: Color::White,
        }) => "1-0",
        Some(Outcome::Decisive {
            winner: Color::Black,
        }) => "0-1",
        Some(Outcome::Draw) => "1/2-1/2",
        None => ["1-0", "0-1", "1/2-1/2"][pick_weighted(&mut rng, &[38, 30, 32])],
    };
    let white = player(&mut rng);
    let mut black = player(&mut rng);
    while black == white {
        black = player(&mut rng);
    }
    let elo = |rng: &mut Rng| 1400 + (rng.below(900) + rng.below(900) + rng.below(900)) / 2;
    format!(
        "[Event \"{}\"]\n[Site \"{}\"]\n[Date \"{}.{:02}.{:02}\"]\n[Round \"{}\"]\n[White \"{}\"]\n[Black \"{}\"]\n[Result \"{}\"]\n[WhiteElo \"{}\"]\n[BlackElo \"{}\"]\n\n{}{}\n\n",
        EVENTS[rng.below(EVENTS.len())],
        SITES[rng.below(SITES.len())],
        1990 + rng.below(36),
        1 + rng.below(12),
        1 + rng.below(28),
        1 + rng.below(9),
        white,
        black,
        result,
        elo(&mut rng),
        elo(&mut rng),
        movetext,
        result,
    )
}

/// SplitMix64's finaliser: spreads nearby inputs over all 64 bits.
fn mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// The seed of game `i` of a set. Hashed together, so different seeds give
/// different games: seeding with `seed + i` made the games of seed 7 those
/// of seed 64 shifted by 57, and importing both found most to be
/// duplicates.
fn game_seed(seed: u64, i: usize) -> u64 {
    mix(mix(seed) ^ (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
}

/// Games generated in parallel per chunk, so writing a large set needs
/// memory for one chunk rather than the whole text.
const CHUNK: usize = 20_000;

/// `count` games generated in parallel; the same seed gives the same text.
/// For large sets, [`write_random_games`] needs memory for one chunk only.
#[cfg_attr(not(test), allow(dead_code))]
pub fn random_games(count: usize, seed: u64) -> String {
    let games: Vec<String> = (0..count)
        .into_par_iter()
        .map(|i| random_game(game_seed(seed, i)))
        .collect();
    games.concat()
}

/// Writes the same games as [`random_games`] to `out`, a chunk at a time.
/// Returns the bytes written.
pub fn write_random_games(out: &mut impl Write, count: usize, seed: u64) -> std::io::Result<u64> {
    write_in_chunks(out, count, seed, CHUNK)
}

fn write_in_chunks(
    out: &mut impl Write,
    count: usize,
    seed: u64,
    chunk: usize,
) -> std::io::Result<u64> {
    let mut written = 0;
    for from in (0..count).step_by(chunk) {
        let to = (from + chunk).min(count);
        let games: Vec<String> = (from..to)
            .into_par_iter()
            .map(|i| random_game(game_seed(seed, i)))
            .collect();
        for game in games {
            out.write_all(game.as_bytes())?;
            written += game.len() as u64;
        }
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_give_different_games_and_writing_matches() {
        let a = random_games(300, 7);
        let b = random_games(300, 64);
        let games = |t: &str| -> std::collections::HashSet<String> {
            t.split("[Event ")
                .filter(|g| !g.is_empty())
                .map(str::to_owned)
                .collect()
        };
        assert!(games(&a).is_disjoint(&games(&b)));
        let mut out = Vec::new();
        let n = write_in_chunks(&mut out, 300, 7, 7).unwrap();
        assert_eq!(n as usize, out.len());
        assert_eq!(String::from_utf8(out).unwrap(), a);
    }
}
