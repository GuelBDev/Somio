//! Manual core diagnostics; reads one JSON operation per line, without printing credentials.
use std::io::{self, BufRead};

fn main() {
    let cache = std::env::temp_dir().join("sonora-mobile-diagnostics");
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        println!(
            "{}",
            sonora_mobile::request(&line, &cache.to_string_lossy())
        );
    }
}
