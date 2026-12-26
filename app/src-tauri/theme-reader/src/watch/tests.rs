//! Unit tests of the watch loop that need its internals: the fixed timings,
//! the retry deadline, and the loop driven by a backend stream with more
//! records than one read. Scripted watchers and a socket stream; every wait
//! has a bound.

use super::*;
use crate::inotify::test_support::{reload_chunk, watcher_from_fd};

use std::collections::VecDeque;
use std::fs;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixDatagram;
use std::sync::atomic::AtomicU32;
use std::sync::mpsc::{channel, Receiver};
use std::sync::Mutex;
use std::time::Duration;

const VALID: &str = include_str!("../../tests/themes/tokyo-night-4x.toml");
const INVALID: &str = include_str!("../../tests/themes/invalid.toml");

static COUNTER: AtomicU32 = AtomicU32::new(0);

/// How many candidate names `Home::with_counter` tries before it fails.
const ROOT_ATTEMPTS: u32 = 64;

/// Candidate root number `n` for `tag` under `std::env::temp_dir()`.
fn home_candidate(tag: &str, n: u32) -> PathBuf {
    std::env::temp_dir().join(format!(
        "omarchy-theme-reader-unit-{tag}-{}-{n}",
        std::process::id()
    ))
}

/// A unique home under `std::env::temp_dir()` with a 4.x theme dir, removed
/// on drop. The root is created exclusively (non-recursive, mode 0o700); a
/// name that already exists is skipped, never modified or removed.
struct Home {
    path: PathBuf,
    current: PathBuf,
}

impl Home {
    fn new(tag: &str, colors: &str) -> Home {
        Home::with_counter(tag, colors, &COUNTER)
    }

    fn with_counter(tag: &str, colors: &str, counter: &AtomicU32) -> Home {
        let mut attempts = 0;
        let path = loop {
            assert!(
                attempts < ROOT_ATTEMPTS,
                "no free home root for {tag} after {ROOT_ATTEMPTS} attempts"
            );
            attempts += 1;
            let path = home_candidate(tag, counter.fetch_add(1, Ordering::SeqCst));
            match fs::DirBuilder::new().mode(0o700).create(&path) {
                Ok(()) => break path,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => panic!("cannot create {}: {e}", path.display()),
            }
        };
        // The root is ours from here on: only now build the guard, then the
        // nested theme dirs and files under it.
        let current = path.join(crate::locate::STATE_DIR_4X);
        let h = Home { path, current };
        fs::create_dir_all(h.current.join("theme")).unwrap();
        h.colors(colors);
        fs::write(h.current.join("theme.name"), "unit\n").unwrap();
        h
    }

    fn colors(&self, colors: &str) {
        fs::write(self.current.join("theme/colors.toml"), colors).unwrap();
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// A home root that already exists at candidate 0 is skipped: the home takes
/// another name, and candidate 0 with its sentinel file survives the home and
/// its drop unchanged. Dedicated tag and local counter, so no other test
/// touches these names.
#[test]
fn home_skips_an_existing_root_and_leaves_it_unchanged() {
    let counter = AtomicU32::new(0);
    let tag = "home-collision";
    let taken = home_candidate(tag, 0);
    fs::DirBuilder::new().mode(0o700).create(&taken).unwrap();
    let sentinel = taken.join("sentinel");
    fs::write(&sentinel, "not the home's\n").unwrap();

    let home = Home::with_counter(tag, VALID, &counter);
    let used = home.path.clone();
    drop(home);

    let entries: Vec<_> = fs::read_dir(&taken)
        .map(|d| d.map(|e| e.unwrap().file_name()).collect())
        .unwrap_or_default();
    let content = fs::read_to_string(&sentinel).ok();
    let _ = fs::remove_file(&sentinel);
    let _ = fs::remove_dir(&taken);
    assert_eq!(
        content.as_deref(),
        Some("not the home's\n"),
        "candidate 0 or its sentinel did not survive"
    );
    assert_eq!(entries, vec![std::ffi::OsString::from("sentinel")]);
    assert_ne!(used, taken, "the home reused candidate 0");
    assert!(!used.exists(), "the home's own root was not removed");
}

#[derive(Default)]
struct Script {
    queue: VecDeque<io::Result<Vec<WatchEvent>>>,
    /// Return this event once per `period` until `until`.
    every: Option<(Duration, WatchEvent, Instant)>,
    next: Option<Instant>,
    /// When each periodic event was returned.
    sent: Vec<Instant>,
}

struct ScriptedWatcher(Arc<Mutex<Script>>);

impl Watcher for ScriptedWatcher {
    fn watch(&mut self, _dir: &Path) -> io::Result<()> {
        Ok(())
    }

    fn clear(&mut self) {
        self.0.lock().unwrap().queue.clear();
    }

    fn wait(&mut self, timeout: Duration) -> io::Result<Vec<WatchEvent>> {
        std::thread::sleep(timeout.min(Duration::from_millis(10)));
        let mut s = self.0.lock().unwrap();
        if let Some(r) = s.queue.pop_front() {
            return r;
        }
        let now = Instant::now();
        if let Some((period, ev, until)) = s.every.clone() {
            let next = *s.next.get_or_insert(now + period);
            if now < until && now >= next {
                s.next = Some(now + period);
                s.sent.push(now);
                return Ok(vec![ev]);
            }
        }
        Ok(Vec::new())
    }
}

fn scripted() -> (Arc<Mutex<Script>>, Box<dyn Watcher>) {
    let s = Arc::new(Mutex::new(Script::default()));
    (Arc::clone(&s), Box::new(ScriptedWatcher(s)))
}

fn new_loop<F: FnMut(&Emission)>(
    cfg: Config,
    watcher: Box<dyn Watcher>,
    dir: &Path,
    on_emit: F,
) -> Loop<F> {
    Loop {
        cfg,
        watcher,
        on_emit,
        dir: Some(Directory::Original(dir.to_path_buf())),
        seq: 0,
        burst: None,
        retry_at: None,
        rewatch_at: None,
    }
}

/// A loop running on its own thread, already registered on `dir`.
struct Running {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    rx: Receiver<(Instant, Emission)>,
}

impl Running {
    fn start(cfg: Config, watcher: Box<dyn Watcher>, dir: &Path) -> Running {
        let (tx, rx) = channel();
        let mut lp = new_loop(cfg, watcher, dir, move |e: &Emission| {
            let _ = tx.send((Instant::now(), e.clone()));
        });
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = Arc::clone(&stop);
        let thread = std::thread::spawn(move || lp.run(&stop2));
        Running {
            stop,
            thread: Some(thread),
            rx,
        }
    }

    /// Requests a stop and reports whether the loop thread ended within
    /// `bound`.
    fn stop_within(&mut self, bound: Duration) -> bool {
        self.stop.store(true, Ordering::SeqCst);
        let end = Instant::now() + bound;
        while Instant::now() < end {
            if self.thread.as_ref().is_some_and(|t| t.is_finished()) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        false
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn cfg(home: &Path) -> Config {
    Config::new(home.to_path_buf())
}

#[test]
fn production_timings_are_the_brief_values() {
    let c = Config::new(PathBuf::from("/home/u"));
    assert_eq!(c.quiet, Duration::from_millis(150));
    assert_eq!(c.max_wait, Duration::from_secs(1));
    assert_eq!(c.retry_delay, Duration::from_millis(500));
    assert_eq!(c.tick, Duration::from_millis(50));
    assert_eq!(c.brand_mode, Mode::Dark);
}

/// Item 1: the built-in backend reads a socket that a writer keeps full of
/// `theme.name` records, far more than one read holds. The loop must still
/// reach the burst cap, emit, and see a stop request.
#[test]
fn loop_reaches_its_deadline_and_stops_under_an_endless_stream() {
    let home = Home::new("stream", VALID);
    let (tx, rx) = UnixDatagram::pair().unwrap();
    rx.set_nonblocking(true).unwrap();
    tx.set_nonblocking(true).unwrap();
    // Three writers keep the queue full, so it never runs dry between reads.
    let writing = Arc::new(AtomicBool::new(true));
    let writers: Vec<_> = (0..3)
        .map(|_| {
            let tx = tx.try_clone().unwrap();
            let writing = Arc::clone(&writing);
            std::thread::spawn(move || {
                let chunk = reload_chunk();
                while writing.load(Ordering::SeqCst) {
                    match tx.send(&chunk) {
                        Ok(_) => {}
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => std::thread::yield_now(),
                        Err(_) => break,
                    }
                }
            })
        })
        .collect();
    // Wait until the queue holds more than one read.
    std::thread::sleep(Duration::from_millis(20));

    let mut c = cfg(&home.path);
    c.max_wait = Duration::from_millis(100);
    let t0 = Instant::now();
    let mut lp = Running::start(c, Box::new(watcher_from_fd(rx.into())), &home.current);
    let first = lp.rx.recv_timeout(Duration::from_millis(400));
    let stopped = first.is_ok() && lp.stop_within(Duration::from_millis(300));
    writing.store(false, Ordering::SeqCst);
    for w in writers {
        w.join().unwrap();
    }
    drop(lp);

    let (at, e) = first.expect("no capped reload while the stream runs");
    let at = at - t0;
    assert_eq!(e.cause, Cause::Reload);
    assert_eq!(e.palette.source, Source::Omarchy);
    assert!(
        at >= Duration::from_millis(80) && at < Duration::from_millis(400),
        "capped reload at {at:?}"
    );
    assert!(stopped, "stop not seen within 300 ms while the stream runs");
}

/// Item 2: a second failed reload 25 ms later keeps the first retry deadline;
/// a successful read still cancels it.
#[test]
fn failed_reloads_keep_the_first_retry_deadline() {
    let home = Home::new("deadline", INVALID);
    let (_s, w) = scripted();
    let emitted = Arc::new(Mutex::new(Vec::new()));
    let emitted2 = Arc::clone(&emitted);
    let mut lp = new_loop(cfg(&home.path), w, &home.current, move |e: &Emission| {
        emitted2.lock().unwrap().push(e.clone())
    });

    lp.live_reload(Cause::Reload);
    let first = lp.retry_at.expect("a failed reload schedules the retry");
    std::thread::sleep(Duration::from_millis(25));
    lp.live_reload(Cause::Reload);
    assert_eq!(lp.retry_at, Some(first), "the retry deadline moved");
    lp.live_reload(Cause::Rescan);
    assert_eq!(lp.retry_at, Some(first), "the retry deadline moved");
    assert!(emitted.lock().unwrap().is_empty());

    home.colors(VALID);
    lp.live_reload(Cause::Reload);
    assert_eq!(lp.retry_at, None, "an omarchy read cancels the retry");
    assert_eq!(emitted.lock().unwrap().len(), 1);
}

/// Item 2: failed bursts every ~110 ms (quiet shortened to 40 ms, retry at
/// the design 500 ms): the retry still fires 500 ms after the first failure.
#[test]
fn retry_fires_at_its_deadline_under_failed_bursts() {
    let home = Home::new("bursts", INVALID);
    let (s, w) = scripted();
    let t0 = Instant::now();
    s.lock().unwrap().every = Some((
        Duration::from_millis(110),
        WatchEvent::File {
            kind: EventKind::Modify,
            name: "theme.name".into(),
        },
        t0 + Duration::from_secs(3),
    ));
    let mut c = cfg(&home.path);
    c.quiet = Duration::from_millis(40);
    let lp = Running::start(c, w, &home.current);

    let got = lp.rx.recv_timeout(Duration::from_millis(1500));
    let sent = s.lock().unwrap().sent.clone();
    let (at, e) = got.expect("the retry never fired under failed bursts");
    assert_eq!(e.cause, Cause::Retry);
    assert_eq!(e.palette.source, Source::Fallback);
    assert!(sent.len() >= 4, "bursts kept coming: {} sent", sent.len());
    let after_first = at - sent[0];
    assert!(
        after_first >= Duration::from_millis(500) && after_first < Duration::from_millis(800),
        "retry {after_first:?} after the first burst"
    );
}

/// Item 2: a rescan in every wait (each a failed re-read) neither moves the
/// retry nor skips it: it fires when due, in the iteration of a rescan.
#[test]
fn retry_fires_while_rescans_keep_coming() {
    let home = Home::new("rescans", INVALID);
    let (s, w) = scripted();
    let t0 = Instant::now();
    s.lock().unwrap().every = Some((
        Duration::ZERO,
        WatchEvent::Rescan,
        t0 + Duration::from_secs(3),
    ));
    let lp = Running::start(cfg(&home.path), w, &home.current);

    let got = lp.rx.recv_timeout(Duration::from_millis(1500));
    let sent = s.lock().unwrap().sent.clone();
    let (at, e) = got.expect("the retry never fired while rescans kept coming");
    assert_eq!(e.cause, Cause::Retry);
    assert_eq!(e.palette.source, Source::Fallback);
    let after_first = at - sent[0];
    assert!(
        after_first >= Duration::from_millis(500) && after_first < Duration::from_millis(800),
        "retry {after_first:?} after the first rescan"
    );
}
