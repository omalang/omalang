//! Safe file input: bounded reads of regular files, the flat `key = "value"`
//! parser, and the metadata-only light marker check.

use std::collections::BTreeMap;
use std::fmt;
use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

/// Largest accepted input file, in bytes (64 KiB). One byte more is rejected.
pub const MAX_FILE_BYTES: u64 = 64 * 1024;

/// Why a theme file could not be used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadError {
    /// The open or the read failed (missing file, permission, I/O error).
    Io(std::io::ErrorKind),
    /// The opened handle is not a regular file (FIFO, device, directory).
    NotRegular,
    /// The file holds more than [`MAX_FILE_BYTES`].
    TooLarge,
    /// The file is not valid UTF-8.
    NotUtf8,
}

impl fmt::Display for ReadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ReadError::Io(kind) => write!(f, "io error: {kind:?}"),
            ReadError::NotRegular => f.write_str("not a regular file"),
            ReadError::TooLarge => write!(f, "larger than {MAX_FILE_BYTES} bytes"),
            ReadError::NotUtf8 => f.write_str("not valid UTF-8"),
        }
    }
}

impl std::error::Error for ReadError {}

/// Reads a small text file safely.
///
/// - Opens read-only with `O_NONBLOCK`, so a FIFO with no writer cannot block
///   the open.
/// - Checks that the opened handle is a regular file (fstat on that same
///   handle), so a path swapped between check and open cannot slip through.
/// - Reads at most `MAX_FILE_BYTES + 1` bytes from that same handle; more than
///   `MAX_FILE_BYTES` is rejected.
/// - Rejects non-UTF-8 content.
pub fn read_limited(path: &Path) -> Result<String, ReadError> {
    read_with_flags(path, 0)
}

pub(crate) fn read_with_flags(path: &Path, flags: i32) -> Result<String, ReadError> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(crate::inotify::O_NONBLOCK | flags)
        .open(path)
        .map_err(|e| ReadError::Io(e.kind()))?;
    let meta = file.metadata().map_err(|e| ReadError::Io(e.kind()))?;
    if !meta.is_file() {
        return Err(ReadError::NotRegular);
    }
    let mut buf = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| ReadError::Io(e.kind()))?;
    if buf.len() as u64 > MAX_FILE_BYTES {
        return Err(ReadError::TooLarge);
    }
    String::from_utf8(buf).map_err(|_| ReadError::NotUtf8)
}

/// True if `path` exists and is a regular file (symlinks followed). Uses
/// metadata only: the file is never opened or read.
pub fn light_mode_exists(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|m| m.is_file())
        .unwrap_or(false)
}

/// Parses flat `key = "value"` lines the way Omarchy's own parser does
/// (`bin/omarchy-theme-color`, v4.6.0). No TOML tables or other forms.
///
/// - Blank lines, lines without `=`, and keys starting with `#` are skipped.
/// - Quote characters and spaces are removed from the key; a key with other
///   characters outside `[A-Za-z0-9_-]` is skipped.
/// - A value holding a quote is the text between its first quote and the next
///   quote (an inline comment after it is ignored); otherwise it is trimmed.
/// - A later line for the same key wins.
///
/// Values are not checked here; the resolver accepts only colour forms.
pub fn parse_colors(text: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for line in text.lines() {
        let Some((raw_key, raw_value)) = line.split_once('=') else {
            continue;
        };
        let key: String = raw_key
            .chars()
            .filter(|c| !matches!(c, '"' | '\'' | ' ' | '\t' | '\r'))
            .collect();
        if key.is_empty() || key.starts_with('#') {
            continue;
        }
        if !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            continue;
        }
        let value = match raw_value.find(['"', '\'']) {
            Some(start) => {
                let rest = &raw_value[start + 1..];
                match rest.find(['"', '\'']) {
                    Some(end) => &rest[..end],
                    None => rest,
                }
            }
            None => raw_value.trim(),
        };
        out.insert(key, value.to_string());
    }
    out
}
