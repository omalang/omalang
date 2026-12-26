//! File input and location: bounded reads, rejected file kinds, the parser,
//! the metadata-only light marker, and the 4.x / 3.x lookup.

mod common;

use std::fs;
use std::process::Command;
use std::sync::mpsc;
use std::time::Duration;

use common::*;
use omarchy_theme_reader::*;

#[test]
fn locate_prefers_4x_then_3x_then_none() {
    let home = TempHome::new("locate");
    assert_eq!(locate_theme_dir(&home.path), None);
    let d3 = home.current_3x();
    assert_eq!(locate_theme_dir(&home.path), Some(d3));
    let d4 = home.current_4x();
    assert_eq!(locate_theme_dir(&home.path), Some(d4));
}

#[test]
fn locate_follows_a_symlinked_current_dir() {
    let home = TempHome::new("symlink");
    let real = home.path.join("real-current");
    write_theme(&real, TOKYO_4X, Some("tokyo-night"), false);
    fs::create_dir_all(home.path.join(".local/state/omarchy")).unwrap();
    std::os::unix::fs::symlink(&real, home.path.join(STATE_DIR_4X)).unwrap();
    let dir = locate_theme_dir(&home.path).expect("located");
    let p = read_theme(Some(&dir), Mode::Dark);
    assert_eq!(p.source, Source::Omarchy);
    assert_eq!(p.name, "tokyo-night");
}

#[test]
fn file_of_65_kib_is_rejected() {
    let home = TempHome::new("big");
    let f = home.path.join("big.toml");
    let mut text = String::from("background = \"#1a1b26\"\n");
    while text.len() < 65 * 1024 {
        text.push_str("# padding line for the size limit check\n");
    }
    text.truncate(65 * 1024);
    fs::write(&f, &text).unwrap();
    assert_eq!(read_limited(&f), Err(ReadError::TooLarge));

    // And through the reader: a 65 KiB colors.toml gives fallback.
    let cur = home.current_4x();
    write_theme(&cur, &text, Some("big"), false);
    let p = read_theme(Some(&cur), Mode::Dark);
    assert_eq!(p.source, Source::Fallback);
    assert_eq!(
        p.reason,
        Some(FallbackReason::Unreadable(ReadError::TooLarge))
    );
}

#[test]
fn file_of_exactly_64_kib_is_accepted() {
    let home = TempHome::new("limit");
    let f = home.path.join("limit.toml");
    fs::write(&f, "a".repeat(MAX_FILE_BYTES as usize)).unwrap();
    assert_eq!(read_limited(&f).map(|s| s.len()), Ok(64 * 1024));
    fs::write(&f, "a".repeat(MAX_FILE_BYTES as usize + 1)).unwrap();
    assert_eq!(read_limited(&f), Err(ReadError::TooLarge));
}

#[test]
fn fifo_without_writer_is_rejected_within_timeout() {
    let home = TempHome::new("fifo");
    let cur = home.current_4x();
    fs::create_dir_all(cur.join("theme")).unwrap();
    let fifo = cur.join("theme/colors.toml");
    let st = Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .expect("run mkfifo");
    assert!(st.success(), "mkfifo failed");

    let (tx, rx) = mpsc::channel();
    let path = fifo.clone();
    let cur2 = cur.clone();
    std::thread::spawn(move || {
        let direct = read_limited(&path);
        let through_reader = read_theme(Some(&cur2), Mode::Dark);
        let _ = tx.send((direct, through_reader));
    });
    let (direct, p) = rx
        .recv_timeout(Duration::from_secs(3))
        .expect("reading a no-writer FIFO must not block");
    assert_eq!(direct, Err(ReadError::NotRegular));
    assert_eq!(p.source, Source::Fallback);
    assert_eq!(
        p.reason,
        Some(FallbackReason::Unreadable(ReadError::NotRegular))
    );
}

#[test]
fn directory_and_device_are_rejected() {
    let home = TempHome::new("kinds");
    assert_eq!(read_limited(&home.path), Err(ReadError::NotRegular));
    let null = std::path::Path::new("/dev/null");
    if null.exists() {
        assert_eq!(read_limited(null), Err(ReadError::NotRegular));
    }
}

#[test]
fn missing_file_is_an_io_error() {
    let home = TempHome::new("missing");
    assert!(matches!(
        read_limited(&home.path.join("nope")),
        Err(ReadError::Io(std::io::ErrorKind::NotFound))
    ));
}

#[test]
fn non_utf8_is_rejected() {
    let home = TempHome::new("utf8");
    let f = home.path.join("bad.toml");
    fs::write(&f, b"background = \"#1a1b26\"\nname = \"\xff\xfe\"\n").unwrap();
    assert_eq!(read_limited(&f), Err(ReadError::NotUtf8));
}

#[test]
fn light_marker_is_checked_by_metadata_only() {
    let home = TempHome::new("marker");
    let m = home.path.join("light.mode");
    assert!(!light_mode_exists(&m));
    fs::write(&m, "").unwrap();
    assert!(light_mode_exists(&m));

    // A FIFO marker with no writer: a metadata check returns at once and does
    // not count it (not a regular file). Opening it would not block either,
    // but the check never opens it.
    let fifo = home.path.join("fifo.mode");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(light_mode_exists(&fifo));
    });
    assert_eq!(rx.recv_timeout(Duration::from_secs(3)), Ok(false));
}

#[test]
fn parser_follows_omarchy_line_rules() {
    let text = "\
# comment = \"#000000\"
mode = \"dark\"
accent='#7aa2f7'   # inline comment
 selection = \"#292e42\" # trailing
muted = #414868
\"quoted key\" = \"#111111\"
bad.key = \"#222222\"
no equals sign here
background = \"#000000\"
background = \"#1a1b26\"
foreground = \"#a9b1d6\"\r
[table]
";
    let m = parse_colors(text);
    assert_eq!(m.get("mode").map(String::as_str), Some("dark"));
    assert_eq!(m.get("accent").map(String::as_str), Some("#7aa2f7"));
    assert_eq!(m.get("selection").map(String::as_str), Some("#292e42"));
    assert_eq!(m.get("muted").map(String::as_str), Some("#414868"));
    assert_eq!(m.get("quotedkey").map(String::as_str), Some("#111111"));
    assert_eq!(m.get("bad.key"), None);
    assert_eq!(
        m.get("background").map(String::as_str),
        Some("#1a1b26"),
        "later line wins"
    );
    assert_eq!(m.get("foreground").map(String::as_str), Some("#a9b1d6"));
    assert!(!m.keys().any(|k| k.starts_with('#') || k.contains("table")));
}
