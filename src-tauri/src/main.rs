// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  let args: Vec<String> = std::env::args().collect();
  if let Some(exit_code) = app_lib::updater::try_run_updater_helper_cli(&args) {
    std::process::exit(exit_code);
  }
  app_lib::run();
}
