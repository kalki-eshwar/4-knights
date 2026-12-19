//! Garbage in, errors out: random and mangled input to every parser and to
//! every function that takes a move or a code, and none of them panics.
//! Whatever FEN parsing accepts must be a position the rest of the crate
//! can work with.

use sq_rules::{
    CastleSide, Color, Ending, Game, GameResult, Move, PlayError, Position, Role, Square,
    Termination, can_checkmate,
};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    fn string(&mut self, alphabet: &[u8], max_len: usize) -> String {
        let len = self.below(max_len + 1);
        (0..len)
            .map(|_| alphabet[self.below(alphabet.len())] as char)
            .collect()
    }

    fn bytes(&mut self, max_len: usize) -> Vec<u8> {
        let len = self.below(max_len + 1);
        (0..len).map(|_| self.next() as u8).collect()
    }
}

const FENS: [&str; 8] = [
    Position::STARTPOS_FEN,
    "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
    "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    "rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3",
    "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9",
    "1r2k1r1/8/8/8/8/8/8/R2K2R1 b GAgb - 12 40",
    "8/8/8/8/8/8/8/K6k w - - 99 120",
];

/// Everything the rest of the crate relies on about a parsed position.
fn assert_sound(pos: &Position, input: &str) {
    for color in Color::ALL {
        assert_eq!(pos.pieces(color, Role::King).count(), 1, "{input}");
        assert!(pos.by_color(color).count() <= 16, "{input}");
        assert!(pos.pieces(color, Role::Pawn).count() <= 8, "{input}");
    }
    let back_ranks = sq_rules::Bitboard::rank(0) | sq_rules::Bitboard::rank(7);
    assert!((pos.by_role(Role::Pawn) & back_ranks).is_empty(), "{input}");
    let them = !pos.turn();
    assert!(
        !pos.is_attacked(pos.king(them), pos.turn(), pos.occupied()),
        "{input}: the side not to move is in check"
    );
    for color in Color::ALL {
        for side in CastleSide::ALL {
            let Some(rook) = pos.castling().rook_square(color, side) else {
                continue;
            };
            let king = pos.king(color);
            assert_eq!(king.rank(), color.back_rank(), "{input}");
            assert!(pos.pieces(color, Role::Rook).contains(rook), "{input}");
            assert_eq!(
                rook.file() > king.file(),
                side == CastleSide::King,
                "{input}"
            );
        }
    }
    let moves = pos.legal_moves();
    if let Some(ep) = pos.ep_square() {
        assert!(
            moves
                .iter()
                .any(|m| m.to() == ep && pos.role_at(m.from()) == Some(Role::Pawn)),
            "{input}: en passant square without a capture"
        );
    }
    assert_eq!(pos.hash(), pos.compute_hash(), "{input}");
    let fen = pos.to_fen();
    let again = Position::from_fen(&fen).unwrap_or_else(|e| panic!("{input} -> {fen}: {e}"));
    assert_eq!(again.to_fen(), fen, "{input}");
    for &m in moves.iter() {
        let after = pos.after(m);
        assert_eq!(after.hash(), after.compute_hash(), "{input}: {m:?}");
        let _ = pos.san(m);
    }
    let _ = pos.outcome();
    let _ = Ending::of_position(pos);
    for color in Color::ALL {
        let _ = can_checkmate(pos, color);
        let _ = Ending::timeout(pos, color);
    }
}

fn try_fen(input: &str) {
    if let Ok(pos) = Position::from_fen(input) {
        assert_sound(&pos, input);
    }
}

#[test]
fn fen_parser_survives_garbage() {
    let mut rng = Rng(0xFE11);
    let alphabet = b"pnbrqkPNBRQK123456789/ -wbWBKQkqAHah0e3e6x";
    for _ in 0..20_000 {
        try_fen(&rng.string(alphabet, 90));
    }
    for _ in 0..5_000 {
        let bytes = rng.bytes(80);
        try_fen(&String::from_utf8_lossy(&bytes));
    }
    // Real FENs with a few characters replaced, inserted or deleted.
    for _ in 0..30_000 {
        let mut chars: Vec<char> = FENS[rng.below(FENS.len())].chars().collect();
        for _ in 0..1 + rng.below(3) {
            let i = rng.below(chars.len() + 1);
            let c = alphabet[rng.below(alphabet.len())] as char;
            match rng.below(3) {
                0 if i < chars.len() => chars[i] = c,
                1 => chars.insert(i, c),
                _ if i < chars.len() => {
                    chars.remove(i);
                }
                _ => {}
            }
        }
        try_fen(&chars.into_iter().collect::<String>());
    }
    // Any board with one king each: random pieces, side, rights and en
    // passant square.
    let pieces = b"PNBRQpnbrq";
    for _ in 0..20_000 {
        let mut board = [None; 64];
        board[rng.below(64)] = Some('K');
        let k = rng.below(64);
        if board[k].is_some() {
            continue;
        }
        board[k] = Some('k');
        for _ in 0..rng.below(24) {
            let sq = rng.below(64);
            if board[sq].is_none() {
                board[sq] = Some(pieces[rng.below(pieces.len())] as char);
            }
        }
        let mut fen = String::new();
        for rank in (0..8).rev() {
            for file in 0..8 {
                fen.push(board[rank * 8 + file].unwrap_or('1'));
            }
            if rank > 0 {
                fen.push('/');
            }
        }
        let turn = if rng.below(2) == 0 { "w" } else { "b" };
        let castling = rng.string(b"KQkqABCDEFGHabcdefgh", 4);
        let castling = if castling.is_empty() {
            "-".into()
        } else {
            castling
        };
        let ep = Square::new(rng.below(64) as u8);
        try_fen(&format!("{fen} {turn} {castling} {ep} 0 1"));
    }
}

#[test]
fn san_and_uci_parsers_survive_garbage() {
    let mut rng = Rng(0x5A4);
    let san_alphabet = b"NBRQKPnbrqkpabcdefgh12345678x=+#-O0o!?: ";
    let uci_alphabet = b"abcdefgh12345678qrbnkpQRBN0-";
    for fen in FENS {
        let pos = Position::from_fen(fen).unwrap();
        let legal = pos.legal_moves();
        for _ in 0..20_000 {
            let s = rng.string(san_alphabet, 9);
            if let Ok(m) = pos.parse_san(&s) {
                assert!(legal.contains(&m), "{fen}: {s} -> {m:?}");
            }
            let s = rng.string(uci_alphabet, 6);
            if let Ok(m) = pos.parse_uci(&s) {
                assert!(legal.contains(&m), "{fen}: {s} -> {m:?}");
            }
            let b = rng.bytes(8);
            if let Ok(m) = pos.parse_san_bytes(&b) {
                assert!(legal.contains(&m), "{fen}: {b:?} -> {m:?}");
            }
            if let Ok(m) = pos.parse_uci(&String::from_utf8_lossy(&b)) {
                assert!(legal.contains(&m), "{fen}: {b:?} -> {m:?}");
            }
        }
        // Null moves and other strings engines and files contain.
        for s in [
            "0000", "--", "Z0", "null", "", " ", "e2e4 ", "e7e8k", "e7e8p", "a1a1",
        ] {
            if let Ok(m) = pos.parse_uci(s) {
                assert!(legal.contains(&m), "{fen}: {s}");
            }
            if let Ok(m) = pos.parse_san(s) {
                assert!(legal.contains(&m), "{fen}: {s}");
            }
        }
    }
}

#[test]
fn any_packed_move_is_refused_unless_legal() {
    for fen in FENS {
        let pos = Position::from_fen(fen).unwrap();
        let legal = pos.legal_moves();
        let mut game = Game::new(pos.clone());
        for raw in 0..=u16::MAX {
            let m = Move::from_raw(raw);
            let ok = legal.contains(&m);
            assert_eq!(pos.is_legal(m), ok, "{fen}: {m:?}");
            // Writing UCI for any move never panics.
            let _ = pos.uci(m);
            let _ = format!("{m:?}");
            if !ok && !game.is_over() {
                assert_eq!(game.play(m), Err(PlayError::Illegal), "{fen}: {m:?}");
            }
        }
        assert_eq!(game.ply(), 0);
        if !game.is_over()
            && let Some(&m) = legal.first()
        {
            assert!(game.play(m).is_ok());
        }
    }
}

#[test]
fn small_parsers_survive_garbage() {
    let mut rng = Rng(0xC0DE);
    for _ in 0..20_000 {
        let s = rng.string(b"abcdefghi0123456789-_ /\\12xX*", 8);
        let _ = Square::parse(&s);
        let _ = Square::from_bytes(s.as_bytes());
        let _ = GameResult::parse(&s);
        let _ = Termination::from_code(&s);
        let b = rng.bytes(6);
        let _ = Square::from_bytes(&b);
        let lossy = String::from_utf8_lossy(&b);
        let _ = GameResult::parse(&lossy);
        let _ = Termination::from_code(&lossy);
    }
    for c in (0..0x3000u32).filter_map(char::from_u32) {
        let _ = Role::from_char(c);
        let _ = sq_rules::Piece::from_char(c);
    }
    for n in 0..=u16::MAX {
        assert_eq!(Position::chess960_start(n).is_some(), n < 960);
    }
}
