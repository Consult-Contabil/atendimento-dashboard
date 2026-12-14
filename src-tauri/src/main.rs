#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod redirect;
mod session;
mod vault;
mod web;
const GESTTA_HOST_SUFFIX: &str = "gestta.com.br";

fn main() {
    session::run();
}
