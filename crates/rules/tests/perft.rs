//! Perft against published reference counts. Any wrong count means the
//! move generator is broken.
//!
//! The counts are the well-known published ones: the start position,
//! Kiwipete and positions 3 to 6 from the Chess Programming Wiki, the
//! Chess960 perft list, and the edge-case suite (illegal en passant,
//! castling into and out of check, promotions, discovered and double
//! checks) with each position's colour-flipped twin, which must count the
//! same. The deepest counts (billions of nodes) are `#[ignore]`d; run them
//! with `cargo test -p sq-rules --release -- --ignored`.

use sq_rules::{Position, perft, perft_divide};

fn check(fen: &str, expected: &[u64]) {
    let pos = Position::from_fen(fen).unwrap_or_else(|e| panic!("{fen}: {e}"));
    for (i, &want) in expected.iter().enumerate() {
        let depth = i as u32 + 1;
        let got = perft(&pos, depth);
        assert_eq!(got, want, "{fen} depth {depth}");
    }
}

#[test]
fn startpos() {
    check(
        Position::STARTPOS_FEN,
        &[20, 400, 8_902, 197_281, 4_865_609, 119_060_324],
    );
}

#[test]
fn kiwipete() {
    check(
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        &[48, 2_039, 97_862, 4_085_603, 193_690_690],
    );
}

#[test]
fn position3_en_passant_pins() {
    check(
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        &[14, 191, 2_812, 43_238, 674_624, 11_030_083, 178_633_661],
    );
}

#[test]
fn position4_promotions() {
    let counts = [6, 264, 9_467, 422_333, 15_833_292];
    check(
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
        &counts,
    );
    // The same position with colours reversed.
    check(
        "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1",
        &counts,
    );
}

#[test]
fn position5() {
    check(
        "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
        &[44, 1_486, 62_379, 2_103_487, 89_941_194],
    );
}

#[test]
fn position6() {
    check(
        "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
        &[46, 2_079, 89_890, 3_894_594, 164_075_551],
    );
}

#[test]
fn chess960_positions() {
    let cases: &[(&str, &[u64])] = &[
        (
            "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9",
            &[21, 528, 12_189, 326_672, 8_146_062],
        ),
        (
            "2nnrbkr/p1qppppp/8/1ppb4/6PP/3PP3/PPP2P2/BQNNRBKR w HEhe - 1 9",
            &[21, 807, 18_002, 667_366, 16_253_601],
        ),
        (
            "b1q1rrkb/pppppppp/3nn3/8/P7/1PPP4/4PPPP/BQNNRKRB w GE - 1 9",
            &[20, 479, 10_471, 273_318, 6_417_013],
        ),
        (
            "qbbnnrkr/2pp2pp/p7/1p2pp2/8/P3PP2/1PPP1KPP/QBBNNR1R w hf - 0 9",
            &[22, 593, 13_440, 382_958, 9_183_776],
        ),
        (
            "1nbbnrkr/p1p1ppp1/3p4/1p3P1p/3Pq2P/8/PPP1P1P1/QNBBNRKR w HFhf - 0 9",
            &[28, 1_120, 31_058, 1_171_749, 34_030_312],
        ),
    ];
    for (fen, counts) in cases {
        check(fen, counts);
    }
}

/// Checks one depth only (the shallower ones are covered elsewhere).
fn check_depth(fen: &str, depth: u32, want: u64) {
    let pos = Position::from_fen(fen).unwrap_or_else(|e| panic!("{fen}: {e}"));
    assert_eq!(perft(&pos, depth), want, "{fen} depth {depth}");
}

#[test]
fn edge_case_suite() {
    // (what it tests, position, its colour-flipped twin, depth, count)
    let cases = [
        (
            "en passant that would expose the king",
            "3k4/3p4/8/K1P4r/8/8/8/8 b - - 0 1",
            "8/8/8/8/k1p4R/8/3P4/3K4 w - - 0 1",
            6,
            1_134_888,
        ),
        (
            "en passant that would expose the king, diagonally",
            "8/8/4k3/8/2p5/8/B2P2K1/8 w - - 0 1",
            "8/b2p2k1/8/2P5/8/4K3/8/8 b - - 0 1",
            6,
            1_015_133,
        ),
        (
            "en passant capture gives check",
            "8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1",
            "8/5k2/8/2Pp4/2B5/1K6/8/8 w - d6 0 1",
            6,
            1_440_467,
        ),
        (
            "short castling gives check",
            "5k2/8/8/8/8/8/8/4K2R w K - 0 1",
            "4k2r/8/8/8/8/8/8/5K2 b k - 0 1",
            6,
            661_072,
        ),
        (
            "long castling gives check",
            "3k4/8/8/8/8/8/8/R3K3 w Q - 0 1",
            "r3k3/8/8/8/8/8/8/3K4 b q - 0 1",
            6,
            803_711,
        ),
        (
            "castling rights lost when a rook is captured",
            "r3k2r/1b4bq/8/8/8/8/7B/R3K2R w KQkq - 0 1",
            "r3k2r/7b/8/8/8/8/1B4BQ/R3K2R b KQkq - 0 1",
            4,
            1_274_206,
        ),
        (
            "castling through attacked squares",
            "r3k2r/8/3Q4/8/8/5q2/8/R3K2R b KQkq - 0 1",
            "r3k2r/8/5Q2/8/8/3q4/8/R3K2R w KQkq - 0 1",
            4,
            1_720_476,
        ),
        (
            "promotion out of check",
            "2K2r2/4P3/8/8/8/8/8/3k4 w - - 0 1",
            "3K4/8/8/8/8/8/4p3/2k2R2 b - - 0 1",
            6,
            3_821_001,
        ),
        (
            "discovered check",
            "8/8/1P2K3/8/2n5/1q6/8/5k2 b - - 0 1",
            "5K2/8/1Q6/2N5/8/1p2k3/8/8 w - - 0 1",
            5,
            1_004_658,
        ),
        (
            "promotion gives check",
            "4k3/1P6/8/8/8/8/K7/8 w - - 0 1",
            "8/k7/8/8/8/8/1p6/4K3 b - - 0 1",
            6,
            217_342,
        ),
        (
            "underpromotion gives check",
            "8/P1k5/K7/8/8/8/8/8 w - - 0 1",
            "8/8/8/8/8/k7/p1K5/8 b - - 0 1",
            6,
            92_683,
        ),
        (
            "self stalemate",
            "K1k5/8/P7/8/8/8/8/8 w - - 0 1",
            "8/8/8/8/8/p7/8/k1K5 b - - 0 1",
            6,
            2_217,
        ),
        (
            "stalemate and checkmate",
            "8/k1P5/8/1K6/8/8/8/8 w - - 0 1",
            "8/8/8/8/1k6/8/K1p5/8 b - - 0 1",
            7,
            567_584,
        ),
        (
            "double check",
            "8/8/2k5/5q2/5n2/8/5K2/8 b - - 0 1",
            "8/5k2/8/5N2/5Q2/2K5/8/8 w - - 0 1",
            4,
            23_527,
        ),
    ];
    for (what, fen, twin, depth, want) in cases {
        for f in [fen, twin] {
            let pos = Position::from_fen(f).unwrap_or_else(|e| panic!("{what}: {f}: {e}"));
            assert_eq!(perft(&pos, depth), want, "{what}: {f} depth {depth}");
        }
    }
}

#[test]
fn most_legal_moves_on_record() {
    // Petrović's position: 218 legal moves, the most any position has.
    check(
        "R6R/3Q4/1Q4Q1/4Q3/2Q4Q/Q4Q2/pp1Q4/kBNN1KB1 w - - 0 1",
        &[218],
    );
}

#[test]
fn divide_adds_up() {
    let pos =
        Position::from_fen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1")
            .unwrap();
    let divide = perft_divide(&pos, 3);
    assert_eq!(divide.len(), 48);
    assert_eq!(divide.iter().map(|(_, n)| n).sum::<u64>(), 97_862);
    assert!(perft_divide(&pos, 0).is_empty());
    assert_eq!(perft(&pos, 0), 1);
}

#[test]
#[ignore = "billions of nodes: run in release"]
fn deep() {
    check_depth(Position::STARTPOS_FEN, 7, 3_195_901_860);
    check_depth(
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        6,
        8_031_647_685,
    );
    check_depth(
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
        6,
        706_045_033,
    );
    check_depth(
        "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
        6,
        6_923_051_137,
    );
    check_depth(
        "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9",
        6,
        227_689_589,
    );
}
