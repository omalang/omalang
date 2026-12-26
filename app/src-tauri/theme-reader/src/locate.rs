//! Locating the current theme directory.
//!
//! Paths come from the supplied home directory only, as Omarchy builds them.
//! `XDG_STATE_HOME` is not used.

use std::path::{Path, PathBuf};

/// Omarchy 4.x current-theme directory, relative to the home directory.
pub const STATE_DIR_4X: &str = ".local/state/omarchy/current";
/// Omarchy 3.x current-theme directory, relative to the home directory.
pub const STATE_DIR_3X: &str = ".config/omarchy/current";
/// The palette file, relative to the current-theme directory.
pub const COLORS_FILE: &str = "theme/colors.toml";
/// The theme name file, relative to the current-theme directory.
pub const NAME_FILE: &str = "theme.name";
/// The 3.x light marker, relative to the current-theme directory. Checked by
/// metadata only, never opened.
pub const LIGHT_MODE_FILE: &str = "theme/light.mode";

/// Returns `HOME/.local/state/omarchy/current` if it is a directory, else
/// `HOME/.config/omarchy/current` if it is a directory, else `None`.
///
/// Symlinks are followed (the directory or a parent may be a symlink). Only
/// metadata is read.
pub fn locate_theme_dir(home: &Path) -> Option<PathBuf> {
    [STATE_DIR_4X, STATE_DIR_3X]
        .iter()
        .map(|rel| home.join(rel))
        .find(|p| std::fs::metadata(p).map(|m| m.is_dir()).unwrap_or(false))
}
