//! The watch loop: watch first, read, then reload on theme events with
//! coalescing, a single delayed retry, and re-register on watcher trouble.

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::confined::Directory;
use crate::palette::{read_theme, validate_theme_name, Mode, Palette, Source};

/// Kind of a file event inside the watched directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    Create,
    /// Content written (inotify `IN_MODIFY` or `IN_CLOSE_WRITE`).
    Modify,
    /// Moved in or out (`IN_MOVED_TO`, `IN_MOVED_FROM`).
    Move,
    Remove,
    /// Open, read or close without writing. Always ignored.
    Access,
    /// Anything else (attribute change). Ignored.
    Other,
}

/// What a [`Watcher`] reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchEvent {
    /// An event naming an entry of the watched directory.
    File { kind: EventKind, name: OsString },
    /// Events were lost (queue overflow, a rescan flag): re-register, re-read.
    Rescan,
    /// The directory watch itself ended (directory removed or moved):
    /// re-register, re-read.
    WatchLost,
}

/// The seam between the loop and a watch backend. The built-in backend is
/// [`crate::InotifyWatcher`]; an integrated build can supply one based on the
/// `notify` crate.
pub trait Watcher: Send {
    /// Starts watching `dir`, non-recursively, replacing any earlier watch.
    fn watch(&mut self, dir: &Path) -> io::Result<()>;
    /// Stops watching and discards any queued events for the directory.
    fn clear(&mut self);
    /// Waits up to `timeout` and returns the events seen (empty on timeout).
    /// An `Err` makes the loop re-register and re-read.
    fn wait(&mut self, timeout: Duration) -> io::Result<Vec<WatchEvent>>;
}

/// True for create, modify, move or remove events naming `theme.name` or
/// `theme`. Access and other events, and other names, never reload.
pub fn is_reload_event(ev: &WatchEvent) -> bool {
    match ev {
        WatchEvent::File { kind, name } => {
            matches!(
                kind,
                EventKind::Create | EventKind::Modify | EventKind::Move | EventKind::Remove
            ) && (name == "theme.name" || name == "theme")
        }
        _ => false,
    }
}

/// Reader settings.
///
/// The timings are fixed to the design values (150 ms quiet, 1 s cap, 500 ms
/// retry, 50 ms tick). They are crate-private: only the crate's own unit
/// tests shorten them.
///
/// ```compile_fail
/// let mut cfg = omarchy_theme_reader::Config::new("/home/u".into());
/// cfg.quiet = std::time::Duration::from_millis(1); // not public
/// ```
#[derive(Debug, Clone)]
pub struct Config {
    /// Home directory the theme paths are built from.
    pub home: PathBuf,
    /// The app's resolved mode, used as the mode of a `fallback` result.
    pub brand_mode: Mode,
    confined: bool,
    /// Quiet time that ends a burst of events (150 ms).
    pub(crate) quiet: Duration,
    /// Longest wait after the first event of a burst (1 s).
    pub(crate) max_wait: Duration,
    /// Delay of the single retry after a failed live reload, and of a new
    /// register attempt when the watch cannot be set (500 ms).
    pub(crate) retry_delay: Duration,
    /// Longest single wait, so a stop request is seen (50 ms).
    pub(crate) tick: Duration,
}

impl Config {
    pub fn new(home: PathBuf) -> Config {
        Config {
            home,
            brand_mode: Mode::Dark,
            confined: false,
            quiet: Duration::from_millis(150),
            max_wait: Duration::from_secs(1),
            retry_delay: Duration::from_millis(500),
            tick: Duration::from_millis(50),
        }
    }

    /// Restrict the production reader to files inside the current theme.
    pub fn for_desktop(home: PathBuf) -> Config {
        Config {
            confined: true,
            ..Config::new(home)
        }
    }
}

/// Why a palette was emitted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cause {
    /// The first read at start.
    Initial,
    /// A coalesced burst of theme events.
    Reload,
    /// The single retry 500 ms after a failed live reload.
    Retry,
    /// The re-read after a watcher error, overflow or lost watch.
    Rescan,
}

/// One applied palette.
#[derive(Debug, Clone, PartialEq)]
pub struct Emission {
    /// Starts at 1 and increases by one per emission. The UI keeps the payload
    /// with the highest number.
    pub seq: u64,
    pub palette: Palette,
    /// Wall-clock time of the apply, in milliseconds since the Unix epoch.
    pub unix_ms: u64,
    pub cause: Cause,
}

impl Emission {
    /// `omarchy-theme applied NAME SOURCE UNIX_MS`, the one stdout line per
    /// apply.
    pub fn log_line(&self) -> String {
        format_log_line(&self.palette.name, self.palette.source, self.unix_ms)
    }

    /// Payload for the web view: `seq`, `source`, `mode`, `tokens`. No name.
    pub fn to_json(&self) -> String {
        let p = self.palette.to_json();
        format!("{{\"seq\":{},{}", self.seq, &p[1..])
    }
}

/// Formats `omarchy-theme applied NAME SOURCE UNIX_MS`. NAME goes through
/// [`validate_theme_name`], so a bad, multiline or over-long name logs `-`.
pub fn format_log_line(name: &str, source: Source, unix_ms: u64) -> String {
    let name = validate_theme_name(name);
    format!("omarchy-theme applied {name} {source} {unix_ms}")
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// A running reader. Dropping it stops the loop and joins its thread.
pub struct Handle {
    initial: Emission,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Handle {
    /// The palette read at start (sequence number 1).
    pub fn initial(&self) -> &Emission {
        &self.initial
    }

    /// Stops the loop and waits for its thread.
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct Loop<F: FnMut(&Emission)> {
    cfg: Config,
    watcher: Box<dyn Watcher>,
    on_emit: F,
    dir: Option<Directory>,
    seq: u64,
    /// (first event, latest event) of the current burst.
    burst: Option<(Instant, Instant)>,
    retry_at: Option<Instant>,
    rewatch_at: Option<Instant>,
}

impl<F: FnMut(&Emission)> Loop<F> {
    fn emit(&mut self, palette: Palette, cause: Cause) -> Emission {
        self.seq += 1;
        let e = Emission {
            seq: self.seq,
            palette,
            unix_ms: unix_ms(),
            cause,
        };
        (self.on_emit)(&e);
        e
    }

    /// Returns true when a watch was installed. An ordered location check
    /// keeps a working watch on the same parent unless a rescan forces it.
    /// Check again after `retry_delay` if no watch was set or legacy won.
    fn register(&mut self, force: bool) -> bool {
        let mut installed = false;
        self.dir = Directory::locate(&self.cfg.home, self.cfg.confined).filter(|located| {
            if !force && self.dir.as_ref().is_some_and(|dir| dir.same_parent(located)) {
                return true;
            }
            if self.watcher.watch(&located.watch_path()).is_err() {
                return false;
            }
            // A pinned parent can move before the backend attaches to it.
            if self.cfg.confined
                && !Directory::locate(&self.cfg.home, true)
                    .is_some_and(|current| located.same_parent(&current))
            {
                self.watcher.clear();
                return false;
            }
            installed = true;
            true
        });
        self.rewatch_at = self
            .dir
            .as_ref()
            .is_none_or(Directory::is_legacy)
            .then(|| Instant::now() + self.cfg.retry_delay);
        installed
    }

    /// A live reload: apply only an `omarchy` result, which also cancels a
    /// pending retry; otherwise keep the last good palette and schedule the
    /// single retry, unless one is already pending (its deadline never moves).
    fn live_reload(&mut self, cause: Cause) {
        let p = self.read();
        if p.source == Source::Omarchy {
            self.retry_at = None;
            self.emit(p, cause);
        } else if self.retry_at.is_none() {
            self.retry_at = Some(Instant::now() + self.cfg.retry_delay);
        }
    }

    /// The desktop returns to the product look whenever the retry fails.
    /// The original reader retains the last palette for transient I/O errors.
    fn retry(&mut self) {
        if self.cfg.confined && self.register(false) {
            self.burst = None;
        }
        let p = self.read();
        let unreadable = p.reason.as_ref().is_some_and(|r| r.is_unreadable());
        if self.cfg.confined || !unreadable {
            self.emit(p, Cause::Retry);
        }
    }

    fn read(&self) -> Palette {
        self.dir
            .as_ref()
            .map_or_else(|| read_theme(None, self.cfg.brand_mode), |dir| dir.read(self.cfg.brand_mode))
    }

    fn burst_deadline(&self) -> Option<Instant> {
        self.burst
            .map(|(first, last)| (last + self.cfg.quiet).min(first + self.cfg.max_wait))
    }

    fn run(&mut self, stop: &AtomicBool) {
        while !stop.load(Ordering::SeqCst) {
            let now = Instant::now();
            let mut timeout = self.cfg.tick;
            for d in [self.burst_deadline(), self.retry_at, self.rewatch_at]
                .into_iter()
                .flatten()
            {
                timeout = timeout.min(d.saturating_duration_since(now));
            }

            let mut rescan = false;
            let mut failed = false;
            match self.watcher.wait(timeout) {
                Ok(events) => {
                    for ev in events {
                        match ev {
                            WatchEvent::Rescan | WatchEvent::WatchLost => rescan = true,
                            ev if is_reload_event(&ev) => {
                                let t = Instant::now();
                                self.burst = Some(match self.burst {
                                    None => (t, t),
                                    Some((first, _)) => (first, t),
                                });
                            }
                            _ => {}
                        }
                    }
                }
                Err(_) => {
                    rescan = true;
                    failed = true;
                }
            }
            if stop.load(Ordering::SeqCst) {
                break;
            }

            let now = Instant::now();
            if rescan {
                // Re-register, then re-read only if the watch is set. The
                // re-read follows the live rules and covers the burst in
                // progress. On a failed register the scheduled rewatch
                // re-reads once it succeeds.
                self.burst = None;
                if self.register(true) || self.cfg.confined {
                    self.live_reload(Cause::Rescan);
                }
                if failed {
                    std::thread::sleep(self.cfg.tick);
                }
            } else if self.rewatch_at.is_some_and(|t| now >= t) && self.register(false) {
                self.burst = None;
                self.live_reload(Cause::Rescan);
            } else if self.burst_deadline().is_some_and(|d| now >= d) {
                self.burst = None;
                self.live_reload(Cause::Reload);
            }
            // A due retry runs in this same iteration, also after a rescan or
            // rewatch, so recovery paths cannot keep pushing it back.
            if self.retry_at.is_some_and(|t| Instant::now() >= t) {
                self.retry_at = None;
                self.retry();
            }
        }
    }
}

/// Starts the reader. The watch is registered BEFORE the first read; the first
/// palette is emitted (sequence 1, also passed to `on_emit`) before this
/// returns, then a thread runs the loop until the handle is stopped or
/// dropped.
///
/// With no theme directory, or if the watch cannot be set, nothing is read:
/// the first result is the brand fallback (`NoThemeDir`) and the loop tries to
/// locate and register again every `retry_delay`, reading only once that
/// succeeds.
pub fn spawn<F>(config: Config, watcher: Box<dyn Watcher>, on_emit: F) -> io::Result<Handle>
where
    F: FnMut(&Emission) + Send + 'static,
{
    let mut lp = Loop {
        cfg: config,
        watcher,
        on_emit,
        dir: None,
        seq: 0,
        burst: None,
        retry_at: None,
        rewatch_at: None,
    };
    // After a failed register `lp.dir` is None, so this is the brand
    // fallback without opening any theme file.
    lp.register(true);
    let first = lp.read();
    let initial = lp.emit(first, Cause::Initial);

    let stop = Arc::new(AtomicBool::new(false));
    let stop_thread = Arc::clone(&stop);
    let thread = std::thread::Builder::new()
        .name("omarchy-theme".into())
        .spawn(move || lp.run(&stop_thread))?;
    Ok(Handle {
        initial,
        stop,
        thread: Some(thread),
    })
}

/// Like [`spawn`], but delivers every emission (the initial one first) on a
/// channel.
pub fn spawn_channel(
    config: Config,
    watcher: Box<dyn Watcher>,
) -> io::Result<(Handle, Receiver<Emission>)> {
    let (tx, rx) = channel();
    let handle = spawn(config, watcher, move |e| {
        let _ = tx.send(e.clone());
    })?;
    Ok((handle, rx))
}

#[cfg(test)]
mod tests;
