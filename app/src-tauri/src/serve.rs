//! The page handler: answers every request of the app window from local files.
//!
//! App files (pages, scripts, styles, fonts) are compiled into the program.
//! `/content/**` is read from the content folder beside the app. The rewrite,
//! redirect and header rules are the export's own `_redirects` and `_headers`
//! files, so this host behaves like the Cloudflare one.

use std::borrow::Cow;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use tauri::http::{header, HeaderName, HeaderValue, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime};

use crate::resolve::{clean_path, content_file, mime_for, parse_range, AssetIndex};
use crate::rules::{Route, Rules};

pub type Body = Cow<'static, [u8]>;

const THEME_PATH: &str = "/__desktop/theme.css";
const CONTENT_PREFIX: &str = "/content/";
const CSP: &str = "Content-Security-Policy";
const CSP_REPORT_ONLY: &str = "Content-Security-Policy-Report-Only";

/// What the handler needs, built once at start.
pub struct Shell {
    rules: Result<Rules, String>,
    index: AssetIndex,
    content_root: Option<PathBuf>,
    base_policy: Option<String>,
    #[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
    pub(crate) theme: crate::theme::Stylesheet,
    #[cfg(feature = "proof")]
    pub proof: Option<crate::proof::Proof>,
}

/// An answer, with the notes that the proof log records.
pub struct Answer {
    pub status: u16,
    /// Where the bytes came from: `app`, `content`, `rule`, `proof` or `none`.
    pub source: &'static str,
    /// The file or address that answered, after the rules.
    pub resolved: String,
    pub content_type: &'static str,
    pub policy: Option<String>,
    pub extra: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Answer {
    fn plain(status: u16, source: &'static str, text: &str) -> Answer {
        Answer {
            status,
            source,
            resolved: String::new(),
            content_type: "text/plain; charset=utf-8",
            policy: None,
            extra: Vec::new(),
            body: text.as_bytes().to_vec(),
        }
    }
}

impl Shell {
    pub fn new<R: Runtime>(app: &AppHandle<R>) -> Shell {
        let resolver = app.asset_resolver();
        let index = AssetIndex::new(resolver.iter().map(|(key, _)| key.into_owned()));
        let text = |key: &str| -> String {
            if !index.contains(key) {
                return String::new();
            }
            resolver
                .get(key.to_string())
                .map(|asset| String::from_utf8_lossy(&asset.bytes).into_owned())
                .unwrap_or_default()
        };
        let rules = Rules::parse(&text("/_redirects"), &text("/_headers"));
        let base_policy = app.config().app.security.csp.as_ref().map(|csp| csp.to_string());
        Shell {
            rules,
            index,
            content_root: content_root(app),
            base_policy,
            #[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
            theme: crate::theme::Stylesheet::default(),
            #[cfg(feature = "proof")]
            proof: crate::proof::Proof::from_env(),
        }
    }

    pub fn summary(&self) -> String {
        format!(
            "files={} rules={} content={}",
            self.index.len(),
            match &self.rules {
                Ok(rules) => format!("{}+{}", rules.route_count(), rules.header_block_count()),
                Err(error) => format!("ERROR {error}"),
            },
            self.content_root.as_ref().map(|p| p.display().to_string()).unwrap_or_else(|| "none".into()),
        )
    }

    fn survey(&self) -> bool {
        #[cfg(feature = "proof")]
        {
            self.proof.as_ref().is_some_and(|proof| proof.survey)
        }
        #[cfg(not(feature = "proof"))]
        {
            false
        }
    }
}

/// The content folder: `content` in the app's resource folder, else `content`
/// beside the program. A proof build may name another folder.
fn content_root<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(feature = "proof")]
    if let Some(dir) = std::env::var_os("POLKU_CONTENT_DIR") {
        candidates.push(PathBuf::from(dir));
    }
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("content"));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(PathBuf::from)) {
        candidates.push(dir.join("content"));
    }
    candidates
        .into_iter()
        .filter_map(|dir| std::fs::canonicalize(dir).ok())
        .find(|dir| dir.is_dir())
}

// Keep Tauri's asset-specific startup hashes and use the packaged
// configuration's connect-src for every response, including worker scripts.
fn effective_policy(asset: Option<&str>, base: Option<&str>) -> Option<String> {
    let Some(asset) = asset else {
        return base.map(str::to_owned);
    };
    let is_connect = |directive: &str| directive.split_whitespace().next() == Some("connect-src");
    let Some(connect) = base.and_then(|policy| policy.split(';').find(|entry| is_connect(entry))) else {
        return Some(asset.to_owned());
    };
    let mut directives: Vec<&str> = asset.split(';')
        .map(str::trim)
        .filter(|entry| !entry.is_empty() && !is_connect(entry))
        .collect();
    directives.push(connect.trim());
    Some(directives.join("; "))
}

/// Answers one request of the app window.
pub fn respond<R: Runtime>(app: &AppHandle<R>, request: &Request<Vec<u8>>) -> Response<Body> {
    let shell = app.state::<Shell>();
    let method = request.method().clone();
    let raw_path = request.uri().path().to_string();
    let mut answer = answer(app, &shell, request, &method, &raw_path);

    // Every answer carries the policy. A page gets its own, with the hashes of
    // its inline start-up scripts. Scripts need one too: a worker takes its
    // policy from its own script, not from the page that started it.
    let report_only = shell.survey() && answer.source != "proof";
    let policy = effective_policy(answer.policy.as_deref(), shell.base_policy.as_deref());

    #[cfg(feature = "proof")]
    if let Some(proof) = &shell.proof {
        proof.log_request(method.as_str(), &raw_path, &answer, policy.as_deref(), report_only);
    }

    let mut builder = Response::builder()
        .status(StatusCode::from_u16(answer.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR))
        .header(header::CONTENT_TYPE, answer.content_type);
    for (name, value) in &answer.extra {
        if let (Ok(name), Ok(value)) = (HeaderName::from_bytes(name.as_bytes()), HeaderValue::from_str(value)) {
            builder = builder.header(name, value);
        }
    }
    if let Some(policy) = policy {
        if let Ok(value) = HeaderValue::from_str(&policy) {
            builder = builder.header(if report_only { CSP_REPORT_ONLY } else { CSP }, value);
        }
    }
    let body = if method == Method::HEAD { Vec::new() } else { std::mem::take(&mut answer.body) };
    builder
        .body(Cow::Owned(body))
        .unwrap_or_else(|_| Response::new(Cow::Borrowed(&b"response error"[..])))
}

/// The answer for a redirect rule. WebKitGTK shows the empty body of a 302
/// from the app's own scheme instead of following it, so outside Windows the
/// answer is a small page that sends the window on at once.
fn redirect_answer(to: String, status: u16, mut extra: Vec<(String, String)>) -> Answer {
    if cfg!(windows) {
        let mut answer = Answer::plain(status, "rule", "");
        answer.resolved = to.clone();
        answer.extra = extra;
        answer.extra.push(("Location".into(), to));
        return answer;
    }
    let escaped = to
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    extra.push(("Cache-Control".into(), "no-store".into()));
    let body = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta http-equiv=\"refresh\" content=\"0;url={escaped}\"><title>Omalang</title></head><body></body></html>"
    );
    Answer {
        status: 200,
        source: "rule",
        resolved: to,
        content_type: "text/html; charset=utf-8",
        policy: None,
        extra,
        body: body.into_bytes(),
    }
}

fn answer<R: Runtime>(
    app: &AppHandle<R>,
    shell: &Shell,
    request: &Request<Vec<u8>>,
    method: &Method,
    raw_path: &str,
) -> Answer {
    let Some(path) = clean_path(raw_path) else {
        return Answer::plain(400, "none", "bad request path");
    };

    #[cfg(feature = "proof")]
    if let Some(proof) = &shell.proof {
        if let Some(answer) = proof.answer(method, &path, request.body()) {
            return answer;
        }
    }

    if method != Method::GET && method != Method::HEAD {
        return Answer::plain(405, "none", "method not allowed");
    }
    let rules = match &shell.rules {
        Ok(rules) => rules,
        Err(error) => return Answer::plain(500, "none", &format!("the host rules of this build are broken: {error}")),
    };
    let extra = rules.headers_for(&path);

    let target = match target_for(rules, &shell.index, &path) {
        Target::Redirect { to, status } => return redirect_answer(to, status, extra),
        Target::Serve(target) => target,
        Target::Theme => return theme_answer(shell),
        Target::Reserved => return Answer::plain(404, "none", "not found"),
    };

    let mut answer = if let Some(relative) = target.strip_prefix(CONTENT_PREFIX) {
        content_answer(shell, request, relative, &target)
    } else {
        app_answer(app, shell, &target)
    };
    let mut headers = extra;
    headers.append(&mut answer.extra);
    answer.extra = headers;
    answer
}

/// What answers a clean path, before any file is read.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Redirect { to: String, status: u16 },
    /// The address whose file is served: the path itself or a rewrite's target.
    Serve(String),
    Theme,
    Reserved,
}

/// Applies the host rules to a path.
///
/// A redirect always applies, as on Pages. A rewrite (status 200) stands in
/// for an address that has no file of its own, so an exported file at the
/// address itself wins over it. Without that, a family rule such as
/// `/pathways/*` swallows the real page `/pathways/browse` and every exported
/// file below the family's folder, and the window shows the family's shell
/// page with the wrong member ("Pathway unavailable").
pub(crate) fn target_for(rules: &Rules, index: &AssetIndex, path: &str) -> Target {
    if path == THEME_PATH {
        return Target::Theme;
    }
    if path.starts_with("/__desktop/") || path == "/__desktop" {
        return Target::Reserved;
    }
    match rules.route(path) {
        Route::Redirect { to, status } => Target::Redirect { to, status },
        Route::Rewrite { to } => {
            if index.resolve(path).is_some() {
                Target::Serve(path.to_string())
            } else if to.starts_with("/__desktop/") || to == "/__desktop" {
                Target::Reserved
            } else {
                Target::Serve(to)
            }
        }
        Route::Pass => Target::Serve(path.to_string()),
    }
}

#[cfg(not(all(target_os = "linux", feature = "omarchy-theme")))]
fn theme_answer(_shell: &Shell) -> Answer {
    Answer::plain(404, "none", "not found")
}

#[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
fn theme_answer(shell: &Shell) -> Answer {
    Answer {
        status: 200,
        source: "theme",
        resolved: THEME_PATH.into(),
        content_type: "text/css; charset=utf-8",
        policy: None,
        extra: vec![("Cache-Control".into(), "no-store".into())],
        body: shell.theme.css(),
    }
}

fn app_answer<R: Runtime>(app: &AppHandle<R>, shell: &Shell, target: &str) -> Answer {
    let found = shell.index.resolve(target);
    let (status, key) = match found {
        Some(key) => (200, key),
        None if shell.index.contains("/404.html") => (404, "/404.html".to_string()),
        None => return Answer::plain(404, "none", "not found"),
    };
    // `key` names a compiled-in file exactly, so the resolver cannot fall back
    // to another file.
    let Some(asset) = app.asset_resolver().get(key.clone()) else {
        return Answer::plain(404, "none", "not found");
    };
    Answer {
        status,
        source: "app",
        content_type: mime_for(&key).unwrap_or("application/octet-stream"),
        resolved: key,
        policy: asset.csp_header,
        extra: Vec::new(),
        body: asset.bytes,
    }
}

fn content_answer(shell: &Shell, request: &Request<Vec<u8>>, relative: &str, target: &str) -> Answer {
    let file = shell.content_root.as_ref().and_then(|root| content_file(root, relative));
    let Some(mut file) = file.and_then(|file| std::fs::File::open(file).ok()) else {
        return Answer::plain(404, "none", "not found");
    };
    // content_file checked the path; check the opened handle too, so nothing
    // swapped in between (a folder) is answered.
    let Some(len) = file.metadata().ok().filter(|meta| meta.is_file()).map(|meta| meta.len()) else {
        return Answer::plain(404, "none", "not found");
    };
    content_answer_from_reader(request, target, &mut file, len)
}

/// The answer for a content file of `len` bytes, opened at offset 0.
fn content_answer_from_reader(request: &Request<Vec<u8>>, target: &str, file: &mut (impl Read + Seek), len: u64) -> Answer {
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| parse_range(value, len));
    let Ok(body) = read_content(file, len, range, request.method() == Method::HEAD) else {
        return Answer::plain(404, "none", "not found");
    };
    let mut answer = Answer {
        status: 200,
        source: "content",
        resolved: target.to_string(),
        content_type: mime_for(target).unwrap_or("application/octet-stream"),
        policy: None,
        extra: vec![("Accept-Ranges".into(), "bytes".into())],
        body,
    };
    if let Some((start, end)) = range {
        answer.status = 206;
        answer.extra.push(("Content-Range".into(), format!("bytes {start}-{end}/{len}")));
        answer.extra.push(("Content-Length".into(), (end - start + 1).to_string()));
    }
    answer
}

/// Reads only what a content answer sends, from a file opened at offset 0:
/// nothing for HEAD or an empty file, the inclusive range for a range request,
/// else `len` bytes. A short read is an error, so a file that shrank after its
/// size was taken is never half sent.
fn read_content(file: &mut (impl Read + Seek), len: u64, range: Option<(u64, u64)>, head: bool) -> std::io::Result<Vec<u8>> {
    let invalid = || std::io::Error::from(std::io::ErrorKind::InvalidInput);
    let (start, size) = match (head, range) {
        (true, _) => return Ok(Vec::new()),
        (false, Some((start, end))) => (start, end.checked_sub(start).and_then(|span| span.checked_add(1)).ok_or_else(invalid)?),
        (false, None) => (0, len),
    };
    if size == 0 {
        return Ok(Vec::new());
    }
    let size = usize::try_from(size).map_err(|_| invalid())?;
    if start > 0 {
        file.seek(SeekFrom::Start(start))?;
    }
    let mut body = vec![0; size];
    file.read_exact(&mut body)?;
    Ok(body)
}

#[cfg(test)]
mod tests {
    #[test]
    fn response_connect_policy_uses_the_packaged_build_and_retains_asset_hashes() {
        let asset = "script-src 'self' 'sha256-fixture'; connect-src *";
        for policy in ["connect-src 'self'", "connect-src 'self' http://127.0.0.1:55421"] {
            let result = super::effective_policy(Some(asset), Some(policy)).unwrap();
            assert_eq!(result, format!("script-src 'self' 'sha256-fixture'; {policy}"));
            assert_eq!(super::effective_policy(None, Some(policy)).as_deref(), Some(policy));
        }
    }

    use super::*;

    #[test]
    fn desktop_theme_path_preempts_export_files_and_rewrites() {
        let rules = Rules::parse(
            "/__desktop/theme.css /index 302\n/alias /__desktop/theme.css 200",
            "",
        )
        .unwrap();
        let index = AssetIndex::new(["__desktop/theme.css".into()]);
        assert_eq!(target_for(&rules, &index, THEME_PATH), Target::Theme);
        assert_eq!(target_for(&rules, &index, "/__desktop/theme.css/"), Target::Reserved);
        assert_eq!(target_for(&rules, &index, "/alias"), Target::Reserved);
    }

    #[test]
    fn desktop_theme_uses_no_store_when_compiled_in_and_is_otherwise_absent() {
        let shell = Shell {
            rules: Rules::parse("", ""),
            index: AssetIndex::default(),
            content_root: None,
            base_policy: None,
            #[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
            theme: crate::theme::Stylesheet::default(),
            #[cfg(feature = "proof")]
            proof: None,
        };
        let answer = theme_answer(&shell);
        if cfg!(all(target_os = "linux", feature = "omarchy-theme")) {
            assert_eq!(answer.status, 200);
            assert_eq!(answer.content_type, "text/css; charset=utf-8");
            assert_eq!(answer.extra, [("Cache-Control".into(), "no-store".into())]);
            assert!(answer.body.is_empty());
        } else {
            assert_eq!(answer.status, 404);
            assert_eq!(answer.source, "none");
        }
    }

    const CONTENT_LEN: usize = 65_536;

    /// Counts the bytes and seeks that reach the file.
    struct CountingReader<R> {
        inner: R,
        read: u64,
        seeks: u32,
    }

    impl<R> CountingReader<R> {
        fn new(inner: R) -> Self {
            CountingReader { inner, read: 0, seeks: 0 }
        }
    }

    impl<R: Read> Read for CountingReader<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let count = self.inner.read(buf)?;
            self.read += count as u64;
            Ok(count)
        }
    }

    impl<R: Seek> Seek for CountingReader<R> {
        fn seek(&mut self, position: SeekFrom) -> std::io::Result<u64> {
            self.seeks += 1;
            self.inner.seek(position)
        }
    }

    fn patterned(len: usize) -> Vec<u8> {
        (0..len).map(|at| (at % 251) as u8).collect()
    }

    /// A content folder with `fi/audio.mp3` (CONTENT_LEN patterned bytes), an empty
    /// `fi/empty.mp3` and a folder named `fi/folder.mp3`.
    fn content_shell(name: &str) -> (Shell, PathBuf, Vec<u8>) {
        let base = std::env::temp_dir().join(format!("polku-shell-serve-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("fi")).unwrap();
        let bytes = patterned(CONTENT_LEN);
        std::fs::write(base.join("fi/audio.mp3"), &bytes).unwrap();
        std::fs::write(base.join("fi/empty.mp3"), b"").unwrap();
        std::fs::create_dir_all(base.join("fi/folder.mp3")).unwrap();
        let shell = Shell {
            rules: Rules::parse("", ""),
            index: AssetIndex::default(),
            content_root: Some(std::fs::canonicalize(&base).unwrap()),
            base_policy: None,
            #[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
            theme: crate::theme::Stylesheet::default(),
            #[cfg(feature = "proof")]
            proof: None,
        };
        (shell, base, bytes)
    }

    fn content_request(method: &str, name: &str, range: Option<&str>) -> Request<Vec<u8>> {
        let mut builder = Request::builder().method(method).uri(format!("polku://localhost/content/fi/{name}"));
        if let Some(range) = range {
            builder = builder.header(header::RANGE, range);
        }
        builder.body(Vec::new()).unwrap()
    }

    fn content(shell: &Shell, method: &str, name: &str, range: Option<&str>) -> Answer {
        let relative = format!("fi/{name}");
        content_answer(shell, &content_request(method, name, range), &relative, &format!("/content/{relative}"))
    }

    #[test]
    fn partial_content_has_the_exact_length_for_get_and_head() {
        let (shell, base, bytes) = content_shell("partial-length");
        let cases = [
            ("bytes=0-1445", "bytes 0-1445/65536", "1446", &bytes[..1446]),
            ("bytes=32768-32777", "bytes 32768-32777/65536", "10", &bytes[32768..32778]),
            ("bytes=65530-", "bytes 65530-65535/65536", "6", &bytes[65530..]),
        ];
        for method in ["GET", "HEAD"] {
            for (range, content_range, length, slice) in cases {
                let answer = content(&shell, method, "audio.mp3", Some(range));
                assert_eq!(answer.status, 206);
                assert_eq!(answer.extra, vec![
                    ("Accept-Ranges".into(), "bytes".into()),
                    ("Content-Range".into(), content_range.into()),
                    ("Content-Length".into(), length.into()),
                ]);
                assert_eq!(answer.body.as_slice(), if method == "HEAD" { &[] } else { slice });
            }
            let answer = content(&shell, method, "audio.mp3", Some("bytes=65536-"));
            assert_eq!(answer.status, 200);
            assert_eq!(answer.extra, vec![("Accept-Ranges".into(), "bytes".into())]);
            assert_eq!(answer.body.as_slice(), if method == "HEAD" { &[] } else { bytes.as_slice() });
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// HEAD and range requests read only what they answer with.
    #[test]
    fn content_reads_only_the_bytes_an_answer_needs() {
        let bytes = patterned(CONTENT_LEN);
        let cases = [
            ("HEAD", None, CONTENT_LEN, 200, 0, 0),
            ("HEAD", Some("bytes=0-9"), CONTENT_LEN, 206, 0, 0),
            ("GET", Some("bytes=0-9"), CONTENT_LEN, 206, 10, 0),
            ("GET", Some("bytes=-10"), CONTENT_LEN, 206, 10, 1),
            ("GET", Some("bytes=65530-"), CONTENT_LEN, 206, 6, 1),
            ("GET", None, CONTENT_LEN, 200, CONTENT_LEN as u64, 0),
            ("GET", None, 0, 200, 0, 0),
        ];
        let mut expected = Vec::new();
        let mut actual = Vec::new();
        for (method, range, len, status, read, seeks) in cases {
            let mut file = CountingReader::new(std::io::Cursor::new(bytes[..len].to_vec()));
            let request = content_request(method, "audio.mp3", range);
            let answer = content_answer_from_reader(&request, "/content/fi/audio.mp3", &mut file, len as u64);
            expected.push(format!("{method} {range:?} len {len} -> {status}, read {read}, seeks {seeks}"));
            actual.push(format!("{method} {range:?} len {len} -> {}, read {}, seeks {}", answer.status, file.read, file.seeks));
        }
        assert_eq!(actual, expected);
    }

    /// Reference answer and partial length computed from the actual slice.
    fn expected_content_answer(bytes: &[u8], method: &str, range: Option<&str>) -> (u16, Vec<(String, String)>, Vec<u8>) {
        let mut extra = vec![("Accept-Ranges".to_string(), "bytes".to_string())];
        let (status, body) = match range.and_then(|value| parse_range(value, bytes.len() as u64)) {
            Some((start, end)) => {
                extra.push(("Content-Range".into(), format!("bytes {start}-{end}/{}", bytes.len())));
                let slice = &bytes[start as usize..=end as usize];
                extra.push(("Content-Length".into(), slice.len().to_string()));
                (206, slice.to_vec())
            }
            None => (200, bytes.to_vec()),
        };
        (status, extra, if method == "HEAD" { Vec::new() } else { body })
    }

    /// Compare the real handler and files on disk with the reference answer.
    #[test]
    fn content_answers_keep_their_status_headers_and_bytes() {
        let (shell, base, bytes) = content_shell("same");
        let ranges = [
            None,
            Some("bytes=0-9"),
            Some("bytes=10-"),
            Some("bytes=-10"),
            Some("bytes=-200000"),
            Some("bytes=65535-65535"),
            Some("bytes=90-200000"),
            Some(" bytes=5-5 "),
            Some("bytes=65536-"),
            Some("bytes=9-0"),
            Some("bytes=0-1,5-6"),
            Some("items=0-1"),
            Some("bytes=-0"),
        ];
        for method in ["GET", "HEAD"] {
            for range in ranges {
                let answer = content(&shell, method, "audio.mp3", range);
                assert_eq!(answer.source, "content");
                assert_eq!(answer.resolved, "/content/fi/audio.mp3");
                assert_eq!(answer.content_type, "audio/mpeg");
                assert_eq!(answer.policy, None);
                let (status, extra, body) = expected_content_answer(&bytes, method, range);
                assert_eq!((answer.status, &answer.extra), (status, &extra), "{method} {range:?}");
                // respond() sends no body for HEAD.
                let sent: &[u8] = if method == "HEAD" { &[] } else { &answer.body };
                assert!(sent == body.as_slice(), "{method} {range:?}: body differs");
            }
            for range in [None, Some("bytes=0-")] {
                let answer = content(&shell, method, "empty.mp3", range);
                assert_eq!((answer.status, answer.body.len()), (200, 0), "empty {method} {range:?}");
            }
            for name in ["missing.mp3", "folder.mp3"] {
                let answer = content(&shell, method, name, None);
                assert_eq!((answer.status, answer.source, answer.body.as_slice()), (404, "none", &b"not found"[..]), "{name}");
            }
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A file that shrank after its size was taken answers 404, never short bytes.
    #[test]
    fn a_content_file_that_shrank_is_not_found() {
        for range in [None, Some("bytes=0-99")] {
            let mut file = CountingReader::new(std::io::Cursor::new(patterned(10)));
            let request = content_request("GET", "audio.mp3", range);
            let answer = content_answer_from_reader(&request, "/content/fi/audio.mp3", &mut file, CONTENT_LEN as u64);
            assert_eq!((answer.status, answer.source, answer.body.as_slice()), (404, "none", &b"not found"[..]), "{range:?}");
        }
    }

    const REDIRECTS: &str = "/reader /reader/library 302\n\
/cloze/sentence-worker.mjs /sentence-worker.mjs 200\n\
/reader/doc_*/__next._tree.txt /reader/__shell/__next._tree.txt 200\n\
/reader/doc_*/__next._index.txt /reader/__shell/__next._index.txt 200\n\
/reader/doc_*/__next.reader.$d$documentId.__PAGE__.txt /reader/__shell/__next-page-segment.txt 200\n\
/reader/doc_*/__next._full.txt /reader/__shell/__next._full.txt 200\n\
/reader/doc_*.txt /reader/__shell.txt 200\n\
/reader/doc_* /reader/__shell 200\n\
/library/__next._tree.txt /library/__next._tree.txt 200\n\
/library/__next._index.txt /library/__next._index.txt 200\n\
/library/__next.library.__PAGE__.txt /library/__next.library.__PAGE__.txt 200\n\
/library/__next._full.txt /library/__next._full.txt 200\n\
/pathways/__next._tree.txt /pathways/__next._tree.txt 200\n\
/pathways/__next._index.txt /pathways/__next._index.txt 200\n\
/pathways/__next.pathways.__PAGE__.txt /pathways/__next.pathways.__PAGE__.txt 200\n\
/pathways/__next._full.txt /pathways/__next._full.txt 200\n\
/pathways/browse/__next._tree.txt /pathways/browse/__next._tree.txt 200\n\
/pathways/browse/__next._index.txt /pathways/browse/__next._index.txt 200\n\
/pathways/browse/__next.pathways.browse.__PAGE__.txt /pathways/browse/__next.pathways.browse.__PAGE__.txt 200\n\
/pathways/browse/__next._full.txt /pathways/browse/__next._full.txt 200\n\
/library/__shell/__next-page-segment.txt /library/__shell/__next-page-segment.txt 200\n\
/pathways/__shell/__next-page-segment.txt /pathways/__shell/__next-page-segment.txt 200\n\
/reader/document/__shell/__next-page-segment.txt /reader/document/__shell/__next-page-segment.txt 200\n\
/reader/section/__shell/__next-page-segment.txt /reader/section/__shell/__next-page-segment.txt 200\n\
/library/*/__next._tree.txt /library/__shell/__next._tree.txt 200\n\
/library/*/__next._index.txt /library/__shell/__next._index.txt 200\n\
/library/*/__next.library.$d$lessonId.__PAGE__.txt /library/__shell/__next-page-segment.txt 200\n\
/library/*/__next._full.txt /library/__shell/__next._full.txt 200\n\
/library/*.txt /library/__shell.txt 200\n\
/pathways/*/__next._tree.txt /pathways/__shell/__next._tree.txt 200\n\
/pathways/*/__next._index.txt /pathways/__shell/__next._index.txt 200\n\
/pathways/*/__next.pathways.$d$pathwayId.__PAGE__.txt /pathways/__shell/__next-page-segment.txt 200\n\
/pathways/*/__next._full.txt /pathways/__shell/__next._full.txt 200\n\
/pathways/*.txt /pathways/__shell.txt 200\n\
/reader/document/*/__next._tree.txt /reader/document/__shell/__next._tree.txt 200\n\
/reader/document/*/__next._index.txt /reader/document/__shell/__next._index.txt 200\n\
/reader/document/*/__next.reader.document.$d$documentId.__PAGE__.txt /reader/document/__shell/__next-page-segment.txt 200\n\
/reader/document/*/__next._full.txt /reader/document/__shell/__next._full.txt 200\n\
/reader/document/*.txt /reader/document/__shell.txt 200\n\
/reader/section/*/__next._tree.txt /reader/section/__shell/__next._tree.txt 200\n\
/reader/section/*/__next._index.txt /reader/section/__shell/__next._index.txt 200\n\
/reader/section/*/__next.reader.section.$d$sectionId.__PAGE__.txt /reader/section/__shell/__next-page-segment.txt 200\n\
/reader/section/*/__next._full.txt /reader/section/__shell/__next._full.txt 200\n\
/reader/section/*.txt /reader/section/__shell.txt 200\n\
/library/* /library/__shell 200\n\
/pathways/* /pathways/__shell 200\n\
/reader/document/* /reader/document/__shell 200\n\
/reader/section/* /reader/section/__shell 200\n";

    fn setup() -> (Rules, AssetIndex) {
        let rules = Rules::parse(REDIRECTS, "").expect("the rules parse");
        let index = AssetIndex::new(
            [
                "index.html",
                "reader.html",
                "reader/library.html",
                "reader/library.txt",
                "reader/library/__next._tree.txt",
                "reader/library/__next.reader.library.__PAGE__.txt",
                "reader/imported.html",
                "reader/imported.txt",
                "reader/imported/__next._tree.txt",
                "reader/imported/__next.reader.imported.__PAGE__.txt",
                "reader/import.html",
                "reader/import.txt",
                "reader/import/__next._tree.txt",
                "reader/import/__next.reader.import.__PAGE__.txt",
                "reader/__shell.html",
                "reader/__shell.txt",
                "reader/__shell/__next._tree.txt",
                "reader/__shell/__next._index.txt",
                "reader/__shell/__next-page-segment.txt",
                "reader/__shell/__next._full.txt",
                "reader/doc_fixture/__next._tree.txt",
                "reader/document/__shell.html",
                "reader/document/__shell/__next._tree.txt",
                "reader/section/__shell.html",
                "reader/section/__shell/__next._tree.txt",
                "sentence-worker.mjs",
                "library.html",
                "library/__shell.html",
                "library/__shell.txt",
                "pathways.html",
                "pathways/__shell.html",
                "pathways/__shell.txt",
                "pathways/browse.html",
                "pathways/browse.txt",
                "pathways/__next._tree.txt",
            ]
            .map(String::from),
        );
        (rules, index)
    }

    fn serve(path: &str) -> Target {
        let (rules, index) = setup();
        target_for(&rules, &index, path)
    }

    #[test]
    fn a_family_member_without_a_file_goes_to_the_shell_page() {
        assert_eq!(serve("/pathways/personal_background"), Target::Serve("/pathways/__shell".into()));
        assert_eq!(serve("/library/example-document"), Target::Serve("/library/__shell".into()));
        assert_eq!(serve("/pathways/no-such-file.txt"), Target::Serve("/pathways/__shell.txt".into()));
        assert_eq!(serve("/cloze/sentence-worker.mjs"), Target::Serve("/sentence-worker.mjs".into()));
    }

    /// The exported page `/pathways/browse` takes precedence over `/pathways/*`.
    #[test]
    fn an_exported_page_below_a_family_keeps_its_own_file() {
        let (_, index) = setup();
        assert_eq!(serve("/pathways/browse"), Target::Serve("/pathways/browse".into()));
        assert_eq!(index.resolve("/pathways/browse"), Some("/pathways/browse.html".into()));
        assert_eq!(serve("/pathways/browse.html"), Target::Serve("/pathways/browse.html".into()));
    }

    #[test]
    fn exported_files_below_a_family_keep_their_own_bytes() {
        for file in ["/pathways/browse.txt", "/pathways/__shell.txt", "/pathways/__next._tree.txt", "/library/__shell.txt"] {
            assert_eq!(serve(file), Target::Serve(file.into()), "{file}");
        }
        assert_eq!(serve("/pathways/__shell"), Target::Serve("/pathways/__shell".into()));
    }

    #[test]
    fn imported_reader_uses_fixed_shell_assets_and_keeps_static_siblings() {
        let (rules, index) = setup();
        let id = format!("/reader/doc_{}{}", "0".repeat(10), "A".repeat(16));
        for (request, target, file) in [
            (id.clone(), "/reader/__shell", "/reader/__shell.html"),
            (format!("{id}.txt"), "/reader/__shell.txt", "/reader/__shell.txt"),
            (format!("{id}/__next.reader.$d$documentId.__PAGE__.txt"), "/reader/__shell/__next-page-segment.txt", "/reader/__shell/__next-page-segment.txt"),
            ("/reader/doc_invalid/nested".into(), "/reader/__shell", "/reader/__shell.html"),
            ("/reader/doc_invalid/nested/unknown.txt".into(), "/reader/__shell.txt", "/reader/__shell.txt"),
            ("/reader/doc_invalid/deeper/nested/__next._tree.txt".into(), "/reader/__shell/__next._tree.txt", "/reader/__shell/__next._tree.txt"),
        ] {
            assert_eq!(target_for(&rules, &index, &request), Target::Serve(target.into()));
            assert_eq!(index.resolve(target), Some(file.into()));
        }
        for segment in ["__next._tree.txt", "__next._index.txt", "__next._full.txt"] {
            let target = format!("/reader/__shell/{segment}");
            assert_eq!(target_for(&rules, &index, &format!("{id}/{segment}")), Target::Serve(target.clone()));
            assert_eq!(index.resolve(&target), Some(target));
        }
        for name in ["library", "imported", "import"] {
            let sibling = format!("/reader/{name}");
            assert_eq!(target_for(&rules, &index, &sibling), Target::Serve(sibling.clone()));
            assert_eq!(index.resolve(&sibling), Some(format!("{sibling}.html")));
            for file in [format!("{sibling}.txt"), format!("{sibling}/__next._tree.txt"), format!("{sibling}/__next.reader.{name}.__PAGE__.txt")] {
                assert_eq!(target_for(&rules, &index, &file), Target::Serve(file.clone()));
                assert_eq!(index.resolve(&file), Some(file));
            }
        }
        for family in ["document", "section"] {
            let shell = format!("/reader/{family}/__shell");
            let tree = format!("{shell}/__next._tree.txt");
            assert_eq!(target_for(&rules, &index, &tree), Target::Serve(tree.clone()));
            assert_eq!(index.resolve(&tree), Some(tree.clone()));
            assert_eq!(target_for(&rules, &index, &format!("/reader/{family}/synthetic-member/__next._tree.txt")), Target::Serve(tree));
            assert_eq!(index.resolve(&shell), Some(format!("{shell}.html")));
        }
        let exact = "/reader/doc_fixture/__next._tree.txt";
        assert_eq!(target_for(&rules, &index, exact), Target::Serve(exact.into()));
        assert_eq!(index.resolve(exact), Some(exact.into()));
    }

    #[test]
    fn a_redirect_applies_even_where_a_page_exists() {
        assert_eq!(serve("/reader"), Target::Redirect { to: "/reader/library".into(), status: 302 });
    }

    #[test]
    fn a_path_without_a_rule_is_served_as_itself() {
        assert_eq!(serve("/pathways"), Target::Serve("/pathways".into()));
        assert_eq!(serve("/nope"), Target::Serve("/nope".into()));
    }

    #[cfg(not(windows))]
    #[test]
    fn redirect_answer_outside_windows_answers_a_small_forwarding_page() {
        let extra = vec![("X-Rule".to_string(), "kept".to_string())];
        let answer = redirect_answer("/reader/library".to_string(), 302, extra);
        assert_eq!(answer.status, 200);
        assert_eq!(answer.source, "rule");
        assert_eq!(answer.resolved, "/reader/library");
        assert_eq!(answer.content_type, "text/html; charset=utf-8");
        assert_eq!(answer.extra, vec![
            ("X-Rule".into(), "kept".into()),
            ("Cache-Control".into(), "no-store".into()),
        ]);
        assert!(!answer.extra.iter().any(|(name, _)| name.eq_ignore_ascii_case("location")));
        let body = String::from_utf8(answer.body).expect("HTML is UTF-8");
        assert_eq!(body, "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta http-equiv=\"refresh\" content=\"0;url=/reader/library\"><title>Omalang</title></head><body></body></html>");
    }

    #[cfg(windows)]
    #[test]
    fn redirect_answer_on_windows_keeps_the_status_and_location() {
        let extra = vec![("X-Rule".to_string(), "kept".to_string())];
        let answer = redirect_answer("/reader/library".to_string(), 302, extra);
        assert_eq!(answer.status, 302);
        assert_eq!(answer.source, "rule");
        assert_eq!(answer.resolved, "/reader/library");
        assert_eq!(answer.extra, vec![
            ("X-Rule".into(), "kept".into()),
            ("Location".into(), "/reader/library".into()),
        ]);
        assert!(answer.body.is_empty());
    }

    #[cfg(not(windows))]
    #[test]
    fn redirect_answer_escapes_a_destination_in_the_body() {
        let answer = redirect_answer("/library/a&b\"c<d>e".to_string(), 302, Vec::new());
        let body = String::from_utf8(answer.body).expect("HTML is UTF-8");
        assert!(body.contains("content=\"0;url=/library/a&amp;b&quot;c&lt;d&gt;e\""), "{body}");
        assert!(!body.contains("a&b"), "{body}");
    }

    #[test]
    fn redirects_stay_redirects_where_their_own_files_exist() {
        let rules = Rules::parse(
            "/reader /reader/library 302\n/pathways/browse /pathways 302",
            "",
        )
        .unwrap();
        let index = AssetIndex::new(["reader.html".into(), "pathways/browse.html".into()]);
        assert_eq!(target_for(&rules, &index, "/reader"), Target::Redirect { to: "/reader/library".into(), status: 302 });
        assert_eq!(target_for(&rules, &index, "/pathways/browse"), Target::Redirect { to: "/pathways".into(), status: 302 });
    }
}
