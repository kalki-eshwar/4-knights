//! Makes a key from a password, slowly.
//!
//! A 4Knights account's server never gets the password, only a key made from
//! this result. Whoever has the server could still try passwords one after
//! another against that key, so making it is as costly as a phone allows:
//! Argon2id with 64 MB of memory, passed over three times. These numbers are
//! part of every account; changing them needs a new version of the account's
//! keys.

use argon2::{Algorithm, Argon2, Params, Version};

const MEMORY_KIB: u32 = 64 * 1024;
const PASSES: u32 = 3;

/// 32 bytes made from a password and the account's salt.
pub fn stretch(password: &[u8], salt: &[u8]) -> Result<[u8; 32], String> {
    if salt.len() != 16 {
        return Err("The account's salt could not be read.".into());
    }
    let params = Params::new(MEMORY_KIB, PASSES, 1, Some(32)).map_err(|e| e.to_string())?;
    let mut out = [0; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password, salt, &mut out)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn from_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_never_changes_for_an_account() {
        // Checked against the reference implementation (argon2-cffi).
        let salt: Vec<u8> = (0..16).collect();
        let key = stretch(b"correct horse battery staple", &salt).unwrap();
        assert_eq!(to_hex(&key), EXPECTED);
        assert_eq!(from_hex(&to_hex(&key)).unwrap(), key);
        assert!(stretch(b"x", b"short").is_err());
        assert!(from_hex("0g").is_none());
    }

    const EXPECTED: &str = "0d1a3c6523c8f06e4e0af9c515aa5b5448cfebd6838f2d52c3d8b6ef8ddc3c2e";
}
