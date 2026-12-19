//! Zobrist keys, generated at compile time from a fixed seed so hashes are
//! stable across builds and machines (the position index depends on that).

pub(crate) struct Keys {
    pub pieces: [[u64; 64]; 12],
    /// Castling right keyed by colour and the castling rook's file.
    pub castling: [[u64; 8]; 2],
    pub ep: [u64; 8],
    pub turn: u64,
}

const fn splitmix(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

const fn make_keys() -> Keys {
    let mut state = 0x0064_5351_5541_5245u64;
    let mut pieces = [[0u64; 64]; 12];
    let mut p = 0;
    while p < 12 {
        let mut sq = 0;
        while sq < 64 {
            pieces[p][sq] = splitmix(&mut state);
            sq += 1;
        }
        p += 1;
    }
    let mut castling = [[0u64; 8]; 2];
    let mut c = 0;
    while c < 2 {
        let mut f = 0;
        while f < 8 {
            castling[c][f] = splitmix(&mut state);
            f += 1;
        }
        c += 1;
    }
    let mut ep = [0u64; 8];
    let mut f = 0;
    while f < 8 {
        ep[f] = splitmix(&mut state);
        f += 1;
    }
    let turn = splitmix(&mut state);
    Keys {
        pieces,
        castling,
        ep,
        turn,
    }
}

pub(crate) static KEYS: Keys = make_keys();
