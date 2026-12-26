//! Proof build only (cargo feature `proof`). Never part of a product build.
//!
//! It adds what the runtime proof needs, and nothing a product may ship:
//! - a log of every request the page handler answers (`requests.jsonl`);
//! - one local address, `/__proof/report`, where a page can leave a report
//!   (`reports.jsonl`), and a script that runs in every page and reports
//!   policy violations, errors and what the page looks like after loading;
//! - a probe page that tries each forbidden and each needed act;
//! - a driver that walks the window through a list of pages and then closes
//!   the app.
//!
//! All of it is off unless `POLKU_PROOF_DIR` names the evidence folder.
//! With `POLKU_PROOF_SURVEY=1` the app pages get the policy in report-only
//! form, so one run lists everything the real pages would need.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::http::Method;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindowBuilder};

use crate::serve::{Answer, Shell};

const INIT_JS: &str = include_str!("../proof/init.js");
const PROBE_HTML: &str = include_str!("../proof/probe.html");
const PROBE_JS: &str = include_str!("../proof/probe.js");
const PROBE_CSS: &str = include_str!("../proof/probe.css");
const PROBE_WORKER_JS: &str = include_str!("../proof/probe-worker.js");
const PROBE_SW_JS: &str = include_str!("../proof/probe-sw.js");

pub struct Proof {
    pub survey: bool,
    started: Instant,
    requests: Mutex<File>,
    reports: Mutex<File>,
    done: AtomicBool,
}

fn quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn env_number(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|value| value.parse().ok()).unwrap_or(default)
}

impl Proof {
    pub fn from_env() -> Option<Proof> {
        let dir = PathBuf::from(std::env::var_os("POLKU_PROOF_DIR")?);
        std::fs::create_dir_all(&dir).ok()?;
        let open = |name: &str| OpenOptions::new().create(true).append(true).open(dir.join(name)).ok();
        Some(Proof {
            survey: std::env::var("POLKU_PROOF_SURVEY").is_ok_and(|value| value == "1"),
            started: Instant::now(),
            requests: Mutex::new(open("requests.jsonl")?),
            reports: Mutex::new(open("reports.jsonl")?),
            done: AtomicBool::new(false),
        })
    }

    fn millis(&self) -> u128 {
        self.started.elapsed().as_millis()
    }

    fn write(&self, file: &Mutex<File>, line: String) {
        if let Ok(mut file) = file.lock() {
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    }

    /// A line in the request log that is not a request: start, driver steps,
    /// page loads, refused navigations.
    pub fn note(&self, kind: &str, text: &str) {
        self.write(
            &self.requests,
            format!("{{\"t\":{},\"kind\":{},\"text\":{}}}", self.millis(), quote(kind), quote(text)),
        );
    }

    pub fn log_request(&self, method: &str, raw_path: &str, answer: &Answer, policy: Option<&str>, report_only: bool) {
        let headers: Vec<String> = answer
            .extra
            .iter()
            .map(|(name, value)| format!("{}:{}", quote(name), quote(value)))
            .collect();
        self.write(
            &self.requests,
            format!(
                "{{\"t\":{},\"kind\":\"request\",\"method\":{},\"path\":{},\"status\":{},\"source\":{},\"resolved\":{},\"type\":{},\"bytes\":{},\"ownPolicy\":{},\"reportOnly\":{},\"policy\":{},\"headers\":{{{}}}}}",
                self.millis(),
                quote(method),
                quote(raw_path),
                answer.status,
                quote(answer.source),
                quote(&answer.resolved),
                quote(answer.content_type),
                answer.body.len(),
                answer.policy.is_some(),
                report_only,
                policy.map(quote).unwrap_or_else(|| "null".into()),
                headers.join(","),
            ),
        );
    }

    /// The proof addresses. `None` for every other path.
    pub fn answer(&self, method: &Method, path: &str, body: &[u8]) -> Option<Answer> {
        let name = path.strip_prefix("/__proof/")?;
        let file = |content_type: &'static str, text: &str| Answer {
            status: 200,
            source: "proof",
            resolved: path.to_string(),
            content_type,
            policy: None,
            extra: Vec::new(),
            body: text.as_bytes().to_vec(),
        };
        let status = |status: u16| Answer {
            status,
            source: "proof",
            resolved: path.to_string(),
            content_type: "text/plain; charset=utf-8",
            policy: None,
            extra: Vec::new(),
            body: Vec::new(),
        };
        Some(match (method.as_str(), name) {
            ("POST", "report") => {
                // One report is one line. The body is the page's own JSON text.
                match std::str::from_utf8(body) {
                    Ok(text) if text.len() <= 262_144 => {
                        let text = text.replace(['\r', '\n'], " ");
                        if text.contains("\"kind\":\"probe-done\"") {
                            self.done.store(true, Ordering::SeqCst);
                        }
                        self.write(&self.reports, format!("{{\"t\":{},\"report\":{}}}", self.millis(), text));
                        status(200)
                    }
                    _ => status(400),
                }
            }
            ("GET", "probe.html") => file("text/html; charset=utf-8", PROBE_HTML),
            ("GET", "probe.js") => file("text/javascript; charset=utf-8", PROBE_JS),
            ("GET", "probe.css") => file("text/css; charset=utf-8", PROBE_CSS),
            ("GET", "probe-worker.js") => file("text/javascript; charset=utf-8", PROBE_WORKER_JS),
            ("GET", "probe-sw.js") => file("text/javascript; charset=utf-8", PROBE_SW_JS),
            _ => status(404),
        })
    }
}

fn with_proof<R: Runtime>(app: &AppHandle<R>, act: impl FnOnce(&Proof)) {
    if let Some(shell) = app.try_state::<Shell>() {
        if let Some(proof) = &shell.proof {
            act(proof);
        }
    }
}

pub fn note_from<R: Runtime>(app: &AppHandle<R>, kind: &str, text: &str) {
    with_proof(app, |proof| proof.note(kind, text));
}

fn active<R: Runtime>(app: &AppHandle<R>) -> bool {
    let mut on = false;
    with_proof(app, |_| on = true);
    on
}

/// Adds the reporting script, the page-load notes and the proof profile
/// folder to the window.
pub fn attach<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    app: &AppHandle<R>,
) -> WebviewWindowBuilder<'a, R, M> {
    if !active(app) {
        return builder;
    }
    let handle = app.clone();
    let mut builder = builder.initialization_script(INIT_JS).on_page_load(move |_window, payload| {
        let event = match payload.event() {
            PageLoadEvent::Started => "page-load-started",
            PageLoadEvent::Finished => "page-load-finished",
        };
        note_from(&handle, event, payload.url().as_str());
    });
    if let (Ok(email), Ok(password)) = (
        std::env::var("POLKU_PROOF_LOOPBACK_EMAIL"),
        std::env::var("POLKU_PROOF_LOOPBACK_PASSWORD"),
    ) {
        let csp = app.config().app.security.csp.as_ref().map(ToString::to_string);
        let loopback = csp.as_deref().is_some_and(|policy| policy.split(';').any(|directive| {
            let mut words = directive.split_whitespace();
            words.next() == Some("connect-src") && words.any(|word| word == "http://127.0.0.1:55421")
        }));
        if loopback {
            let script = format!(
                "{}({{email:{},password:{}}});",
                include_str!("../proof/account-sync.js").trim(),
                quote(&email),
                quote(&password),
            );
            builder = builder.initialization_script(script);
        }
    }
    if let Some(profile) = std::env::var_os("POLKU_PROOF_PROFILE") {
        builder = builder.data_directory(PathBuf::from(profile));
    }
    // During a proof run, keep the window outside every
    // display and never take the keyboard focus.
    if std::env::var("POLKU_PROOF_OFFSCREEN").is_ok_and(|value| value == "1") {
        builder = builder.position(-30_000.0, -30_000.0).focused(false).skip_taskbar(true);
    }
    builder
}

/// Walks the window through the pages of `POLKU_PROOF_PAGES` (a text file,
/// one path per line), then through the probe page, then closes the app.
pub fn drive<R: Runtime>(app: AppHandle<R>) {
    if !active(&app) {
        return;
    }
    std::thread::spawn(move || {
        let dwell = Duration::from_millis(env_number("POLKU_PROOF_DWELL_MS", 6000));
        let probe_wait = Duration::from_millis(env_number("POLKU_PROOF_PROBE_WAIT_MS", 90_000));
        let pages: Vec<String> = std::env::var_os("POLKU_PROOF_PAGES")
            .and_then(|file| std::fs::read_to_string(file).ok())
            .map(|text| {
                text.lines().map(str::trim).filter(|line| line.starts_with('/')).map(String::from).collect()
            })
            .unwrap_or_default();
        let go = |page: &str| {
            note_from(&app, "driver-navigate", page);
            let url = Url::parse(&format!("{}{page}", crate::ORIGIN));
            match (url, app.get_webview_window("main")) {
                (Ok(url), Some(window)) => {
                    if let Err(error) = window.navigate(url) {
                        note_from(&app, "driver-error", &error.to_string());
                    }
                }
                _ => note_from(&app, "driver-error", "no window or bad address"),
            }
        };

        std::thread::sleep(dwell);
        for page in &pages {
            go(page);
            std::thread::sleep(dwell);
        }
        go("/__proof/probe.html");
        let started = Instant::now();
        loop {
            let mut done = false;
            with_proof(&app, |proof| done = proof.done.load(Ordering::SeqCst));
            if done || started.elapsed() > probe_wait {
                note_from(&app, "driver-probe", if done { "done" } else { "timeout" });
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        std::thread::sleep(Duration::from_millis(1500));
        note_from(&app, "driver-exit", "");
        app.exit(0);
    });
}
