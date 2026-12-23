//! Position index segments.
//!
//! Each segment is an immutable, memory-mapped file covering a contiguous
//! range of game ids. Keys are Zobrist hashes, bucketed by their top `B`
//! bits; within a bucket each key keeps the next 32 bits as a fingerprint
//! (so 32 + B bits identify a position — collisions are astronomically
//! rare, and the tree also checks every move it reports is legal).
//!
//! Positions after at most `INDEX_PLIES` plies are keyed by their own
//! hash. Later ones are keyed by `late_key`, a hash of the pawns and the
//! material only, which stays the same until a pawn moves or a piece is
//! taken: one key stands for every position a game passes through between
//! two such moves, and a search replays the few games under a position's
//! late key to find the position itself. Every position of every game is
//! thus found through the index, at about a third of the size an entry for
//! each late position would take.
//!
//! ```text
//! header  magic "SQPOSIX3" | n_keys u64 | min_gid u32 | max_gid u32
//!         | bucket_bits u32 | n_postings u32 | blob_len u64        (40 bytes)
//! dir     (2^B + 1) x u32   first key index of each bucket
//! fps     n_keys x u32      fingerprints, ascending within a bucket
//! vals    n_keys x u32      top bit set: the only game's id (inline);
//!                           otherwise an offset into the blob
//! nexts   n_keys x u16      next move for inline entries
//! blob    per shared key: varint count, then count x (varint gid delta, u16 next)
//! ```
//!
//! Most positions past the opening occur in a single game, so storing those
//! inline (10 bytes) instead of as a posting list roughly halves the index.
//! "Next move" is the packed move played from the position, or 0 if the
//! game ended there (always 0 under a late key). `n_postings` is the
//! number of (key, game) pairs written, which bounds what a merge holds in
//! memory. Segments of earlier versions ("SQPOSIX2", first 40 plies only)
//! are not loaded, so their games are indexed again when a database is
//! opened.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::map::Mmap;
use rayon::slice::ParallelSliceMut;

use sq_rules::{Color, Position, Role};

use crate::error::{Error, Result};

/// Positions after 0..=INDEX_PLIES plies of each game are indexed by their
/// hash, with the move played next; later ones by `late_key`.
pub const INDEX_PLIES: usize = 40;

const MAGIC: &[u8; 8] = b"SQPOSIX3";
const HEADER_LEN: usize = 40;
const INLINE: u32 = 0x8000_0000;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(crate) struct Posting {
    pub hash: u64,
    pub gid: u32,
    pub next: u16,
}

/// The index key of a position past the first `INDEX_PLIES` plies: a hash
/// of where the pawns stand and how many pieces of each kind each side has.
/// Positions with the same key differ only in where the pieces other than
/// pawns stand, the side to move, castling and en passant rights.
pub(crate) fn late_key(pos: &Position) -> u64 {
    let mut material = 0u64;
    for color in Color::ALL {
        for role in Role::ALL {
            material = material << 4 | u64::from(pos.pieces(color, role).count().min(15) as u8);
        }
    }
    let white = pos.pieces(Color::White, Role::Pawn).0;
    let black = pos.pieces(Color::Black, Role::Pawn).0;
    mix(mix(mix(LATE_SALT ^ material) ^ white) ^ black)
}

/// Keeps late keys apart from the Zobrist hashes of positions.
const LATE_SALT: u64 = 0x6C61_7465_5F70_6177;

/// SplitMix64's finaliser: every input bit affects every output bit.
fn mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// Collects the postings of one game as it is played through: (hash,
/// packed next move) for each distinct position in its first
/// `INDEX_PLIES` plies, then (late key, 0) for each distinct `late_key`
/// after them.
pub(crate) struct GamePostings {
    list: Vec<(u64, u16)>,
    /// Positions added so far.
    plies: usize,
    /// Entries for the first plies; the late keys follow.
    early: usize,
}

impl GamePostings {
    pub(crate) fn new() -> GamePostings {
        GamePostings {
            list: Vec::with_capacity(INDEX_PLIES + 1),
            plies: 0,
            early: 0,
        }
    }

    /// Adds the position after the plies added so far, with the packed
    /// move played from it, or 0 where the game ends.
    pub(crate) fn add(&mut self, pos: &Position, next: u16) {
        if self.plies <= INDEX_PLIES {
            let hash = pos.hash();
            if !self.list.iter().any(|&(h, _)| h == hash) {
                self.list.push((hash, next));
            }
            self.early = self.list.len();
        } else {
            let key = late_key(pos);
            // A key repeats mostly right after itself: look back from the end.
            if !self.list[self.early..].iter().rev().any(|&(k, _)| k == key) {
                self.list.push((key, 0));
            }
        }
        self.plies += 1;
    }

    pub(crate) fn finish(self) -> Vec<(u64, u16)> {
        self.list
    }
}

/// Postings of one stored game (see `GamePostings`).
pub(crate) fn game_postings(start: &Position, moves: &[u8]) -> Vec<(u64, u16)> {
    let mut postings = GamePostings::new();
    let end = crate::encode::decode_moves(start, moves, |pos, m| {
        postings.add(pos, m.raw());
        true
    });
    if let Some(end) = end {
        postings.add(&end, 0);
    }
    postings.finish()
}

fn write_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

#[inline]
fn read_varint(data: &[u8], pos: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    let mut shift = 0;
    loop {
        let b = *data.get(*pos)?;
        *pos += 1;
        v |= ((b & 0x7F) as u64) << shift;
        if b & 0x80 == 0 {
            return Some(v);
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
}

#[inline]
fn u32_at(data: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(data[at..at + 4].try_into().expect("4 bytes"))
}

#[inline]
fn u64_at(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().expect("8 bytes"))
}

/// Bucket bits for a segment with `n_keys` keys: about four keys per bucket.
fn bucket_bits(n_keys: usize) -> u32 {
    let mut bits = 4;
    while bits < 28 && (1usize << (bits + 2)) < n_keys {
        bits += 1;
    }
    bits
}

pub(crate) struct Segment {
    map: Mmap,
    n_keys: usize,
    bits: u32,
    dir_at: usize,
    fps_at: usize,
    vals_at: usize,
    nexts_at: usize,
    blob_at: usize,
    pub min_gid: u32,
    pub max_gid: u32,
    /// (Key, game) pairs written: what rebuilding the segment holds.
    pub n_postings: u32,
    pub path: PathBuf,
}

impl Segment {
    pub fn open(path: &Path) -> Result<Segment> {
        let file = File::open(path)?;
        // SAFETY: segments are written once to a temporary name and renamed
        // into place; they are never modified afterwards, so the mapping
        // cannot change underneath us.
        let map = unsafe { Mmap::map(&file)? };
        let bad = |m: &str| Error::Corrupt(format!("{}: {m}", path.display()));
        if map.len() < HEADER_LEN || &map[0..8] != MAGIC {
            return Err(bad("not a position index segment"));
        }
        let n_keys = u64_at(&map, 8) as usize;
        let min_gid = u32_at(&map, 16);
        let max_gid = u32_at(&map, 20);
        let bits = u32_at(&map, 24);
        let n_postings = u32_at(&map, 28);
        let blob_len = u64_at(&map, 32) as usize;
        if !(1..=32).contains(&bits) {
            return Err(bad("bad bucket size"));
        }
        // A damaged header can hold any numbers: work the layout out
        // without overflowing, then check it matches the file.
        let dir_at = HEADER_LEN;
        let layout = (|| {
            let fps_at = dir_at.checked_add(((1usize << bits) + 1).checked_mul(4)?)?;
            let vals_at = fps_at.checked_add(n_keys.checked_mul(4)?)?;
            let nexts_at = vals_at.checked_add(n_keys.checked_mul(4)?)?;
            let blob_at = nexts_at.checked_add(n_keys.checked_mul(2)?)?;
            Some((
                fps_at,
                vals_at,
                nexts_at,
                blob_at,
                blob_at.checked_add(blob_len)?,
            ))
        })();
        let Some((fps_at, vals_at, nexts_at, blob_at, end)) = layout else {
            return Err(bad("size does not match header"));
        };
        if end != map.len() {
            return Err(bad("size does not match header"));
        }
        // The directory runs from 0 to the key count (each lookup also
        // keeps within it, in case entries in between are damaged).
        let last = dir_at + (1usize << bits) * 4;
        if u32_at(&map, dir_at) != 0 || u32_at(&map, last) as usize != n_keys {
            return Err(bad("damaged bucket directory"));
        }
        Ok(Segment {
            map,
            n_keys,
            bits,
            dir_at,
            fps_at,
            vals_at,
            nexts_at,
            blob_at,
            min_gid,
            max_gid,
            n_postings,
            path: path.to_owned(),
        })
    }

    /// Sorts `postings` and writes them as a new segment at `path` that
    /// covers games `min_gid..=max_gid` (some may have no postings).
    pub fn write(path: &Path, postings: &mut [Posting], min_gid: u32, max_gid: u32) -> Result<()> {
        postings.par_sort_unstable_by_key(|p| (p.hash, p.gid));
        let distinct = postings
            .windows(2)
            .filter(|w| w[0].hash != w[1].hash)
            .count()
            + usize::from(!postings.is_empty());
        let bits = bucket_bits(distinct);
        // Keys are the top 32 + bits bits of the hash; distinct hashes that
        // agree on those are merged (vanishingly rare).
        let key_of = |h: u64| h >> (32 - bits);

        let mut dir = vec![0u32; (1usize << bits) + 1];
        let mut fps: Vec<u32> = Vec::with_capacity(distinct);
        let mut vals: Vec<u32> = Vec::with_capacity(distinct);
        let mut nexts: Vec<u16> = Vec::with_capacity(distinct);
        let mut blob: Vec<u8> = Vec::new();
        let mut group: Vec<(u32, u16)> = Vec::new();

        let mut i = 0;
        while i < postings.len() {
            let key = key_of(postings[i].hash);
            group.clear();
            while i < postings.len() && key_of(postings[i].hash) == key {
                group.push((postings[i].gid, postings[i].next));
                i += 1;
            }
            group.sort_unstable();
            group.dedup_by_key(|(gid, _)| *gid);
            let bucket = (key >> 32) as usize;
            dir[bucket + 1] += 1;
            fps.push(key as u32);
            if group.len() == 1 && group[0].0 < INLINE {
                vals.push(INLINE | group[0].0);
                nexts.push(group[0].1);
            } else {
                let offset = u32::try_from(blob.len())
                    .ok()
                    .filter(|&o| o < INLINE)
                    .ok_or_else(|| Error::Invalid("index segment too large".into()))?;
                vals.push(offset);
                nexts.push(0);
                write_varint(&mut blob, group.len() as u64);
                let mut prev = 0u32;
                for &(gid, next) in &group {
                    write_varint(&mut blob, (gid - prev) as u64);
                    blob.extend_from_slice(&next.to_le_bytes());
                    prev = gid;
                }
            }
        }
        for b in 1..dir.len() {
            dir[b] += dir[b - 1];
        }

        let tmp = path.with_extension("tmp");
        {
            let mut f = std::io::BufWriter::with_capacity(1 << 20, File::create(&tmp)?);
            f.write_all(MAGIC)?;
            f.write_all(&(fps.len() as u64).to_le_bytes())?;
            f.write_all(&min_gid.to_le_bytes())?;
            f.write_all(&max_gid.to_le_bytes())?;
            f.write_all(&bits.to_le_bytes())?;
            let n_postings = u32::try_from(postings.len()).unwrap_or(u32::MAX);
            f.write_all(&n_postings.to_le_bytes())?;
            f.write_all(&(blob.len() as u64).to_le_bytes())?;
            for v in &dir {
                f.write_all(&v.to_le_bytes())?;
            }
            for v in &fps {
                f.write_all(&v.to_le_bytes())?;
            }
            for v in &vals {
                f.write_all(&v.to_le_bytes())?;
            }
            for v in &nexts {
                f.write_all(&v.to_le_bytes())?;
            }
            f.write_all(&blob)?;
            let f = f.into_inner().map_err(|e| e.into_error())?;
            f.sync_all()?;
        }
        std::fs::rename(&tmp, path)?;
        Ok(())
    }

    pub fn n_keys(&self) -> usize {
        self.n_keys
    }

    pub fn size_bytes(&self) -> usize {
        self.map.len()
    }

    /// Games reaching the position with this hash, in increasing id order.
    pub fn lookup(&self, hash: u64) -> Option<PostingIter<'_>> {
        let bucket = (hash >> (64 - self.bits)) as usize;
        let fp = (hash >> (32 - self.bits)) as u32;
        // Kept within the keys even if the directory is damaged.
        let mut hi = (u32_at(&self.map, self.dir_at + (bucket + 1) * 4) as usize).min(self.n_keys);
        let mut lo = (u32_at(&self.map, self.dir_at + bucket * 4) as usize).min(hi);
        while lo < hi {
            let mid = (lo + hi) / 2;
            if u32_at(&self.map, self.fps_at + mid * 4) < fp {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo >= self.n_keys || u32_at(&self.map, self.fps_at + lo * 4) != fp {
            return None;
        }
        let val = u32_at(&self.map, self.vals_at + lo * 4);
        if val & INLINE != 0 {
            let at = self.nexts_at + lo * 2;
            let next = u16::from_le_bytes([self.map[at], self.map[at + 1]]);
            return Some(PostingIter::Inline(Some((val & !INLINE, next))));
        }
        let data = &self.map[self.blob_at..];
        let mut pos = val as usize;
        let count = read_varint(data, &mut pos)?;
        Some(PostingIter::List {
            data,
            pos,
            remaining: count,
            gid: 0,
        })
    }
}

pub(crate) enum PostingIter<'a> {
    Inline(Option<(u32, u16)>),
    List {
        data: &'a [u8],
        pos: usize,
        remaining: u64,
        gid: u32,
    },
}

impl Iterator for PostingIter<'_> {
    /// (game id, packed next move or 0)
    type Item = (u32, u16);

    #[inline]
    fn next(&mut self) -> Option<(u32, u16)> {
        match self {
            PostingIter::Inline(item) => item.take(),
            PostingIter::List {
                data,
                pos,
                remaining,
                gid,
            } => {
                if *remaining == 0 {
                    return None;
                }
                *remaining -= 1;
                let delta = u32::try_from(read_varint(data, pos)?).ok()?;
                *gid = gid.checked_add(delta)?;
                let next = u16::from_le_bytes([*data.get(*pos)?, *data.get(*pos + 1)?]);
                *pos += 2;
                Some((*gid, next))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_and_look_up() {
        // Real keys are Zobrist hashes, spread evenly over all 64 bits.
        const A: u64 = 0x7000_0000_0000_0001;
        const B: u64 = 0x3000_0000_0000_0002;
        let spread = |i: u64| (i + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let dir = std::env::temp_dir().join(format!("sq-index-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("seg.idx");
        let mut postings = vec![
            Posting {
                hash: A,
                gid: 300,
                next: 5,
            },
            Posting {
                hash: B,
                gid: 1,
                next: 9,
            },
            Posting {
                hash: A,
                gid: 2,
                next: 0,
            },
            Posting {
                hash: u64::MAX,
                gid: 70_000,
                next: 1,
            },
        ];
        for i in 0..10_000u64 {
            postings.push(Posting {
                hash: spread(i),
                gid: 1_000 + i as u32,
                next: i as u16,
            });
        }
        Segment::write(&path, &mut postings, 1, 70_000).unwrap();
        let seg = Segment::open(&path).unwrap();
        assert_eq!(seg.n_keys(), 10_003);
        assert_eq!((seg.min_gid, seg.max_gid), (1, 70_000));
        assert_eq!(
            seg.lookup(A).unwrap().collect::<Vec<_>>(),
            vec![(2, 0), (300, 5)]
        );
        assert_eq!(seg.lookup(B).unwrap().collect::<Vec<_>>(), vec![(1, 9)]);
        assert_eq!(
            seg.lookup(u64::MAX).unwrap().collect::<Vec<_>>(),
            vec![(70_000, 1)]
        );
        for i in (0..10_000u64).step_by(97) {
            assert_eq!(
                seg.lookup(spread(i)).unwrap().collect::<Vec<_>>(),
                vec![(1_000 + i as u32, i as u16)]
            );
        }
        assert!(seg.lookup(0x4000_0000_0000_0000).is_none());
        assert!(seg.lookup(0x1234_5678_9ABC_DEF0).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn damaged_segments_fail_cleanly() {
        let spread = |i: u64| (i + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let dir = std::env::temp_dir().join(format!("sq-index-damage-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let good = dir.join("good.idx");
        let mut postings: Vec<Posting> = (0..2_000u64)
            .map(|i| Posting {
                hash: spread(i % 1_500),
                gid: 1 + i as u32,
                next: 1,
            })
            .collect();
        Segment::write(&good, &mut postings, 1, 2_000).unwrap();
        let bytes = std::fs::read(&good).unwrap();
        let damaged = |name: &str, change: &dyn Fn(&mut Vec<u8>)| {
            let mut b = bytes.clone();
            change(&mut b);
            let path = dir.join(name);
            std::fs::write(&path, &b).unwrap();
            path
        };
        // A key count so large the layout would overflow.
        let huge = damaged("huge.idx", &|b| {
            b[8..16].copy_from_slice(&u64::MAX.to_le_bytes())
        });
        assert!(Segment::open(&huge).is_err());
        // A cut-off file.
        let short = damaged("short.idx", &|b| b.truncate(b.len() - 3));
        assert!(Segment::open(&short).is_err());
        // The directory's last entry no longer matches the key count.
        let bits = u32_at(&bytes, 24) as usize;
        let last = HEADER_LEN + (1 << bits) * 4;
        let end = damaged("end.idx", &|b| {
            b[last..last + 4].copy_from_slice(&7u32.to_le_bytes())
        });
        assert!(Segment::open(&end).is_err());
        // Entries in between and the posting lists scrambled: lookups give
        // wrong answers, but never read outside the file or panic.
        let middle = damaged("middle.idx", &|b| {
            for at in (HEADER_LEN + 4..last).step_by(4) {
                b[at..at + 4].copy_from_slice(&u32::MAX.to_le_bytes());
            }
            let blob = b.len() - u64_at(b, 32) as usize;
            for x in &mut b[blob..] {
                *x = 0xFF;
            }
        });
        let seg = Segment::open(&middle).unwrap();
        for i in 0..1_500u64 {
            if let Some(list) = seg.lookup(spread(i)) {
                let _ = list.count();
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
