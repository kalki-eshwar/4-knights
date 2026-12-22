//! Reading a whole zstd file. Such a file can be several frames after one
//! another, with frames in between that hold no data and are to be skipped:
//! `pzstd`, which packs the big public chess files, writes one of those
//! before every part. The decoder itself reads a single frame.

use std::io::{self, BufRead, Chain, Cursor, Read};

use ruzstd::decoding::{FrameDecoder, StreamingDecoder};

/// The first bytes of a frame, read to see its kind, and the rest.
type Rest<R> = Chain<Cursor<[u8; 4]>, R>;

/// The start of a frame with data.
const FRAME: [u8; 4] = [0x28, 0xb5, 0x2f, 0xfd];

/// Whether a file that starts like this is packed with zstd.
pub(crate) fn is_zstd(start: &[u8]) -> bool {
    start == FRAME || is_skippable(start)
}

/// Any of 0x184D2A50 to 0x184D2A5F, the lowest byte first.
fn is_skippable(start: &[u8]) -> bool {
    matches!(start, [0x50..=0x5f, 0x2a, 0x4d, 0x18])
}

enum State<R: BufRead> {
    /// Before a frame, or at the end.
    Between(R),
    In(Box<StreamingDecoder<Rest<R>, FrameDecoder>>),
    /// All read, or failed.
    Done,
}

/// The unpacked contents of a zstd file.
pub(crate) struct Frames<R: BufRead>(State<R>);

impl<R: BufRead> Frames<R> {
    pub(crate) fn new(packed: R) -> Frames<R> {
        Frames(State::Between(packed))
    }
}

impl<R: BufRead> Read for Frames<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            // Left `Done` on every way out that does not put a state back.
            match std::mem::replace(&mut self.0, State::Done) {
                State::Done => return Ok(0),
                State::Between(mut packed) => {
                    if packed.fill_buf()?.is_empty() {
                        return Ok(0);
                    }
                    let mut start = [0; 4];
                    packed.read_exact(&mut start)?;
                    if is_skippable(&start) {
                        let mut length = [0; 4];
                        packed.read_exact(&mut length)?;
                        let length = u64::from(u32::from_le_bytes(length));
                        if io::copy(&mut (&mut packed).take(length), &mut io::sink())? < length {
                            return Err(io::ErrorKind::UnexpectedEof.into());
                        }
                        self.0 = State::Between(packed);
                        continue;
                    }
                    let decoder = StreamingDecoder::new(Cursor::new(start).chain(packed))
                        .map_err(|e| io::Error::other(format!("not a valid zstd file: {e}")))?;
                    self.0 = State::In(Box::new(decoder));
                }
                State::In(mut decoder) => {
                    let n = decoder.read(buf)?;
                    if n > 0 {
                        self.0 = State::In(decoder);
                        return Ok(n);
                    }
                    self.0 = State::Between(decoder.into_inner().into_inner().1);
                }
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use ruzstd::encoding::{CompressionLevel, compress_to_vec};

    /// `parts` packed as `pzstd` does it.
    pub(crate) fn packed(parts: &[&[u8]]) -> Vec<u8> {
        let mut out = Vec::new();
        for part in parts {
            let frame = compress_to_vec(*part, CompressionLevel::Fastest);
            out.extend([0x50, 0x2a, 0x4d, 0x18, 4, 0, 0, 0]);
            out.extend(u32::try_from(frame.len()).unwrap().to_le_bytes());
            out.extend(frame);
        }
        out
    }

    fn unpack(bytes: &[u8]) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        Frames::new(bytes).read_to_end(&mut out).map(|_| out)
    }

    #[test]
    fn every_frame_is_read_and_the_empty_ones_are_skipped() {
        let long = b"abcdefgh".repeat(50_000);
        let file = packed(&[b"one ", &long, b"", b" three"]);
        assert_eq!(
            unpack(&file).unwrap(),
            [b"one ", &long[..], b" three"].concat()
        );
        // Without the frames in between, too.
        let plain = compress_to_vec(&b"just one"[..], CompressionLevel::Fastest);
        assert_eq!(unpack(&plain).unwrap(), b"just one");
        assert!(unpack(b"").unwrap().is_empty());
    }

    #[test]
    fn a_file_that_breaks_off_is_an_error() {
        let file = packed(&[b"one", &b"two".repeat(1000)]);
        for cut in [file.len() - 1, file.len() - 20, 6, 10, 2] {
            assert!(unpack(&file[..cut]).is_err(), "cut at {cut}");
        }
        assert!(unpack(b"PuzzleId,FEN").is_err());
    }
}
