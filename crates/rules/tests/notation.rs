//! FEN, SAN, UCI and hashing behaviour.

use sq_rules::{Color, FenError, Move, Outcome, Position, Role, SanError, Square};

fn play_san(pos: &mut Position, moves: &str) {
    for san in moves.split_whitespace() {
        let m = pos
            .parse_san(san)
            .unwrap_or_else(|e| panic!("{san} in {}: {e}", pos.to_fen()));
        pos.play(m);
    }
}

#[test]
fn fen_round_trip() {
    for fen in [
        Position::STARTPOS_FEN,
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
        "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
    ] {
        assert_eq!(Position::from_fen(fen).unwrap().to_fen(), fen);
    }
}

#[test]
fn fen_rejects_bad_input() {
    assert!(Position::from_fen("").is_err());
    assert!(Position::from_fen("8/8/8/8/8/8/8/8 w - - 0 1").is_err());
    assert!(Position::from_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1").is_err());
    assert!(Position::from_fen("4k3/8/8/8/8/8/8/4K2R w Q - 0 1").is_err());
    // Black in check with White to move.
    assert!(Position::from_fen("4k3/8/8/8/8/8/8/4KR2 b - - 0 1").is_ok());
    assert!(Position::from_fen("4k3/4R3/8/8/8/8/8/4K3 w - - 0 1").is_err());
}

#[test]
fn fen_rejects_impossible_material() {
    // 24 queens: more than 256 legal moves, which used to overflow the
    // move list and panic in `legal_moves`.
    assert_eq!(
        Position::from_fen("knQQQQQ1/pp5Q/QQ5Q/Q6Q/Q6Q/Q4Q1Q/Q6Q/BQQQQQQK w - - 0 1"),
        Err(FenError::Material)
    );
    // Nine pawns; eight pawns and a second queen; three rooks and a full
    // set of pawns. Black's side mirrors White's.
    for fen in [
        "4k3/8/8/8/P7/8/PPPPPPPP/4K3 w - - 0 1",
        "4k3/8/8/8/8/8/PPPPPPPP/QQ2K3 w - - 0 1",
        "4k3/8/8/8/8/8/PPPPPPPP/RRR1K3 w - - 0 1",
        "4k3/pppppppp/8/8/8/8/8/rrr1K3 w - - 0 1",
    ] {
        assert_eq!(Position::from_fen(fen), Err(FenError::Material), "{fen}");
    }
    // Promoted pieces are fine as long as pawns went missing for them:
    // nine queens, no pawns.
    let pos = Position::from_fen("R6R/3Q4/1Q4Q1/4Q3/2Q4Q/Q4Q2/pp1Q4/kBNN1KB1 w - - 0 1").unwrap();
    assert_eq!(pos.legal_moves().len(), 218);
    assert!(Position::from_fen("4k3/8/8/8/8/8/1PPPPPPP/QQ2K3 w - - 0 1").is_ok());
}

#[test]
fn fen_counts_a_second_bishop_on_one_colour_as_promoted() {
    // Bishops never change colour: two on light squares (d1 and f1, c8
    // and g8) mean one was promoted, which a full set of pawns rules out.
    for fen in [
        "4k3/8/8/8/8/8/PPPPPPPP/3BKB2 w - - 0 1",
        "2b1k1b1/pppppppp/8/8/8/8/8/4K3 w - - 0 1",
    ] {
        assert_eq!(Position::from_fen(fen), Err(FenError::Material), "{fen}");
    }
    // One bishop on each colour (c1 dark, f1 light) is the starting pair;
    // with a pawn gone, a second bishop on one colour is fine too (d1 and
    // f1 light; f8 and h8 dark); and three knights with seven pawns.
    for fen in [
        "4k3/8/8/8/8/8/PPPPPPPP/2B1KB2 w - - 0 1",
        "4k3/8/8/8/8/8/1PPPPPPP/2BBKB2 w - - 0 1",
        "2b1kb1b/1ppppppp/8/8/8/8/8/4K3 w - - 0 1",
        "4k3/8/8/8/8/8/1PPPPPPP/1NN1KN2 w - - 0 1",
    ] {
        assert!(Position::from_fen(fen).is_ok(), "{fen}");
    }
}

#[test]
fn ep_square_only_kept_when_capturable() {
    let mut pos = Position::startpos();
    play_san(&mut pos, "e4");
    assert_eq!(pos.ep_square(), None);
    assert!(pos.to_fen().contains(" b KQkq - "));
    play_san(&mut pos, "d5 e5 f5");
    assert_eq!(pos.ep_square(), Square::parse("f6"));
    let m = pos.parse_san("exf6").unwrap();
    pos.play(m);
    assert_eq!(pos.role_at(Square::parse("f5").unwrap()), None);
}

#[test]
fn incremental_hash_matches_full_hash() {
    let mut pos = Position::startpos();
    play_san(
        &mut pos,
        "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d4 exd4 e5 d5 exf6 dxc4 Re1+ Be6 fxg7 Rg8",
    );
    assert_eq!(pos.hash(), pos.compute_hash());
    // Same position reached by a different move order hashes the same.
    let mut a = Position::startpos();
    play_san(&mut a, "Nf3 Nf6 Nc3 Nc6");
    let mut b = Position::startpos();
    play_san(&mut b, "Nc3 Nc6 Nf3 Nf6");
    assert_eq!(a.hash(), b.hash());
    assert_ne!(a.hash(), Position::startpos().hash());
}

#[test]
fn san_writing() {
    let pos = Position::from_fen("4k3/8/8/8/8/8/R6R/K7 w - - 0 1").unwrap();
    let m = pos.parse_san("Rad2").unwrap();
    assert_eq!(pos.san(m), "Rad2");
    let pos = Position::from_fen("7k/8/8/8/R7/8/8/R3K3 w - - 0 1").unwrap();
    let m = pos.parse_san("R1a3").unwrap();
    assert_eq!(pos.san(m), "R1a3");
    let pos = Position::from_fen("k7/7P/8/8/8/8/8/K7 w - - 0 1").unwrap();
    let m = pos.parse_san("h8=Q+").unwrap();
    assert_eq!(pos.san(m), "h8=Q+");
    assert_eq!(m.promotion_role(), Some(Role::Queen));
    let pos = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1").unwrap();
    let m = pos.parse_san("Ra8").unwrap();
    assert_eq!(pos.san(m), "Ra8#");
    assert_eq!(
        pos.after(m).outcome(),
        Some(Outcome::Decisive {
            winner: Color::White
        })
    );
}

#[test]
fn san_disambiguation() {
    let san = |fen: &str, uci: &str| {
        let pos = Position::from_fen(fen).unwrap();
        let m = pos.parse_uci(uci).unwrap();
        let s = pos.san(m);
        assert_eq!(pos.parse_san(&s), Ok(m), "{fen}: {s}");
        s
    };
    // The c3 knight is pinned by the a5 bishop, so only one knight can go
    // to e4 and no file or rank is needed.
    assert_eq!(san("4k3/8/8/b7/8/2N3N1/8/4K3 w - - 0 1", "g3e4"), "Ne4");
    assert_eq!(san("4k3/8/8/8/8/2N3N1/8/4K3 w - - 0 1", "g3e4"), "Nge4");
    // Same file: the rank; same rank: the file; both: the square.
    assert_eq!(san("4k3/8/8/8/8/N7/8/N3K3 w - - 0 1", "a1c2"), "N1c2");
    assert_eq!(san("4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1", "a1b2"), "Qa1b2");
    assert_eq!(san("4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1", "c1b2"), "Qcb2");
    assert_eq!(san("4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1", "a3b2"), "Q3b2");
    // Captures, promotions with capture, en passant, castling with check.
    assert_eq!(san("1n2k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7b8n"), "axb8=N");
    assert_eq!(san("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6"), "exd6");
    assert_eq!(san("5k2/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1"), "O-O+");
}

#[test]
fn san_parsing_is_lenient_but_correct() {
    let pos = Position::startpos();
    assert_eq!(pos.parse_san("e4"), pos.parse_san("e2e4"));
    assert_eq!(pos.parse_san("Nf3!?"), pos.parse_san("Ng1f3"));
    assert_eq!(pos.parse_san("e5"), Err(SanError::Illegal));
    assert_eq!(pos.parse_san("Zz9"), Err(SanError::Syntax));
    let pos = Position::from_fen("4k3/8/8/8/8/8/R6R/K7 w - - 0 1").unwrap();
    assert_eq!(pos.parse_san("Rd2"), Err(SanError::Ambiguous));
    let pos = Position::from_fen("k7/7P/8/8/8/8/8/K7 w - - 0 1").unwrap();
    assert_eq!(
        pos.parse_san("h8N").unwrap().promotion_role(),
        Some(Role::Knight)
    );
    assert_eq!(
        pos.parse_san("h8").unwrap().promotion_role(),
        Some(Role::Queen)
    );
}

#[test]
fn castling_notation() {
    let pos = Position::from_fen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1").unwrap();
    let short = pos.parse_san("O-O").unwrap();
    let long = pos.parse_san("0-0-0").unwrap();
    assert!(short.is_castle() && long.is_castle());
    assert_eq!(pos.uci(short), "e1g1");
    assert_eq!(pos.uci(long), "e1c1");
    assert_eq!(pos.parse_uci("e1g1"), Ok(short));
    assert_eq!(pos.parse_uci("e1h1"), Ok(short));
    assert_eq!(pos.san(short), "O-O");
    let after = pos.after(short);
    assert_eq!(after.to_fen(), "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1");
}

#[test]
fn chess960_castling_where_king_does_not_move() {
    // King on g1, rook on h1: O-O only moves the rook to f1.
    let pos = Position::from_fen("6kr/8/8/8/8/8/8/R5KR w HAh - 0 1").unwrap();
    assert!(pos.is_chess960());
    let m = pos.parse_san("O-O").unwrap();
    assert_eq!(pos.uci(m), "g1h1");
    let after = pos.after(m);
    assert_eq!(after.board_fen(), "6kr/8/8/8/8/8/8/R4RK1");
    // Queenside: king g1 to c1, rook a1 to d1.
    let m = pos.parse_san("O-O-O").unwrap();
    assert_eq!(pos.after(m).board_fen(), "6kr/8/8/8/8/8/8/2KR3R");
}

#[test]
fn castling_edge_cases() {
    // (what, FEN, castling move, first rank afterwards or None if illegal)
    let cases = [
        (
            "king and rook swap squares",
            "4k3/8/8/8/8/8/8/5KR1 w G - 0 1",
            "O-O",
            Some("5RK1"),
        ),
        (
            "rook between the king and its target",
            "4k3/8/8/8/8/8/8/1K1R4 w D - 0 1",
            "O-O",
            Some("5RK1"),
        ),
        (
            "king one step, rook three",
            "4k3/8/8/8/8/8/8/RK6 w A - 0 1",
            "O-O-O",
            Some("2KR4"),
        ),
        (
            "king already on g1",
            "4k3/8/8/8/8/8/8/6KR w H - 0 1",
            "O-O",
            Some("5RK1"),
        ),
        (
            "a piece on the rook's target square",
            "4k3/8/8/8/8/8/8/RK1N4 w A - 0 1",
            "O-O-O",
            None,
        ),
        (
            "the castling rook shields the king from a rook behind it",
            "4k3/8/8/8/8/8/8/rRK5 w B - 0 1",
            "O-O-O",
            None,
        ),
        (
            "the king's target square is attacked",
            "2r1k3/8/8/8/8/8/8/RK6 w A - 0 1",
            "O-O-O",
            None,
        ),
        (
            "out of check",
            "4k3/8/8/8/8/8/8/R3K2r w Q - 0 1",
            "O-O-O",
            None,
        ),
        (
            "through an attacked square",
            "3rk3/8/8/8/8/8/8/R3K3 w Q - 0 1",
            "O-O-O",
            None,
        ),
        (
            "only the rook crosses an attacked square",
            "1r2k3/8/8/8/8/8/8/R3K3 w Q - 0 1",
            "O-O-O",
            Some("2KR4"),
        ),
    ];
    for (what, fen, san, after) in cases {
        let pos = Position::from_fen(fen).unwrap_or_else(|e| panic!("{what}: {e}"));
        let castles: Vec<Move> = pos
            .legal_moves()
            .iter()
            .copied()
            .filter(|m| m.is_castle())
            .collect();
        match after {
            Some(rank) => {
                let m = pos.parse_san(san).unwrap_or_else(|e| panic!("{what}: {e}"));
                assert_eq!(castles, [m], "{what}");
                let board = pos.after(m).board_fen();
                assert_eq!(board.rsplit('/').next(), Some(rank), "{what}");
                assert_eq!(pos.san(m), san, "{what}");
            }
            None => {
                assert!(castles.is_empty(), "{what}: {castles:?}");
                assert_eq!(pos.parse_san(san), Err(SanError::Illegal), "{what}");
            }
        }
    }
}

#[test]
fn capturing_a_rook_on_its_square_ends_its_castling_right() {
    let mut pos = Position::from_fen("r3k3/8/8/8/8/8/8/R3K2R b KQq - 0 1").unwrap();
    play_san(&mut pos, "Rxa1+");
    // White keeps only the h1 rook's right; Black's rook moved.
    assert_eq!(pos.castling_fen(), "K");
    assert_eq!(pos.hash(), pos.compute_hash());
    // A rook taken by a promoting pawn on its square loses the right too.
    let mut pos = Position::from_fen("r3k2r/1P6/8/8/8/8/8/4K3 w kq - 0 1").unwrap();
    play_san(&mut pos, "bxa8=Q+");
    assert_eq!(pos.castling_fen(), "k");
}

#[test]
fn en_passant_that_would_expose_the_king_along_the_rank() {
    // After d7-d5 the e5 pawn's capture would leave the fifth rank open
    // from h5 to the king on a5: no en passant square, no capture.
    let mut pos = Position::from_fen("3k4/3p4/8/K3P2r/8/8/8/8 b - - 0 1").unwrap();
    play_san(&mut pos, "d5");
    assert_eq!(pos.ep_square(), None);
    assert!(pos.parse_san("exd6").is_err());
    assert_eq!(pos.to_fen(), "3k4/8/8/K2pP2r/8/8/8/8 w - - 0 2");
    // Given in a FEN, the same square is dropped.
    let given = Position::from_fen("3k4/8/8/K2pP2r/8/8/8/8 w - d6 0 2").unwrap();
    assert_eq!(given.ep_square(), None);
    assert!(given.same_position(&pos));
    // Without the rook it stands.
    let open = Position::from_fen("3k4/8/8/K2pP3/8/8/8/8 w - d6 0 2").unwrap();
    assert_eq!(open.ep_square(), Square::parse("d6"));
}

#[test]
fn chess960_start_positions() {
    let classical = Position::chess960_start(518).unwrap();
    assert_eq!(classical.board_fen(), Position::startpos().board_fen());
    assert_eq!(
        Position::chess960_start(0).unwrap().board_fen(),
        "bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR"
    );
    for n in 0..960 {
        let pos = Position::chess960_start(n).unwrap();
        assert!(pos.is_chess960());
        assert_eq!(pos.castling_fen(), "KQkq");
        // 16 pawn moves plus 2-4 knight moves, depending on the setup.
        let count = pos.legal_moves().len();
        assert!((18..=22).contains(&count), "start {n}: {count} moves");
    }
    assert!(Position::chess960_start(960).is_none());
}

#[test]
fn insufficient_material() {
    let draw = [
        "8/8/4k3/8/8/4K3/8/8 w - - 0 1",
        "8/8/4k3/8/8/4KN2/8/8 w - - 0 1",
        "8/2b5/4k3/8/8/4K3/3B4/8 w - - 0 1",
    ];
    for fen in draw {
        assert!(
            Position::from_fen(fen).unwrap().is_insufficient_material(),
            "{fen}"
        );
    }
    let not = [
        "8/8/4k3/8/8/4KNN1/8/8 w - - 0 1",
        "8/3b4/4k3/8/8/4K3/3B4/8 w - - 0 1",
        "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1",
    ];
    for fen in not {
        assert!(
            !Position::from_fen(fen).unwrap().is_insufficient_material(),
            "{fen}"
        );
    }
}

#[test]
fn move_packing_round_trips() {
    let a = Square::parse("e7").unwrap();
    let b = Square::parse("e8").unwrap();
    let m = Move::promotion(a, b, Role::Knight);
    assert_eq!(Move::from_raw(m.raw()), m);
    assert_eq!(m.from(), a);
    assert_eq!(m.to(), b);
    assert_eq!(m.promotion_role(), Some(Role::Knight));
    assert_ne!(m.raw(), 0);
}

#[test]
fn ep_square_must_be_empty_with_empty_origin() {
    // The "capture" would land on White's own king.
    assert!(Position::from_fen("8/8/4K3/3Pp3/8/8/8/k7 w - e6 0 1").is_err());
    // On own and enemy pieces.
    assert!(Position::from_fen("4k3/8/4N3/3Pp3/8/8/8/4K3 w - e6 0 1").is_err());
    assert!(Position::from_fen("4k3/8/4n3/3Pp3/8/8/8/4K3 w - e6 0 1").is_err());
    // The square the pawn came from is occupied.
    assert!(Position::from_fen("4k3/4n3/8/3Pp3/8/8/8/4K3 w - e6 0 1").is_err());
    assert!(Position::from_fen("4k3/8/8/8/3pP3/8/4N3/4K3 b - e3 0 1").is_err());
    // A genuine en passant square is still accepted.
    let pos = Position::from_fen("4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 1").unwrap();
    assert_eq!(pos.ep_square(), Square::parse("e6"));
    // An uncapturable but empty one is still silently dropped.
    let pos = Position::from_fen("4k3/8/8/4p3/8/8/8/4K3 w - e6 0 1").unwrap();
    assert_eq!(pos.ep_square(), None);
}

#[test]
fn move_counters_saturate() {
    let mut pos = Position::from_fen("4k3/8/8/8/8/8/8/4K3 b - - 4294967295 4294967295").unwrap();
    let m = pos.parse_uci("e8d8").unwrap();
    pos.play(m);
    assert_eq!((pos.halfmoves(), pos.fullmoves()), (u32::MAX, u32::MAX));
    pos.play_null();
    assert_eq!(pos.halfmoves(), u32::MAX);
}
