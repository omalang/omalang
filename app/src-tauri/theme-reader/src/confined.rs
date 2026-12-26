//! Confined Linux input for the desktop shell.

use std::fs::{File, OpenOptions};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use crate::input::{parse_colors, read_with_flags, ReadError};
use crate::locate::{locate_theme_dir, STATE_DIR_3X, STATE_DIR_4X};
use crate::palette::{palette_from_map, read_theme, FallbackReason, Mode, Palette};

// Linux UAPI flags. ARM and PowerPC use the asm/arm and asm/powerpc values.
#[cfg(any(target_arch = "arm", target_arch = "aarch64", target_arch = "powerpc", target_arch = "powerpc64"))]
const O_DIRECTORY: i32 = 0o40000;
#[cfg(any(target_arch = "arm", target_arch = "aarch64", target_arch = "powerpc", target_arch = "powerpc64"))]
const O_NOFOLLOW: i32 = 0o100000;
#[cfg(not(any(target_arch = "arm", target_arch = "aarch64", target_arch = "powerpc", target_arch = "powerpc64")))]
const O_DIRECTORY: i32 = 0o200000;
#[cfg(not(any(target_arch = "arm", target_arch = "aarch64", target_arch = "powerpc", target_arch = "powerpc64")))]
const O_NOFOLLOW: i32 = 0o400000;

pub(crate) enum Directory {
    Original(PathBuf),
    Confined { current: File, legacy: bool },
}

impl Directory {
    pub(crate) fn locate(home: &Path, confined: bool) -> Option<Directory> {
        if !confined {
            return locate_theme_dir(home).map(Directory::Original);
        }
        let home = open_dir(home, O_NOFOLLOW).ok()?;
        [STATE_DIR_4X, STATE_DIR_3X].into_iter().find_map(|path| {
            let current = open_relative_dir(&home, path).ok()?;
            open_theme(&current).ok()?;
            Some(Directory::Confined {
                current,
                legacy: path == STATE_DIR_3X,
            })
        })
    }

    pub(crate) fn is_legacy(&self) -> bool {
        matches!(self, Self::Confined { legacy: true, .. })
    }

    pub(crate) fn same_parent(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Confined { current: a, .. }, Self::Confined { current: b, .. }) => {
                a.metadata()
                    .ok()
                    .zip(b.metadata().ok())
                    .is_some_and(|(a, b)| a.dev() == b.dev() && a.ino() == b.ino())
            }
            _ => false,
        }
    }

    pub(crate) fn watch_path(&self) -> PathBuf {
        match self {
            Self::Original(path) => path.clone(),
            Self::Confined { current, .. } => fd_path(current),
        }
    }

    pub(crate) fn read(&self, mode: Mode) -> Palette {
        match self {
            Self::Original(path) => read_theme(Some(path), mode),
            Self::Confined { current, .. } => read_palette(current, mode),
        }
    }
}

fn fd_path(dir: &File) -> PathBuf {
    // Reopen paths relative to a pinned directory, even if a different entry
    // replaces that directory's name while a theme switch is in progress.
    PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()))
}

fn open_dir(path: &Path, flags: i32) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .custom_flags(O_DIRECTORY | flags)
        .open(path)
}

fn open_relative_dir(root: &File, relative: &str) -> io::Result<File> {
    let mut dir = root.try_clone()?;
    for component in relative.split('/') {
        dir = open_dir(&fd_path(&dir).join(component), O_NOFOLLOW)?;
    }
    Ok(dir)
}

fn open_theme(current: &File) -> io::Result<File> {
    // Legacy Omarchy can make the theme directory itself a link. The
    // directory it selects is pinned before looking up either allowed file.
    open_dir(&fd_path(current).join("theme"), 0)
}

fn read_palette(current: &File, mode: Mode) -> Palette {
    let contents = open_theme(current)
        .map_err(|error| ReadError::Io(error.kind()))
        .and_then(|theme| {
            let path = fd_path(&theme);
            let text = read_with_flags(&path.join("colors.toml"), O_NOFOLLOW)?;
            let light = std::fs::symlink_metadata(path.join("light.mode"))
                .is_ok_and(|info| info.is_file());
            Ok((text, light))
        });
    match contents {
        Ok((text, light)) => palette_from_map(&parse_colors(&text), light, "-".into(), mode),
        Err(error) => Palette::fallback(mode, "-".into(), FallbackReason::Unreadable(error)),
    }
}
