//! Path handling for the page handler: cleaning a request path, finding the
//! compiled-in file for it, confining content reads to the content folder,
//! byte ranges and content types. No Tauri types here, so it is unit-tested
//! without a window.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Decodes and checks the path of a request address.
///
/// Returns `None` for anything the handler refuses to look at: a bad escape,
/// text that is not UTF-8, a control character, a backslash, an empty segment
/// in the middle, or a `.` or `..` segment. The path is decoded exactly once.
pub fn clean_path(raw: &str) -> Option<String> {
    if !raw.starts_with('/') {
        return None;
    }
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let high = hex(*bytes.get(at + 1)?)?;
            let low = hex(*bytes.get(at + 2)?)?;
            decoded.push(high * 16 + low);
            at += 3;
        } else {
            decoded.push(bytes[at]);
            at += 1;
        }
    }
    let path = String::from_utf8(decoded).ok()?;
    if path.chars().any(|c| c.is_control() || c == '\\') {
        return None;
    }
    let mut segments = path[1..].split('/').peekable();
    while let Some(segment) = segments.next() {
        let last = segments.peek().is_none();
        if segment == "." || segment == ".." || (segment.is_empty() && !last) {
            return None;
        }
    }
    Some(path)
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// The names of the compiled-in files, each with a leading `/`.
#[derive(Debug, Default)]
pub struct AssetIndex {
    keys: HashSet<String>,
}

impl AssetIndex {
    pub fn new(keys: impl IntoIterator<Item = String>) -> AssetIndex {
        let keys = keys
            .into_iter()
            .map(|key| if key.starts_with('/') { key } else { format!("/{key}") })
            .collect();
        AssetIndex { keys }
    }

    pub fn len(&self) -> usize {
        self.keys.len()
    }

    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }

    pub fn contains(&self, key: &str) -> bool {
        self.keys.contains(key)
    }

    /// The file that answers a clean path, as a static host resolves it: the
    /// file itself, then `<path>.html`, then `<path>/index.html`. There is no
    /// fallback to the start page: an unknown path is not found.
    pub fn resolve(&self, path: &str) -> Option<String> {
        let trimmed = path.trim_end_matches('/');
        let candidates = if trimmed.is_empty() {
            vec!["/index.html".to_string()]
        } else if path.ends_with('/') {
            vec![format!("{trimmed}/index.html"), format!("{trimmed}.html")]
        } else {
            vec![path.to_string(), format!("{path}.html"), format!("{path}/index.html")]
        };
        candidates.into_iter().find(|candidate| self.keys.contains(candidate))
    }
}

/// The file under `root` for a clean path below `/content/`. `root` must be
/// the canonical content folder. The result is a regular file that still lies
/// inside `root` after links are resolved; anything else is `None`.
pub fn content_file(root: &Path, relative: &str) -> Option<PathBuf> {
    if relative.is_empty() || relative.ends_with('/') {
        return None;
    }
    let mut path = root.to_path_buf();
    for segment in relative.split('/') {
        // No drive letters, no alternate data streams, no names that Windows
        // rewrites (a trailing dot or space).
        if segment.is_empty() || segment.contains(':') || segment.ends_with('.') || segment.ends_with(' ') {
            return None;
        }
        path.push(segment);
    }
    let real = std::fs::canonicalize(&path).ok()?;
    if !real.starts_with(root) || !real.is_file() {
        return None;
    }
    Some(real)
}

/// One byte range of a `Range` header, as inclusive offsets. Several ranges,
/// other units and ranges outside the file give `None`: the whole file is
/// served then.
pub fn parse_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 {
        return None;
    }
    let (start, end) = spec.split_once('-')?;
    let (start, end) = (start.trim(), end.trim());
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        return Some((len.saturating_sub(suffix), len - 1));
    }
    let start: u64 = start.parse().ok()?;
    let end: u64 = if end.is_empty() { len - 1 } else { end.parse().ok()? };
    if start > end || start >= len {
        return None;
    }
    Some((start, end.min(len - 1)))
}

/// The content type for a file name, by its ending. `None` for an unknown
/// ending.
pub fn mime_for(path: &str) -> Option<&'static str> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let (_, ending) = name.rsplit_once('.')?;
    Some(match ending.to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "wasm" => "application/wasm",
        "pdf" => "application/pdf",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_paths_are_decoded_once() {
        assert_eq!(clean_path("/"), Some("/".into()));
        assert_eq!(clean_path("/library/abc"), Some("/library/abc".into()));
        assert_eq!(clean_path("/library/"), Some("/library/".into()));
        assert_eq!(clean_path("/a%20b/p%C3%A4iv%C3%A4"), Some("/a b/p\u{e4}iv\u{e4}".into()));
        assert_eq!(clean_path("/a%252e%252e/b"), Some("/a%2e%2e/b".into()), "decoded once, not twice");
        assert_eq!(clean_path("/..."), Some("/...".into()), "three dots is a name");
    }

    #[test]
    fn unsafe_paths_are_refused() {
        for bad in [
            "",
            "library",
            "/..",
            "/../x",
            "/a/../b",
            "/a/./b",
            "/a/.",
            "/%2e%2e/x",
            "/a/%2E%2E/b",
            "/a/..%2fb",
            "/a/%2e%2e%2fb",
            "/a\\b",
            "/a%5cb",
            "/a%5C..%5Cb",
            "/a//b",
            "//a",
            "/a%00b",
            "/a%0ab",
            "/a%7fb",
            "/%",
            "/%2",
            "/%zz",
            "/%ff%fe",
        ] {
            assert_eq!(clean_path(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_decoded_slash_cannot_smuggle_a_parent_segment() {
        // "%2f" decodes to "/", so "..%2f" becomes a ".." segment and is refused.
        assert_eq!(clean_path("/content/..%2f..%2fsecret"), None);
        assert_eq!(clean_path("/content/fi%2f..%2f..%2fsecret"), None);
    }

    fn index() -> AssetIndex {
        AssetIndex::new(
            [
                "/index.html",
                "/404.html",
                "/library.html",
                "/library/__shell.html",
                "/settings/index.html",
                "/_next/static/a.js",
                "favicon.ico",
            ]
            .map(String::from),
        )
    }

    #[test]
    fn files_resolve_as_on_a_static_host() {
        let index = index();
        assert_eq!(index.resolve("/"), Some("/index.html".into()));
        assert_eq!(index.resolve("/index.html"), Some("/index.html".into()));
        assert_eq!(index.resolve("/library"), Some("/library.html".into()));
        assert_eq!(index.resolve("/library/"), Some("/library.html".into()));
        assert_eq!(index.resolve("/library/__shell"), Some("/library/__shell.html".into()));
        assert_eq!(index.resolve("/settings"), Some("/settings/index.html".into()));
        assert_eq!(index.resolve("/settings/"), Some("/settings/index.html".into()));
        assert_eq!(index.resolve("/_next/static/a.js"), Some("/_next/static/a.js".into()));
        assert_eq!(index.resolve("/favicon.ico"), Some("/favicon.ico".into()), "keys get a leading slash");
    }

    #[test]
    fn an_unknown_path_is_not_the_start_page() {
        let index = index();
        assert_eq!(index.resolve("/nope"), None);
        assert_eq!(index.resolve("/library/abc"), None);
        assert_eq!(index.resolve("/_next/static/missing.js"), None);
        assert_eq!(index.resolve("/index"), Some("/index.html".into()));
    }

    fn temp_tree(name: &str) -> PathBuf {
        let base = std::env::var_os("POLKU_TEST_TMP")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join(format!("polku-shell-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("content/fi/chunks")).unwrap();
        std::fs::write(base.join("content/fi/manifest.json"), b"{}").unwrap();
        std::fs::write(base.join("content/fi/chunks/a.json"), b"[1]").unwrap();
        std::fs::write(base.join("secret.txt"), b"outside").unwrap();
        base
    }

    #[test]
    fn content_reads_stay_inside_the_folder() {
        let base = temp_tree("confine");
        let root = std::fs::canonicalize(base.join("content")).unwrap();
        assert!(content_file(&root, "fi/manifest.json").is_some());
        assert!(content_file(&root, "fi/chunks/a.json").is_some());
        for bad in [
            "",
            "fi",
            "fi/",
            "fi/chunks",
            "fi/missing.json",
            "../secret.txt",
            "fi/../../secret.txt",
            "fi//manifest.json",
            "C:/Windows/win.ini",
            "fi/manifest.json:stream",
            "fi/manifest.json.",
            "fi/manifest.json ",
            "NUL",
            "fi/CON",
        ] {
            assert_eq!(content_file(&root, bad), None, "{bad:?}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_link_out_of_the_folder_is_refused() {
        let base = temp_tree("link");
        let root = std::fs::canonicalize(base.join("content")).unwrap();
        let link = base.join("content/fi/out.txt");
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(base.join("secret.txt"), &link).is_ok();
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(base.join("secret.txt"), &link).is_ok();
        if made {
            assert_eq!(content_file(&root, "fi/out.txt"), None);
        } else {
            eprintln!("skipped: this account may not create links");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn byte_ranges_are_inclusive_and_bounded() {
        assert_eq!(parse_range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(parse_range("bytes=10-", 100), Some((10, 99)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-200", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=90-200", 100), Some((90, 99)));
        assert_eq!(parse_range(" bytes=5-5 ", 100), Some((5, 5)));
        for bad in ["bytes=100-", "bytes=9-0", "bytes=0-1,5-6", "items=0-1", "bytes=a-b", "bytes=-0", "bytes=", "bytes=-"] {
            assert_eq!(parse_range(bad, 100), None, "{bad}");
        }
        assert_eq!(parse_range("bytes=0-", 0), None);
    }

    #[test]
    fn content_types_follow_the_file_ending() {
        assert_eq!(mime_for("/index.html"), Some("text/html; charset=utf-8"));
        assert_eq!(mime_for("/sentence-worker.mjs"), Some("text/javascript; charset=utf-8"));
        assert_eq!(mime_for("/content/fi/manifest.JSON"), Some("application/json; charset=utf-8"));
        assert_eq!(mime_for("/a/b.woff2"), Some("font/woff2"));
        assert_eq!(mime_for("/library/__next._tree.txt"), Some("text/plain; charset=utf-8"));
        assert_eq!(mime_for("/_headers"), None);
        assert_eq!(mime_for("/a.b/readme"), None);
        assert_eq!(mime_for("/x.unknown"), None);
    }
}
