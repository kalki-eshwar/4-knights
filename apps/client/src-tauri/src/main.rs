// Desktop entry point; mobile builds start from `sq_client::run` directly.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    sq_client::run()
}
