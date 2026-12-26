//! The watch loop through the public API, at the fixed design timings (150 ms
//! quiet, 1 s cap, 500 ms retry, 50 ms tick). Real inotify on temp dirs for
//! switches, the delayed write, access events, an oversized file and lost
//! watches; a scripted watcher for order, coalescing, overflow, errors and
//! failed registration. Every wait has a timeout.

mod common;

use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use omarchy_theme_reader::*;

/// The fixed design timings (`Config` keeps them crate-private).
const QUIET: Duration = Duration::from_millis(150);
const MAX_WAIT: Duration = Duration::from_secs(1);
const RETRY: Duration = Duration::from_millis(500);

fn cfg(home: &Path) -> Config {
    Config::new(home.to_path_buf())
}

fn wall_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Receives until `pred` matches or the timeout passes. Returns all received.
fn recv_until(
    rx: &Receiver<Emission>,
    timeout: Duration,
    pred: impl Fn(&Emission) -> bool,
) -> Vec<Emission> {
    let end = Instant::now() + timeout;
    let mut got = Vec::new();
    while let Some(left) = end.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(e) => {
                let done = pred(&e);
                got.push(e);
                if done {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    got
}

/// Receives everything that arrives within `window`.
fn drain_for(rx: &Receiver<Emission>, window: Duration) -> Vec<Emission> {
    recv_until(rx, window, |_| false)
}

fn bg(e: &Emission) -> Option<&str> {
    e.palette.tokens.get("--t-bg")
}

fn assert_seq_increasing(all: &[Emission]) {
    for w in all.windows(2) {
        assert_eq!(w[1].seq, w[0].seq + 1);
    }
}

// ---------------------------------------------------------------- real inotify

#[test]
fn valid_theme_then_switch_is_followed() {
    let home = TempHome::new("switch");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();

    let first = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(first.seq, 1);
    assert_eq!(first.cause, Cause::Initial);
    assert_eq!(first.palette.source, Source::Omarchy);
    assert_eq!(bg(&first), Some("#1a1b26"));
    assert_eq!(&first, h.initial());
    assert!(first
        .log_line()
        .starts_with("omarchy-theme applied tokyo-night omarchy "));

    omarchy_switch(&cur, SECOND, "second", false);
    let got = recv_until(&rx, Duration::from_secs(3), |e| e.palette.name == "second");
    let last = got.last().expect("an emission after the switch");
    assert_eq!(last.palette.name, "second");
    assert_eq!(last.palette.source, Source::Omarchy);
    assert_eq!(bg(last), Some("#101010"));
    assert!(
        got.iter().all(|e| e.palette.source == Source::Omarchy),
        "no brand flash during a switch"
    );
    assert!(last
        .to_json()
        .starts_with(&format!("{{\"seq\":{},\"source\":\"omarchy\"", last.seq)));
    h.stop();
}

#[test]
fn partial_then_complete_file_ends_on_full_palette() {
    // RESEARCH 12 Linux unit check, with the design timings (150 ms quiet,
    // 500 ms retry): colors.toml holding only background, a reload, then the
    // full file 200 ms later.
    let home = TempHome::new("partial");
    let cur = home.current_4x();
    write_theme(&cur, SECOND, Some("second"), false);
    let full = palette_from_map(
        &parse_colors(TOKYO_4X),
        false,
        "tokyo-night".into(),
        Mode::Dark,
    );
    assert_eq!(full.tokens.len(), TOKEN_NAMES.len());
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();
    let first = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(first.palette.source, Source::Omarchy);

    fs::write(cur.join("theme/colors.toml"), "background = \"#1a1b26\"\n").unwrap();
    fs::write(cur.join("theme.name"), "tokyo-night\n").unwrap(); // the reload trigger
    std::thread::sleep(Duration::from_millis(200));
    fs::write(cur.join("theme/colors.toml"), TOKYO_4X).unwrap();

    // Positive observation: the full palette itself must arrive.
    let got = recv_until(&rx, Duration::from_secs(3), |e| {
        e.palette.tokens == full.tokens
    });
    assert!(
        got.last().is_some_and(|e| e.palette.tokens == full.tokens),
        "the full palette was never emitted: {got:?}"
    );
    let after = drain_for(&rx, Duration::from_millis(700));
    let all: Vec<&Emission> = got.iter().chain(after.iter()).collect();
    assert!(
        all.iter().all(|e| e.palette.source != Source::Fallback),
        "no fallback for a partial file"
    );
    let last = all.last().unwrap();
    assert_eq!(last.palette.source, Source::Omarchy);
    assert_eq!(last.palette.tokens, full.tokens, "ends on the full palette");
    assert_eq!(last.palette.name, "tokyo-night");
    h.stop();
}

#[test]
fn access_events_do_not_reload_and_apply_count_settles() {
    let home = TempHome::new("access");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let settle = MAX_WAIT + RETRY + Duration::from_millis(300);
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();

    omarchy_switch(&cur, SECOND, "second", false);
    let got = recv_until(&rx, Duration::from_secs(3), |e| e.palette.name == "second");
    assert_eq!(got.last().map(|e| e.palette.name.as_str()), Some("second"));
    // Let the switch settle. The reader's own reads of theme.name produce
    // open, access and close-nowrite events; they must not retrigger.
    let extra = drain_for(&rx, settle);
    assert!(
        extra.len() <= 1,
        "apply count keeps increasing: {} more",
        extra.len()
    );

    // Reads by anyone (open, read, close without write) are ignored.
    for _ in 0..20 {
        let _ = fs::read(cur.join("theme.name")).unwrap();
        let _ = fs::read_dir(&cur).unwrap().count();
    }
    let after_reads = drain_for(&rx, settle);
    assert!(
        after_reads.is_empty(),
        "access events reloaded {} times",
        after_reads.len()
    );
    h.stop();
}

#[test]
fn light_then_invalid_live_keeps_last_good_then_retry_applies_fallback() {
    let home = TempHome::new("live-invalid");
    let cur = home.current_4x();
    write_theme(&cur, LIGHT, Some("flexoki-light"), false);
    let c = cfg(&home.path); // brand mode dark
    assert_eq!(c.brand_mode, Mode::Dark);
    let retry = RETRY;
    let (h, rx) = spawn_channel(c, Box::new(InotifyWatcher::new().unwrap())).unwrap();
    let first = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(
        (first.palette.source, first.palette.mode),
        (Source::Omarchy, Mode::Light)
    );

    let t0 = Instant::now();
    omarchy_switch(&cur, INVALID, "broken", false);
    let e = rx
        .recv_timeout(Duration::from_secs(3))
        .expect("the retry result");
    // Nothing was applied by the failed reload itself: the next emission is
    // the retry, at least retry_delay after the switch.
    assert_eq!(e.cause, Cause::Retry);
    assert!(t0.elapsed() >= retry);
    assert_eq!(
        (e.palette.source, e.palette.mode),
        (Source::Fallback, Mode::Dark)
    );
    assert!(e.palette.tokens.is_empty());
    assert_eq!(
        e.log_line(),
        format!("omarchy-theme applied broken fallback {}", e.unix_ms)
    );
    assert_eq!(e.seq, first.seq + 1);
    h.stop();
}

#[test]
fn unreadable_on_retry_keeps_last_good() {
    let home = TempHome::new("gone");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    // Covers the reload (150 ms) and its retry (500 ms later), with margin.
    let window = MAX_WAIT + RETRY;
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    // The theme folder disappears (as in the gap of a switch that never ends).
    fs::remove_dir_all(cur.join("theme")).unwrap();
    let got = drain_for(&rx, window);
    assert!(
        got.is_empty(),
        "an unreadable theme must not replace the last good palette"
    );
    // Liveness: the same loop still follows the folder once it is back, so
    // the silence above was the rule and not a stopped loop.
    write_theme(&cur, SECOND, Some("second"), false);
    let back = recv_until(&rx, Duration::from_secs(3), |e| e.palette.name == "second");
    let last = back.last().expect("no emission after the theme came back");
    assert_eq!(last.palette.name, "second");
    assert_eq!(last.palette.source, Source::Omarchy);
    h.stop();
}

#[test]
fn rapid_switches_end_on_the_last_theme() {
    let home = TempHome::new("rapid");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let settle = MAX_WAIT + RETRY + Duration::from_millis(300);
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    omarchy_switch(&cur, SECOND, "second", false);
    omarchy_switch(&cur, LIGHT, "flexoki-light", false);
    omarchy_switch(&cur, THIRD, "third", false);
    let mut got = recv_until(&rx, Duration::from_secs(3), |e| e.palette.name == "third");
    got.extend(drain_for(&rx, settle));
    let last = got.last().expect("emissions");
    assert_eq!(last.palette.name, "third");
    assert_eq!(bg(last), Some("#002b36"));
    assert_seq_increasing(&got);
    h.stop();
}

#[test]
fn missing_theme_at_start_then_theme_appears() {
    let home = TempHome::new("appear");
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();
    let first = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(first.palette.source, Source::Fallback);
    assert_eq!(first.palette.reason, Some(FallbackReason::NoThemeDir));
    assert_eq!(first.palette.mode, Mode::Dark);
    assert!(first.palette.tokens.is_empty());
    assert_eq!(
        first.log_line(),
        format!("omarchy-theme applied - fallback {}", first.unix_ms)
    );

    // Build the theme in a side folder and move it into place in one step.
    let side = home.path.join("side");
    write_theme(&side, TOKYO_4X, Some("tokyo-night"), false);
    fs::create_dir_all(home.path.join(".local/state/omarchy")).unwrap();
    fs::rename(&side, home.path.join(STATE_DIR_4X)).unwrap();
    let got = recv_until(&rx, Duration::from_secs(3), |e| {
        e.palette.source == Source::Omarchy
    });
    assert_eq!(
        got.last().map(|e| e.palette.name.as_str()),
        Some("tokyo-night")
    );
    h.stop();
}

#[test]
fn replaced_theme_dir_is_re_registered() {
    let home = TempHome::new("replaced");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();

    // Replace the watched dir itself: the old watch ends (move-self), the
    // loop re-registers on the new dir and re-reads.
    let side = home.path.join("side");
    write_theme(&side, SECOND, Some("second"), false);
    fs::rename(&cur, home.path.join("old-current")).unwrap();
    fs::rename(&side, &cur).unwrap();
    let got = recv_until(&rx, Duration::from_secs(3), |e| e.palette.name == "second");
    assert_eq!(got.last().map(|e| e.palette.name.as_str()), Some("second"));

    // The new dir is watched: a later switch is followed.
    omarchy_switch(&cur, THIRD, "third", false);
    let got = recv_until(&rx, Duration::from_secs(3), |e| e.palette.name == "third");
    assert_eq!(got.last().map(|e| e.palette.name.as_str()), Some("third"));
    h.stop();
}

#[test]
fn light_then_oversized_file_applies_fallback_after_retry() {
    // A readable regular file over 64 KiB is a rejection, not "cannot read":
    // the live reload keeps the last good palette, then the retry's fallback
    // applies (brand mode dark).
    let home = TempHome::new("oversized");
    let cur = home.current_4x();
    write_theme(&cur, LIGHT, Some("flexoki-light"), false);
    let (h, rx) = spawn_channel(cfg(&home.path), Box::new(InotifyWatcher::new().unwrap())).unwrap();
    let first = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(
        (first.palette.source, first.palette.mode),
        (Source::Omarchy, Mode::Light)
    );

    let big = oversized(TOKYO_4X);
    assert_eq!(big.len(), 65 * 1024);
    let t0 = Instant::now();
    omarchy_switch(&cur, &big, "big", false);
    let e = rx
        .recv_timeout(Duration::from_secs(3))
        .expect("the retry's fallback must apply");
    assert!(t0.elapsed() >= RETRY);
    assert_eq!(e.cause, Cause::Retry);
    assert_eq!(e.seq, first.seq + 1);
    assert_eq!(
        (e.palette.source, e.palette.mode),
        (Source::Fallback, Mode::Dark)
    );
    assert_eq!(
        e.palette.reason,
        Some(FallbackReason::Unreadable(ReadError::TooLarge))
    );
    assert!(e.palette.tokens.is_empty());
    h.stop();
}

// ------------------------------------------------------------ scripted watcher

#[derive(Default)]
struct Script {
    watch_calls: u32,
    /// The next this many watch() calls fail.
    fail_watch: u32,
    /// Wall-clock ms of each successful watch() call.
    watch_ok_ms: Vec<u64>,
    queue: VecDeque<io::Result<Vec<WatchEvent>>>,
    /// Emit one reload event per wait until this instant.
    stream_until: Option<Instant>,
    /// Run on each watch() call, with the call number (1 = first).
    on_watch: Option<Box<dyn FnMut(u32) + Send>>,
}

struct ScriptedWatcher(Arc<Mutex<Script>>);

impl Watcher for ScriptedWatcher {
    fn watch(&mut self, _dir: &Path) -> io::Result<()> {
        let mut s = self.0.lock().unwrap();
        s.watch_calls += 1;
        let n = s.watch_calls;
        if let Some(f) = s.on_watch.as_mut() {
            f(n);
        }
        if s.fail_watch > 0 {
            s.fail_watch -= 1;
            return Err(io::Error::other("watch failed"));
        }
        s.watch_ok_ms.push(wall_ms());
        Ok(())
    }

    fn clear(&mut self) {
        self.0.lock().unwrap().queue.clear();
    }

    fn wait(&mut self, timeout: Duration) -> io::Result<Vec<WatchEvent>> {
        let step = timeout.min(Duration::from_millis(10));
        std::thread::sleep(step);
        let mut s = self.0.lock().unwrap();
        if let Some(r) = s.queue.pop_front() {
            return r;
        }
        if s.stream_until.is_some_and(|t| Instant::now() < t) {
            return Ok(vec![file(EventKind::Modify, "theme.name")]);
        }
        Ok(Vec::new())
    }
}

fn file(kind: EventKind, name: &str) -> WatchEvent {
    WatchEvent::File {
        kind,
        name: name.into(),
    }
}

fn scripted() -> (Arc<Mutex<Script>>, Box<dyn Watcher>) {
    let s = Arc::new(Mutex::new(Script::default()));
    (Arc::clone(&s), Box::new(ScriptedWatcher(s)))
}

#[test]
fn reload_filter_names_and_kinds() {
    for kind in [
        EventKind::Create,
        EventKind::Modify,
        EventKind::Move,
        EventKind::Remove,
    ] {
        assert!(is_reload_event(&file(kind, "theme.name")));
        assert!(is_reload_event(&file(kind, "theme")));
        assert!(!is_reload_event(&file(kind, "next-theme")));
        assert!(!is_reload_event(&file(kind, "theme.generation")));
        assert!(!is_reload_event(&file(kind, "background")));
    }
    assert!(!is_reload_event(&file(EventKind::Access, "theme.name")));
    assert!(!is_reload_event(&file(EventKind::Access, "theme")));
    assert!(!is_reload_event(&file(EventKind::Other, "theme.name")));
    assert!(!is_reload_event(&WatchEvent::Rescan));
}

#[test]
fn watch_is_registered_before_first_read() {
    let home = TempHome::new("order");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    // A switch lands while the watch is being set up. Because the read comes
    // after the watch, the first palette already shows it.
    let cur2 = cur.clone();
    s.lock().unwrap().on_watch = Some(Box::new(move |_| {
        omarchy_switch(&cur2, SECOND, "second", false);
    }));
    let (h, _rx) = spawn_channel(cfg(&home.path), w).unwrap();
    assert_eq!(s.lock().unwrap().watch_calls, 1);
    assert_eq!(h.initial().palette.name, "second");
    assert_eq!(bg(h.initial()), Some("#101010"));
    h.stop();
}

#[test]
fn failed_registration_at_start_reads_nothing_until_registered() {
    // The theme is valid, but watch() fails twice before it succeeds. No
    // omarchy palette may be emitted before the first successful watch().
    let home = TempHome::new("reg-start");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    s.lock().unwrap().fail_watch = 2;
    let (h, rx) = spawn_channel(cfg(&home.path), w).unwrap();

    let first = h.initial().clone();
    assert_eq!(s.lock().unwrap().watch_calls, 1);
    assert_eq!(first.palette.source, Source::Fallback);
    assert_eq!(first.palette.reason, Some(FallbackReason::NoThemeDir));
    assert_eq!(first.palette.mode, Mode::Dark);
    assert!(first.palette.tokens.is_empty());
    assert_eq!(first.palette.name, "-");

    let got = recv_until(&rx, Duration::from_secs(3), |e| {
        e.palette.source == Source::Omarchy
    });
    let e = got.last().expect("emissions");
    assert_eq!(e.palette.source, Source::Omarchy, "registered in the end");
    assert_eq!(e.cause, Cause::Rescan);
    assert_eq!(e.palette.name, "tokyo-night");
    let s = s.lock().unwrap();
    assert_eq!(s.watch_calls, 3);
    assert!(
        e.unix_ms >= s.watch_ok_ms[0],
        "read before the first successful registration"
    );
    assert!(got[..got.len() - 1]
        .iter()
        .all(|x| x.palette.source != Source::Omarchy));
    drop(s);
    h.stop();
}

#[test]
fn failed_re_registration_reads_nothing_until_registered() {
    // After an overflow the re-register fails once: nothing is read until the
    // scheduled rewatch succeeds, then the re-read shows the new theme.
    let home = TempHome::new("reg-again");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    let (h, rx) = spawn_channel(cfg(&home.path), w).unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap();

    omarchy_switch(&cur, SECOND, "second", false);
    {
        let mut s = s.lock().unwrap();
        s.fail_watch = 1;
        s.queue.push_back(Ok(vec![WatchEvent::Rescan]));
    }
    let e = rx
        .recv_timeout(Duration::from_secs(3))
        .expect("the re-read after the rewatch");
    let s = s.lock().unwrap();
    assert_eq!(s.watch_calls, 3);
    assert!(
        e.unix_ms >= s.watch_ok_ms[1],
        "read after a failed registration"
    );
    assert_eq!(e.cause, Cause::Rescan);
    assert_eq!(e.seq, 2);
    assert_eq!(e.palette.name, "second");
    drop(s);
    h.stop();
}

#[test]
fn access_only_events_never_reload() {
    let home = TempHome::new("access-scripted");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    let (h, rx) = spawn_channel(cfg(&home.path), w).unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap();
    for _ in 0..30 {
        s.lock().unwrap().queue.push_back(Ok(vec![
            file(EventKind::Access, "theme.name"),
            file(EventKind::Access, "theme"),
            file(EventKind::Other, "theme.name"),
            file(EventKind::Modify, "theme.generation"),
        ]));
    }
    assert!(drain_for(&rx, Duration::from_millis(800)).is_empty());
    h.stop();
}

#[test]
fn burst_is_coalesced_and_capped() {
    let home = TempHome::new("burst");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    let (h, rx) = spawn_channel(cfg(&home.path), w).unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap();

    // A steady stream of events (about every 10 ms) for 2.5 s: the 150 ms
    // quiet time never passes, so the first reload comes at the 1 s cap.
    let t0 = Instant::now();
    s.lock().unwrap().stream_until = Some(t0 + Duration::from_millis(2500));
    let first = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("a capped reload");
    let at = t0.elapsed();
    assert_eq!(first.cause, Cause::Reload);
    assert!(
        at >= MAX_WAIT - Duration::from_millis(50) && at < MAX_WAIT + Duration::from_millis(500),
        "first reload at {at:?}"
    );

    // The rest of the stream: about one reload per cap window plus one after
    // the stream ends, not one per event.
    let during = drain_for(&rx, Duration::from_millis(1800));
    assert!(
        during.len() <= 3,
        "{} reloads for about 250 events",
        during.len() + 1
    );

    // A single event reloads after the quiet time.
    std::thread::sleep(Duration::from_millis(300));
    let _ = drain_for(&rx, Duration::from_millis(50));
    let t1 = Instant::now();
    s.lock()
        .unwrap()
        .queue
        .push_back(Ok(vec![file(EventKind::Create, "theme")]));
    let one = rx.recv_timeout(Duration::from_secs(1)).expect("a reload");
    let took = t1.elapsed();
    assert_eq!(one.cause, Cause::Reload);
    assert!(
        took >= QUIET - Duration::from_millis(10) && took < QUIET + Duration::from_millis(250),
        "single event took {took:?}"
    );
    h.stop();
}

#[test]
fn overflow_re_registers_then_re_reads() {
    let home = TempHome::new("overflow");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    // The theme changes inside the second watch() call, the re-register: a
    // re-read done before re-registering would still show tokyo-night.
    let cur2 = cur.clone();
    s.lock().unwrap().on_watch = Some(Box::new(move |n| {
        if n == 2 {
            omarchy_switch(&cur2, SECOND, "second", false);
        }
    }));
    let (h, rx) = spawn_channel(cfg(&home.path), w).unwrap();
    let first = rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert_eq!(first.palette.name, "tokyo-night");
    assert_eq!(s.lock().unwrap().watch_calls, 1);

    s.lock()
        .unwrap()
        .queue
        .push_back(Ok(vec![WatchEvent::Rescan]));
    let e = rx.recv_timeout(Duration::from_secs(1)).expect("re-read");
    assert_eq!(e.cause, Cause::Rescan);
    assert_eq!(e.palette.name, "second");
    assert_eq!(s.lock().unwrap().watch_calls, 2);
    h.stop();
}

#[test]
fn watcher_error_re_registers_then_re_reads() {
    let home = TempHome::new("error");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    // The theme changes inside each re-register call (2 and 3).
    let cur2 = cur.clone();
    s.lock().unwrap().on_watch = Some(Box::new(move |n| match n {
        2 => omarchy_switch(&cur2, THIRD, "third", false),
        3 => omarchy_switch(&cur2, SECOND, "second", false),
        _ => {}
    }));
    let (h, rx) = spawn_channel(cfg(&home.path), w).unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap();

    s.lock()
        .unwrap()
        .queue
        .push_back(Err(io::Error::other("backend failed")));
    let e = rx.recv_timeout(Duration::from_secs(1)).expect("re-read");
    assert_eq!(e.cause, Cause::Rescan);
    assert_eq!(e.palette.name, "third");
    assert_eq!(s.lock().unwrap().watch_calls, 2);

    // A lost watch is handled the same way.
    s.lock()
        .unwrap()
        .queue
        .push_back(Ok(vec![WatchEvent::WatchLost]));
    let e = rx.recv_timeout(Duration::from_secs(1)).expect("re-read");
    assert_eq!(e.cause, Cause::Rescan);
    assert_eq!(e.palette.name, "second");
    assert_eq!(s.lock().unwrap().watch_calls, 3);
    h.stop();
}

#[test]
fn callback_gets_every_emission_with_sequence_numbers() {
    let home = TempHome::new("callback");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let (s, w) = scripted();
    let seen: Arc<Mutex<Vec<(u64, String)>>> = Arc::default();
    let seen2 = Arc::clone(&seen);
    let h = spawn(cfg(&home.path), w, move |e| {
        seen2.lock().unwrap().push((e.seq, e.log_line()));
    })
    .unwrap();
    assert_eq!(
        seen.lock().unwrap().len(),
        1,
        "initial emission is delivered before spawn returns"
    );
    // Events 300 ms apart: each is its own burst, reloaded after 150 ms.
    for _ in 0..3 {
        s.lock()
            .unwrap()
            .queue
            .push_back(Ok(vec![file(EventKind::Modify, "theme.name")]));
        std::thread::sleep(Duration::from_millis(300));
    }
    h.stop();
    let seen = seen.lock().unwrap();
    let seqs: Vec<u64> = seen.iter().map(|(n, _)| *n).collect();
    assert_eq!(seqs, (1..=seqs.len() as u64).collect::<Vec<_>>());
    assert!(seqs.len() >= 4, "{seqs:?}");
    assert!(seen
        .iter()
        .all(|(_, l)| l.starts_with("omarchy-theme applied tokyo-night omarchy ")));
}
