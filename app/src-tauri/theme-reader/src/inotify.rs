//! Linux inotify backend for the [`Watcher`] trait, plus the platform flag
//! constants the reader needs.
//!
//! This is the only file with unsafe code. It declares five libc functions
//! (std already links libc on Linux) and wraps them in a small safe type. Each
//! unsafe block is commented with why it is sound. Event parsing works on a
//! byte buffer with safe code.

#![allow(unsafe_code)]

use std::ffi::{c_char, c_int, c_ulong, c_void, CString};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::time::Duration;

use crate::watch::{EventKind, WatchEvent, Watcher};

// Open flags. Values from the Linux uapi headers; they differ on a few
// architectures.
#[cfg(any(target_arch = "mips", target_arch = "mips64"))]
pub(crate) const O_NONBLOCK: c_int = 0x80;
#[cfg(any(target_arch = "sparc", target_arch = "sparc64"))]
pub(crate) const O_NONBLOCK: c_int = 0x4000;
#[cfg(not(any(
    target_arch = "mips",
    target_arch = "mips64",
    target_arch = "sparc",
    target_arch = "sparc64"
)))]
pub(crate) const O_NONBLOCK: c_int = 0o4000;

#[cfg(any(target_arch = "mips", target_arch = "mips64"))]
const O_CLOEXEC: c_int = 0x80000;
#[cfg(any(target_arch = "sparc", target_arch = "sparc64"))]
const O_CLOEXEC: c_int = 0x400000;
#[cfg(not(any(
    target_arch = "mips",
    target_arch = "mips64",
    target_arch = "sparc",
    target_arch = "sparc64"
)))]
const O_CLOEXEC: c_int = 0o2000000;

// inotify_init1 flags equal the matching open flags.
const IN_NONBLOCK: c_int = O_NONBLOCK;
const IN_CLOEXEC: c_int = O_CLOEXEC;

// inotify event bits (linux/inotify.h).
const IN_ACCESS: u32 = 0x0000_0001;
const IN_MODIFY: u32 = 0x0000_0002;
const IN_ATTRIB: u32 = 0x0000_0004;
const IN_CLOSE_WRITE: u32 = 0x0000_0008;
const IN_CLOSE_NOWRITE: u32 = 0x0000_0010;
const IN_OPEN: u32 = 0x0000_0020;
const IN_MOVED_FROM: u32 = 0x0000_0040;
const IN_MOVED_TO: u32 = 0x0000_0080;
const IN_CREATE: u32 = 0x0000_0100;
const IN_DELETE: u32 = 0x0000_0200;
const IN_DELETE_SELF: u32 = 0x0000_0400;
const IN_MOVE_SELF: u32 = 0x0000_0800;
const IN_UNMOUNT: u32 = 0x0000_2000;
const IN_Q_OVERFLOW: u32 = 0x0000_4000;
const IN_IGNORED: u32 = 0x0000_8000;
const IN_ONLYDIR: u32 = 0x0100_0000;

/// Events subscribed on the theme directory. Access-type events are included
/// on purpose so the loop's filter (not the subscription) is what ignores
/// them, and a test can prove it.
const WATCH_MASK: u32 = IN_ACCESS
    | IN_OPEN
    | IN_CLOSE_NOWRITE
    | IN_MODIFY
    | IN_ATTRIB
    | IN_CLOSE_WRITE
    | IN_MOVED_FROM
    | IN_MOVED_TO
    | IN_CREATE
    | IN_DELETE
    | IN_DELETE_SELF
    | IN_MOVE_SELF
    | IN_ONLYDIR;

const POLLIN: i16 = 0x1;

/// Bytes read from the inotify fd per [`Watcher::wait`] call.
const READ_BYTES: usize = 16 * 1024;

#[repr(C)]
struct PollFd {
    fd: c_int,
    events: i16,
    revents: i16,
}

extern "C" {
    fn inotify_init1(flags: c_int) -> c_int;
    fn inotify_add_watch(fd: c_int, pathname: *const c_char, mask: u32) -> c_int;
    fn read(fd: c_int, buf: *mut c_void, count: usize) -> isize;
    fn close(fd: c_int) -> c_int;
    fn poll(fds: *mut PollFd, nfds: c_ulong, timeout: c_int) -> c_int;
}

/// One inotify instance with at most one directory watch.
struct Inotify {
    fd: c_int,
}

impl Inotify {
    fn new() -> io::Result<Inotify> {
        // SAFETY: inotify_init1 takes only flags and returns a new fd or -1.
        let fd = unsafe { inotify_init1(IN_NONBLOCK | IN_CLOEXEC) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Inotify { fd })
    }

    fn add_watch(&self, dir: &Path) -> io::Result<()> {
        let c = CString::new(dir.as_os_str().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path holds a NUL byte"))?;
        // SAFETY: `c` is a valid NUL-terminated string that outlives the call;
        // `self.fd` is an open inotify fd owned by this value.
        let wd = unsafe { inotify_add_watch(self.fd, c.as_ptr(), WATCH_MASK) };
        if wd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Waits up to `timeout` for the fd to be readable. Ok(false) on timeout.
    fn wait_readable(&self, timeout: Duration) -> io::Result<bool> {
        let ms = poll_timeout_ms(timeout);
        let mut pfd = PollFd {
            fd: self.fd,
            events: POLLIN,
            revents: 0,
        };
        // SAFETY: `pfd` is a valid, writable pollfd array of length 1 that
        // lives for the duration of the call.
        let n = unsafe { poll(&mut pfd, 1, ms) };
        if n < 0 {
            let e = io::Error::last_os_error();
            if e.kind() == io::ErrorKind::Interrupted {
                return Ok(false);
            }
            return Err(e);
        }
        Ok(n > 0)
    }

    /// Reads queued events into `buf`, at most `buf.len()` bytes in one
    /// call. Returns bytes read; 0 when nothing is queued.
    fn read_events(&self, buf: &mut [u8]) -> io::Result<usize> {
        // SAFETY: `buf` is a valid writable region of `buf.len()` bytes; the
        // kernel writes at most that many.
        let n = unsafe { read(self.fd, buf.as_mut_ptr() as *mut c_void, buf.len()) };
        if n < 0 {
            let e = io::Error::last_os_error();
            return match e.kind() {
                io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted => Ok(0),
                _ => Err(e),
            };
        }
        Ok(n as usize)
    }
}

/// The poll timeout in milliseconds. A positive timeout under 1 ms rounds up
/// to 1 ms, so a short wait sleeps instead of returning at once and spinning.
fn poll_timeout_ms(timeout: Duration) -> c_int {
    if timeout.is_zero() {
        return 0;
    }
    timeout.as_millis().clamp(1, c_int::MAX as u128) as c_int
}

impl Drop for Inotify {
    fn drop(&mut self) {
        // SAFETY: `self.fd` is owned by this value and closed exactly once.
        unsafe {
            close(self.fd);
        }
    }
}

/// Parses a buffer of `struct inotify_event` records (safe code).
fn parse_events(buf: &[u8], out: &mut Vec<WatchEvent>) {
    const HEADER: usize = 16; // wd i32, mask u32, cookie u32, len u32
    let mut i = 0;
    while i + HEADER <= buf.len() {
        let word = |o: usize| {
            u32::from_ne_bytes([buf[i + o], buf[i + o + 1], buf[i + o + 2], buf[i + o + 3]])
        };
        let mask = word(4);
        let len = word(12) as usize;
        let end = (i + HEADER + len).min(buf.len());
        let raw_name = &buf[i + HEADER..end];
        let name_bytes = raw_name.split(|b| *b == 0).next().unwrap_or(&[]);
        let name = std::ffi::OsStr::from_bytes(name_bytes).to_os_string();
        i = i + HEADER + len;

        if mask & IN_Q_OVERFLOW != 0 {
            out.push(WatchEvent::Rescan);
            continue;
        }
        if mask & (IN_IGNORED | IN_DELETE_SELF | IN_MOVE_SELF | IN_UNMOUNT) != 0 {
            out.push(WatchEvent::WatchLost);
            continue;
        }
        let kind = if mask & IN_CREATE != 0 {
            EventKind::Create
        } else if mask & (IN_MODIFY | IN_CLOSE_WRITE) != 0 {
            EventKind::Modify
        } else if mask & (IN_MOVED_FROM | IN_MOVED_TO) != 0 {
            EventKind::Move
        } else if mask & IN_DELETE != 0 {
            EventKind::Remove
        } else if mask & (IN_ACCESS | IN_OPEN | IN_CLOSE_NOWRITE) != 0 {
            EventKind::Access
        } else {
            EventKind::Other
        };
        out.push(WatchEvent::File { kind, name });
    }
}

/// Watches one directory, non-recursively, with Linux inotify.
///
/// [`Watcher::watch`] replaces the inotify instance (close, init, add), so a
/// re-register after an overflow or a lost watch starts clean.
pub struct InotifyWatcher {
    inner: Option<Inotify>,
}

impl InotifyWatcher {
    /// Creates a watcher with no directory yet. Fails if inotify is not
    /// available.
    pub fn new() -> io::Result<InotifyWatcher> {
        Ok(InotifyWatcher {
            inner: Some(Inotify::new()?),
        })
    }
}

impl Watcher for InotifyWatcher {
    fn watch(&mut self, dir: &Path) -> io::Result<()> {
        self.clear();
        let ino = Inotify::new()?;
        ino.add_watch(dir)?;
        self.inner = Some(ino);
        Ok(())
    }

    fn clear(&mut self) {
        self.inner = None;
    }

    fn wait(&mut self, timeout: Duration) -> io::Result<Vec<WatchEvent>> {
        let Some(ino) = &self.inner else {
            std::thread::sleep(timeout);
            return Ok(Vec::new());
        };
        let mut events = Vec::new();
        if !ino.wait_readable(timeout)? {
            return Ok(events);
        }
        // ONE read per wait, so a continuous stream of events cannot hold the
        // loop: what is still queued keeps the fd readable (poll is level
        // triggered) and comes back on the next wait. 16 KiB holds many
        // events; a single event is at most 16 + NAME_MAX + 1 bytes.
        let mut buf = vec![0u8; READ_BYTES];
        let n = ino.read_events(&mut buf)?;
        parse_events(&buf[..n], &mut events);
        Ok(events)
    }
}

/// Test support: event records and a watcher over any readable fd, so tests
/// can feed the backend a stream with more records than one read.
#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use std::os::fd::{IntoRawFd, OwnedFd};

    /// One `struct inotify_event` record, its name NUL-padded to a multiple
    /// of 16 bytes.
    pub(crate) fn record(mask: u32, name: &str) -> Vec<u8> {
        let mut padded = name.as_bytes().to_vec();
        if !padded.is_empty() {
            padded.push(0);
            padded.resize(padded.len().div_ceil(16) * 16, 0);
        }
        let mut v = Vec::new();
        v.extend_from_slice(&1i32.to_ne_bytes());
        v.extend_from_slice(&mask.to_ne_bytes());
        v.extend_from_slice(&0u32.to_ne_bytes());
        v.extend_from_slice(&(padded.len() as u32).to_ne_bytes());
        v.extend_from_slice(&padded);
        v
    }

    /// One read's worth of `IN_MODIFY` records naming `theme.name` (32 bytes
    /// each, so 512 records fill the 16 KiB read buffer exactly).
    pub(crate) fn reload_chunk() -> Vec<u8> {
        let one = record(IN_MODIFY, "theme.name");
        assert_eq!(one.len(), 32);
        one.repeat(16 * 1024 / one.len())
    }

    /// A watcher that polls and reads `fd` instead of an inotify instance.
    /// Calling `watch` on it would replace the fd, so tests drive `wait` only.
    pub(crate) fn watcher_from_fd(fd: OwnedFd) -> InotifyWatcher {
        InotifyWatcher {
            inner: Some(Inotify {
                fd: fd.into_raw_fd(),
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use std::os::unix::fs::DirBuilderExt;
    use std::os::unix::net::UnixDatagram;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Instant;

    #[test]
    fn one_wait_returns_one_read_and_leaves_the_rest_queued() {
        // Three reads' worth of records are queued (each datagram is one
        // 16 KiB read of 512 records). A wait returns after ONE read; the
        // rest stays queued and comes back on the next waits.
        let (tx, rx) = UnixDatagram::pair().unwrap();
        rx.set_nonblocking(true).unwrap();
        for _ in 0..3 {
            tx.send(&reload_chunk()).unwrap();
        }
        let mut w = watcher_from_fd(rx.into());
        let mut sizes = Vec::new();
        for _ in 0..4 {
            sizes.push(w.wait(Duration::from_millis(100)).unwrap().len());
        }
        assert_eq!(sizes, vec![512, 512, 512, 0]);
    }

    static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

    /// How many candidate names `TempDir::create` tries before it fails.
    const TEMP_ATTEMPTS: u32 = 64;

    /// Candidate temp dir number `n` for `tag` under `std::env::temp_dir()`.
    fn temp_candidate(tag: &str, n: u32) -> PathBuf {
        std::env::temp_dir().join(format!(
            "omarchy-theme-reader-unit-{tag}-{}-{n}",
            std::process::id()
        ))
    }

    /// An empty directory this test created exclusively (non-recursive, mode
    /// 0o700), removed with `remove_dir` on drop. A name that already exists
    /// is skipped, never modified or removed.
    struct TempDir(PathBuf);

    impl TempDir {
        fn create(tag: &str, counter: &AtomicU32) -> TempDir {
            for _ in 0..TEMP_ATTEMPTS {
                let path = temp_candidate(tag, counter.fetch_add(1, Ordering::SeqCst));
                match std::fs::DirBuilder::new().mode(0o700).create(&path) {
                    // The directory is ours: only now build the guard.
                    Ok(()) => return TempDir(path),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(e) => panic!("cannot create {}: {e}", path.display()),
                }
            }
            panic!("no free temp dir for {tag} after {TEMP_ATTEMPTS} attempts");
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir(&self.0);
        }
    }

    #[test]
    fn short_wait_sleeps_instead_of_returning_at_once() {
        // A positive timeout under 1 ms is a 1 ms poll, not a 0 ms one that
        // returns at once and lets the loop spin.
        let dir = TempDir::create("short-wait", &TEMP_COUNTER);
        let mut w = InotifyWatcher::new().unwrap();
        w.watch(&dir.0).unwrap();
        for _ in 0..5 {
            let t = Instant::now();
            assert!(w.wait(Duration::from_micros(300)).unwrap().is_empty());
            let took = t.elapsed();
            assert!(
                took >= Duration::from_micros(300),
                "returned after {took:?}"
            );
        }
    }

    #[test]
    fn temp_dir_skips_an_existing_dir_and_leaves_it_unchanged() {
        // A directory with a sentinel file already at candidate 0 survives
        // the helper and its drop unchanged; the helper takes another name.
        // Dedicated tag and local counter, so no other test touches these
        // names.
        let counter = AtomicU32::new(0);
        let tag = "temp-collision";
        let taken = temp_candidate(tag, 0);
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&taken)
            .unwrap();
        let sentinel = taken.join("sentinel");
        std::fs::write(&sentinel, "not the helper's\n").unwrap();

        let dir = TempDir::create(tag, &counter);
        let used = dir.0.clone();
        drop(dir);

        let entries: Vec<_> = std::fs::read_dir(&taken)
            .map(|d| d.map(|e| e.unwrap().file_name()).collect())
            .unwrap_or_default();
        let content = std::fs::read_to_string(&sentinel).ok();
        let _ = std::fs::remove_file(&sentinel);
        let _ = std::fs::remove_dir(&taken);
        assert_eq!(
            content.as_deref(),
            Some("not the helper's\n"),
            "candidate 0 or its sentinel did not survive"
        );
        assert_eq!(entries, vec![std::ffi::OsString::from("sentinel")]);
        assert_ne!(used, taken, "the helper reused candidate 0");
        assert!(!used.exists(), "the helper's own dir was not removed");
    }

    #[test]
    fn poll_timeout_rounds_sub_millisecond_up() {
        assert_eq!(poll_timeout_ms(Duration::ZERO), 0);
        assert_eq!(poll_timeout_ms(Duration::from_nanos(1)), 1);
        assert_eq!(poll_timeout_ms(Duration::from_micros(999)), 1);
        assert_eq!(poll_timeout_ms(Duration::from_millis(50)), 50);
    }

    #[test]
    fn parses_kinds_and_names() {
        let mut buf = record(IN_CLOSE_WRITE, "theme.name");
        buf.extend(record(IN_MOVED_TO | 0x4000_0000, "theme"));
        buf.extend(record(IN_ACCESS, "theme.name"));
        buf.extend(record(IN_Q_OVERFLOW, ""));
        buf.extend(record(IN_IGNORED, ""));
        let mut out = Vec::new();
        parse_events(&buf, &mut out);
        assert_eq!(
            out,
            vec![
                WatchEvent::File {
                    kind: EventKind::Modify,
                    name: "theme.name".into()
                },
                WatchEvent::File {
                    kind: EventKind::Move,
                    name: "theme".into()
                },
                WatchEvent::File {
                    kind: EventKind::Access,
                    name: "theme.name".into()
                },
                WatchEvent::Rescan,
                WatchEvent::WatchLost,
            ]
        );
    }
}
