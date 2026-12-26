//! Shared test helpers: unique temp homes and synthetic theme layouts.
#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const TOKYO_4X: &str = include_str!("../themes/tokyo-night-4x.toml");
pub const TOKYO_3X: &str = include_str!("../themes/tokyo-night-3x.toml");
pub const LOW_CONTRAST: &str = include_str!("../themes/low-contrast.toml");
pub const MARKER_LIGHT: &str = include_str!("../themes/marker-light.toml");
pub const INVALID: &str = include_str!("../themes/invalid.toml");
pub const LIGHT: &str = include_str!("../themes/light.toml");

/// A synthetic second dark theme, for switches.
pub const SECOND: &str = "background = \"#101010\"\nforeground = \"#e0e0e0\"\naccent = \"#4fa3ff\"\nselection = \"#303a50\"\n";
/// A synthetic third dark theme, for switches.
pub const THIRD: &str = "background = \"#002b36\"\nforeground = \"#eee8d5\"\naccent = \"#ffb000\"\nselection = \"#174652\"\n";

static COUNTER: AtomicU32 = AtomicU32::new(0);

/// A unique directory under `std::env::temp_dir()`, removed on drop.
pub struct TempHome {
    pub path: PathBuf,
}

impl TempHome {
    pub fn new(tag: &str) -> TempHome {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "omarchy-theme-reader-test-{tag}-{}-{nanos}-{n}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create temp home");
        TempHome { path }
    }

    /// `HOME/.local/state/omarchy/current` (4.x), created.
    pub fn current_4x(&self) -> PathBuf {
        let d = self.path.join(".local/state/omarchy/current");
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// `HOME/.config/omarchy/current` (3.x), created.
    pub fn current_3x(&self) -> PathBuf {
        let d = self.path.join(".config/omarchy/current");
        fs::create_dir_all(&d).unwrap();
        d
    }
}

impl Drop for TempHome {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// Writes `current/theme/colors.toml`, an optional `light.mode` marker and an
/// optional `current/theme.name` in place.
pub fn write_theme(current: &Path, colors: &str, name: Option<&str>, light_marker: bool) {
    let theme = current.join("theme");
    fs::create_dir_all(&theme).unwrap();
    fs::write(theme.join("colors.toml"), colors).unwrap();
    if light_marker {
        fs::write(theme.join("light.mode"), "").unwrap();
    }
    if let Some(n) = name {
        fs::write(current.join("theme.name"), format!("{n}\n")).unwrap();
    }
}

/// Switches the theme the way `omarchy-theme-set` does (v4.6.0): build
/// `next-theme`, remove `theme`, move `next-theme` to `theme`, write
/// `theme.generation`, then write `theme.name`.
pub fn omarchy_switch(current: &Path, colors: &str, name: &str, light_marker: bool) {
    let next = current.join("next-theme");
    let _ = fs::remove_dir_all(&next);
    fs::create_dir_all(&next).unwrap();
    fs::write(next.join("colors.toml"), colors).unwrap();
    if light_marker {
        fs::write(next.join("light.mode"), "").unwrap();
    }
    let _ = fs::remove_dir_all(current.join("theme"));
    fs::rename(&next, current.join("theme")).unwrap();
    fs::write(current.join("theme.generation"), "2\n").unwrap();
    fs::write(current.join("theme.name"), format!("{name}\n")).unwrap();
}

/// `colors` padded with comment lines to exactly 65 KiB: a readable regular
/// UTF-8 file one KiB over the limit.
pub fn oversized(colors: &str) -> String {
    let target = 65 * 1024;
    let mut s = colors.to_string();
    while s.len() + 64 < target {
        s.push_str(&format!("# {}\n", "x".repeat(61)));
    }
    s.push_str(&"#".repeat(target - s.len() - 1));
    s.push('\n');
    s
}
