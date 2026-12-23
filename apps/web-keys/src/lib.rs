//! `sq_keys::stretch` for the website's sign-in page. The core, which has it
//! too, is only given to people who are signed in.

use std::cell::RefCell;

thread_local! {
    static KEY: RefCell<[u8; 32]> = const { RefCell::new([0; 32]) };
}

/// Room for `len` bytes, which [`sq_stretch`] frees.
#[unsafe(no_mangle)]
pub extern "C" fn sq_room(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// Makes the key from 16 bytes of salt followed by the password, and returns
/// where it is; null when it cannot.
///
/// # Safety
/// `at` comes from `sq_room(len)` and is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sq_stretch(at: *mut u8, len: usize) -> *const u8 {
    let given = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, len)) };
    let Some((salt, password)) = given.split_at_checked(16) else {
        return std::ptr::null();
    };
    match sq_keys::stretch(password, salt) {
        Ok(key) => KEY.with(|k| {
            *k.borrow_mut() = key;
            k.borrow().as_ptr()
        }),
        Err(_) => std::ptr::null(),
    }
}
