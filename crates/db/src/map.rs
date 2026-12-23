//! Files read as memory: mapped where the system can, else read whole.

#[cfg(not(target_family = "wasm"))]
pub(crate) use memmap2::Mmap;

/// In a browser the files are in memory already; this is a copy of one.
#[cfg(target_family = "wasm")]
pub(crate) struct Mmap(Vec<u8>);

#[cfg(target_family = "wasm")]
impl Mmap {
    /// # Safety
    /// None is needed; the signature is that of the real one.
    pub(crate) unsafe fn map(mut file: &std::fs::File) -> std::io::Result<Mmap> {
        use std::io::{Read, Seek};
        let mut bytes = Vec::new();
        file.rewind()?;
        file.read_to_end(&mut bytes)?;
        Ok(Mmap(bytes))
    }
}

#[cfg(target_family = "wasm")]
impl std::ops::Deref for Mmap {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        &self.0
    }
}
