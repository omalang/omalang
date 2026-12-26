mod common;

use std::{fs, io};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::Duration;

use common::{write_theme, TempHome, LIGHT, TOKYO_4X};
use omarchy_theme_reader::{
    spawn_channel, Config, Emission, Handle, InotifyWatcher, Mode, Source, WatchEvent, Watcher,
    STATE_DIR_4X,
};

fn start(home: &TempHome) -> omarchy_theme_reader::Handle {
    omarchy_theme_reader::spawn(
        Config::for_desktop(home.path.clone()),
        Box::new(InotifyWatcher::new().unwrap()),
        |_| {},
    )
    .unwrap()
}

fn start_with_both_themes(home: &TempHome) -> (PathBuf, Handle, Receiver<Emission>) {
    let state = home.current_4x();
    write_theme(&state, TOKYO_4X, None, false);
    write_theme(&home.current_3x(), LIGHT, None, false);
    let (reader, changes) = spawn_channel(
        Config::for_desktop(home.path.clone()),
        Box::new(InotifyWatcher::new().unwrap()),
    )
    .unwrap();
    assert_background(&changes, 1, "#1a1b26");
    (state, reader, changes)
}

fn assert_background(changes: &Receiver<Emission>, seq: u64, background: &str) {
    let next = changes.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(next.seq, seq);
    assert_eq!(next.palette.tokens.get("--t-bg"), Some(background));
}

#[test]
fn desktop_returns_to_state_after_a_live_switch_to_legacy() {
    let home = TempHome::new("desktop-live-order");
    let (state, _reader, changes) = start_with_both_themes(&home);
    let parked = state.with_file_name("parked");
    fs::rename(&state, &parked).unwrap();
    assert_background(&changes, 2, "#fffcf0");
    fs::rename(&parked, &state).unwrap();
    assert_background(&changes, 3, "#1a1b26");
}

struct RenameBeforeStateWatch {
    inner: InotifyWatcher,
    state: PathBuf,
    attempts: usize,
    cleared: Arc<AtomicBool>,
}

impl Watcher for RenameBeforeStateWatch {
    fn watch(&mut self, dir: &Path) -> io::Result<()> {
        self.attempts += 1;
        if self.attempts == 2 {
            // The reader has opened state/current, but inotify has yet to attach.
            fs::rename(&self.state, self.state.with_file_name("parked"))?;
        }
        self.inner.watch(dir)
    }

    fn clear(&mut self) {
        assert_eq!(self.attempts, 2);
        self.inner.clear();
        let parked = self.state.with_file_name("parked");
        fs::write(parked.join("watch-cleanup-probe"), "changed").unwrap();
        assert!(self.inner.wait(Duration::ZERO).unwrap().is_empty());
        self.cleared.store(true, Ordering::SeqCst);
    }

    fn wait(&mut self, timeout: Duration) -> io::Result<Vec<WatchEvent>> {
        self.inner.wait(timeout)
    }
}

#[test]
fn desktop_rechecks_after_state_parent_moves_before_watch_install() {
    let home = TempHome::new("desktop-rename-before-watch");
    let state = home.path.join(STATE_DIR_4X);
    let pending = state.with_file_name("pending");
    write_theme(&pending, TOKYO_4X, None, false);
    write_theme(&home.current_3x(), LIGHT, None, false);
    let cleared = Arc::new(AtomicBool::new(false));
    let watcher = RenameBeforeStateWatch {
        inner: InotifyWatcher::new().unwrap(),
        state: state.clone(),
        attempts: 0,
        cleared: Arc::clone(&cleared),
    };
    let (_reader, changes) =
        spawn_channel(Config::for_desktop(home.path.clone()), Box::new(watcher)).unwrap();
    assert_background(&changes, 1, "#fffcf0");
    fs::rename(&pending, &state).unwrap();
    // The pinned state palette must never be published. The next timed recheck
    // must find legacy after the state move, even without an inotify event.
    assert_background(&changes, 2, "#fffcf0");
    assert!(cleared.load(Ordering::SeqCst), "rejected watch was not cleared");
    fs::rename(state.with_file_name("parked"), &state).unwrap();
    assert_background(&changes, 3, "#1a1b26");
}

#[test]
fn desktop_applies_legacy_when_only_the_state_theme_is_removed() {
    let home = TempHome::new("desktop-live-theme-removal");
    let (state, _reader, changes) = start_with_both_themes(&home);
    fs::remove_dir_all(state.join("theme")).unwrap();
    assert_background(&changes, 2, "#fffcf0");
}

#[test]
fn desktop_uses_state_theme_before_config_theme_and_ignores_sibling_name() {
    let home = TempHome::new("desktop-order");
    let config = home.current_3x();
    write_theme(&config, LIGHT, Some("ignored-name"), false);
    let state = home.current_4x();
    assert_eq!(start(&home).initial().palette.mode, Mode::Light);
    write_theme(&state, TOKYO_4X, Some("ignored-name"), false);
    let reader = start(&home);
    assert_eq!(reader.initial().palette.mode, Mode::Dark);
    assert_eq!(reader.initial().palette.tokens.get("--t-bg"), Some("#1a1b26"));
    assert_eq!(reader.initial().palette.name, "-");
}

#[test]
fn desktop_rejects_parent_escape_and_accepts_theme_directory_link() {
    let home = TempHome::new("desktop-dir-links");
    let copied = home.path.join("copied");
    write_theme(&copied, TOKYO_4X, None, false);
    let state = home.path.join(STATE_DIR_4X);
    fs::create_dir_all(state.parent().unwrap()).unwrap();
    symlink(&copied, &state).unwrap();
    assert_eq!(start(&home).initial().palette.source, Source::Fallback);

    let config = home.current_3x();
    symlink(copied.join("theme"), config.join("theme")).unwrap();
    assert_eq!(start(&home).initial().palette.source, Source::Omarchy);
}

#[test]
fn desktop_does_not_follow_links_inside_the_theme() {
    let home = TempHome::new("desktop-file-links");
    let current = home.current_4x();
    write_theme(&current, TOKYO_4X, None, false);
    let outside = home.path.join("other");
    fs::write(&outside, TOKYO_4X).unwrap();
    symlink(&outside, current.join("theme/light.mode")).unwrap();
    assert_eq!(start(&home).initial().palette.mode, Mode::Dark);

    let colors = current.join("theme/colors.toml");
    fs::remove_file(&colors).unwrap();
    symlink(&outside, colors).unwrap();
    assert_eq!(start(&home).initial().palette.source, Source::Fallback);
}

#[test]
fn desktop_restores_fallback_if_the_replacement_remains_unreadable() {
    let home = TempHome::new("desktop-fallback");
    let current = home.current_4x();
    write_theme(&current, TOKYO_4X, None, false);
    let (_handle, changes) = spawn_channel(
        Config::for_desktop(home.path.clone()),
        Box::new(InotifyWatcher::new().unwrap()),
    )
    .unwrap();
    assert_eq!(changes.recv().unwrap().palette.source, Source::Omarchy);
    fs::rename(current.join("theme"), current.join("old-theme")).unwrap();
    let next = changes.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(next.seq, 2);
    assert_eq!(next.palette.source, Source::Fallback);
}
