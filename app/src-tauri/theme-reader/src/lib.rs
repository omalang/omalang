//! Reads the current Omarchy theme palette, checks it, watches the theme
//! directory for switches and emits a `--t-*` token map.
//!
//! Read a theme: locate, read, resolve,
//! check, watch, emit. It uses `std` only. The watch backend sits behind the
//! [`Watcher`] trait; [`InotifyWatcher`] is the built-in Linux backend.
//!
//! Quick use:
//!
//! ```no_run
//! use omarchy_theme_reader::{spawn, Config, InotifyWatcher};
//!
//! let home = std::env::var_os("HOME").expect("HOME").into();
//! let watcher = InotifyWatcher::new().expect("inotify");
//! let handle = spawn(Config::new(home), Box::new(watcher), |e| {
//!     println!("{}", e.log_line());
//! })
//! .expect("start");
//! println!("{}", handle.initial().to_json());
//! ```

#![deny(unsafe_code)]

mod confined;
mod inotify;
mod input;
mod locate;
mod palette;
mod watch;

pub use inotify::InotifyWatcher;
pub use input::{light_mode_exists, parse_colors, read_limited, ReadError, MAX_FILE_BYTES};
pub use locate::{
    locate_theme_dir, COLORS_FILE, LIGHT_MODE_FILE, NAME_FILE, STATE_DIR_3X, STATE_DIR_4X,
};
pub use palette::{
    contrast, luminance, palette_from_map, parse_hex, read_theme, resolve, validate_theme_name,
    FallbackReason, Mode, Palette, Roles, Source, TokenMap, TOKEN_NAMES,
};
pub use watch::{
    format_log_line, is_reload_event, spawn, spawn_channel, Cause, Config, Emission, EventKind,
    Handle, WatchEvent, Watcher,
};
