//! Resolve, check and map on synthetic themes: the 4.x and 3.x layouts, a
//! missing theme, invalid and malformed values, and the RESEARCH 7.5 cases.

mod common;

use std::fs;

use common::*;
use omarchy_theme_reader::*;

fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

fn assert_tokens(p: &Palette, expected: &[(&str, &str)]) {
    let got: Vec<(&str, &str)> = p.tokens.iter().collect();
    assert_eq!(got, expected.to_vec());
}

#[test]
fn valid_4x_theme_good_tokyo_night() {
    let home = TempHome::new("good4x");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, Some("tokyo-night"), false);
    let dir = locate_theme_dir(&home.path).unwrap();
    let p = read_theme(Some(&dir), Mode::Light);
    assert_eq!(p.source, Source::Omarchy);
    assert_eq!(p.mode, Mode::Dark);
    assert_eq!(p.name, "tokyo-night");
    assert_eq!(p.reason, None);
    // RESEARCH 7.4 worked example.
    assert_tokens(
        &p,
        &[
            ("--t-bg", "#1a1b26"),
            ("--t-surface", "#24283b"),
            ("--t-raised", "#24283b"),
            ("--t-inset", "#1a1b26"),
            ("--t-text", "#a9b1d6"),
            ("--t-text-secondary", "#a9b1d6"),
            ("--t-text-muted", "#a9b1d6"),
            ("--t-border", "#b4bee6"),
            ("--t-border-strong", "#b4bee6"),
            ("--t-accent", "#7aa2f7"),
            ("--t-accent-text", "#7aa2f7"),
            ("--t-on-accent", "#1a1b26"),
            ("--t-focus", "#7aa2f7"),
            ("--t-progress", "#7aa2f7"),
            ("--t-selection-bg", "#292e42"),
            ("--t-selection-text", "#a9b1d6"),
        ],
    );
    let map = parse_colors(TOKYO_4X);
    let roles = resolve(&map, false);
    assert_eq!(roles.error.as_deref(), Some("#f7768e"));
    assert_eq!(r2(contrast("#7aa2f7", "#1a1b26")), 6.79);
    assert_eq!(r2(contrast("#414868", "#1a1b26")), 1.91);
    assert_eq!(r2(contrast("#565f89", "#1a1b26")), 2.76);
    assert_eq!(r2(contrast("#a9b1d6", "#292e42")), 6.36);
}

#[test]
fn valid_3x_theme_tokyo_night() {
    let home = TempHome::new("good3x");
    let cur = home.current_3x();
    write_theme(&cur, TOKYO_3X, Some("tokyo-night"), false);
    let dir = locate_theme_dir(&home.path).unwrap();
    assert!(dir.ends_with(STATE_DIR_3X));
    let p = read_theme(Some(&dir), Mode::Dark);
    assert_eq!(p.source, Source::Omarchy);
    assert_eq!(p.mode, Mode::Dark);
    // No lighter_background: surface is the background (color0 is not used).
    // Muted: color8 #444b6a is 2.00:1, so the chain reaches foreground.
    // Selection: selection_background #7aa2f7; the first text reaching 4.5:1
    // on it is background #1a1b26.
    assert_eq!(p.tokens.get("--t-surface"), Some("#1a1b26"));
    assert_eq!(p.tokens.get("--t-border"), Some("#a9b1d6"));
    assert_eq!(p.tokens.get("--t-selection-bg"), Some("#7aa2f7"));
    assert_eq!(p.tokens.get("--t-selection-text"), Some("#1a1b26"));
    assert_eq!(p.tokens.get("--t-accent-text"), Some("#7aa2f7"));
    assert_eq!(p.tokens.get("--t-on-accent"), Some("#1a1b26"));
}

#[test]
fn missing_theme_gives_fallback_look() {
    // No theme directory at all.
    let home = TempHome::new("nodir");
    let dir = locate_theme_dir(&home.path);
    assert_eq!(dir, None);
    let p = read_theme(dir.as_deref(), Mode::Dark);
    assert_eq!(p.source, Source::Fallback);
    assert_eq!(p.mode, Mode::Dark);
    assert_eq!(p.name, "-");
    assert!(p.tokens.is_empty());
    assert_eq!(p.reason, Some(FallbackReason::NoThemeDir));
    assert_eq!(
        p.to_json(),
        "{\"source\":\"fallback\",\"mode\":\"dark\",\"tokens\":{}}"
    );

    // The directory exists but colors.toml is missing.
    let cur = home.current_4x();
    fs::write(cur.join("theme.name"), "gone\n").unwrap();
    let p = read_theme(Some(&cur), Mode::Light);
    assert_eq!(p.source, Source::Fallback);
    assert_eq!(p.mode, Mode::Light, "fallback carries the brand mode");
    assert_eq!(p.name, "gone");
    assert!(p.tokens.is_empty());
    assert!(matches!(
        p.reason,
        Some(FallbackReason::Unreadable(ReadError::Io(
            std::io::ErrorKind::NotFound
        )))
    ));
}

#[test]
fn invalid_values_give_fallback() {
    let home = TempHome::new("invalid");
    let cur = home.current_4x();
    write_theme(&cur, INVALID, Some("invalid"), false);
    let p = read_theme(Some(&cur), Mode::Dark);
    assert_eq!(p.source, Source::Fallback);
    assert_eq!(p.reason, Some(FallbackReason::MissingBackground));
    assert!(p.tokens.is_empty());
    for bad in [
        "rgb(1,2,3)",
        "0xff1a1b26",
        "#7aa2f",
        "#zzzzzz",
        "a9b1d6",
        "#24283b0",
        "",
        "#1a1b26 ",
    ] {
        assert_eq!(parse_hex(bad), None, "{bad:?} must be rejected");
    }
    assert_eq!(parse_hex("#7AA2F7"), Some("#7aa2f7".into()));
    assert_eq!(parse_hex("#7aa2f7cc"), Some("#7aa2f7".into()));
}

#[test]
fn malformed_value_falls_back_per_token() {
    // Each malformed value counts as missing, and the next key of that role's
    // chain is used. The theme still passes: no brand value is mixed in.
    let colors = "\
background = \"rgb(26, 27, 38)\"
bg = \"#1a1b26\"
lighter_background = \"#24283\"
foreground = \"0xffa9b1d6\"
fg = \"#A9B1D6\"
accent = \"#7aa2f7zz\"
color4 = \"#7aa2f7\"
muted = \"not-a-colour\"
light_foreground = \"#b4bee6\"
selection = \"#29\"
selection_background = \"#292e42\"
mode = \"twilight\"
";
    let home = TempHome::new("pertoken");
    let cur = home.current_4x();
    write_theme(&cur, colors, Some("per-token"), false);
    let p = read_theme(Some(&cur), Mode::Light);
    assert_eq!(p.source, Source::Omarchy);
    assert_eq!(
        p.mode,
        Mode::Dark,
        "invalid mode is ignored; brightness decides"
    );
    assert_eq!(p.tokens.get("--t-bg"), Some("#1a1b26"));
    assert_eq!(
        p.tokens.get("--t-surface"),
        Some("#1a1b26"),
        "surface falls back to background"
    );
    assert_eq!(p.tokens.get("--t-text"), Some("#a9b1d6"));
    assert_eq!(p.tokens.get("--t-accent"), Some("#7aa2f7"));
    assert_eq!(p.tokens.get("--t-border"), Some("#b4bee6"));
    assert_eq!(p.tokens.get("--t-selection-bg"), Some("#292e42"));

    // A malformed value with no valid key left in its chain is a failed role:
    // the whole result is fallback, never a mix.
    let home2 = TempHome::new("pertoken2");
    let cur2 = home2.current_4x();
    write_theme(
        &cur2,
        &colors.replace("color4 = \"#7aa2f7\"\n", ""),
        None,
        false,
    );
    let p2 = read_theme(Some(&cur2), Mode::Dark);
    assert_eq!(p2.source, Source::Fallback);
    assert_eq!(p2.reason, Some(FallbackReason::MissingAccent));
    assert!(p2.tokens.is_empty());
}

#[test]
fn low_contrast_gives_fallback() {
    let map = parse_colors(LOW_CONTRAST);
    let roles = resolve(&map, false);
    let ratios: Vec<(&str, Option<f64>)> = roles
        .checks()
        .into_iter()
        .map(|(n, r, _)| (n, r.map(r2)))
        .collect();
    assert_eq!(
        ratios,
        vec![
            ("foreground/background", Some(1.0)),
            ("foreground/surface", Some(1.0)),
            ("muted/background", Some(5.74)),
            ("accent/background", Some(6.29)),
            ("selection-text/selection", Some(10.85)),
        ]
    );
    let home = TempHome::new("low");
    let cur = home.current_4x();
    write_theme(&cur, LOW_CONTRAST, Some("low"), false);
    let p = read_theme(Some(&cur), Mode::Dark);
    assert_eq!(p.source, Source::Fallback);
    assert!(matches!(
        p.reason,
        Some(FallbackReason::Contrast {
            pair: "foreground/background",
            ..
        })
    ));
    assert!(p.tokens.is_empty());
}

#[test]
fn marker_light_mode_from_marker_or_brightness() {
    let home = TempHome::new("marker");
    let cur = home.current_3x();

    write_theme(&cur, MARKER_LIGHT, Some("marker-light"), true);
    let with = read_theme(Some(&cur), Mode::Dark);
    assert_eq!(with.source, Source::Omarchy);
    assert_eq!(with.mode, Mode::Light);

    fs::remove_file(cur.join("theme/light.mode")).unwrap();
    let without = read_theme(Some(&cur), Mode::Light);
    assert_eq!(without.source, Source::Omarchy);
    assert_eq!(without.mode, Mode::Dark, "brightness sum 192 is under 382");

    // Same tokens in both runs: RESEARCH 7.5 ratios.
    assert_eq!(with.tokens, without.tokens);
    let roles = resolve(&parse_colors(MARKER_LIGHT), true);
    let ratios: Vec<Option<f64>> = roles
        .checks()
        .into_iter()
        .map(|(_, r, _)| r.map(r2))
        .collect();
    assert_eq!(
        ratios,
        vec![
            Some(10.37),
            Some(10.37),
            Some(10.37),
            Some(4.12),
            Some(13.43)
        ]
    );
    assert_eq!(
        with.tokens.get("--t-border"),
        Some("#ffffff"),
        "muted chain reaches foreground"
    );
    assert_eq!(
        with.tokens.get("--t-accent-text"),
        Some("#ffffff"),
        "accent under 4.5:1 uses foreground"
    );
    assert_eq!(
        with.tokens.get("--t-on-accent"),
        Some("#000000"),
        "neither bg nor fg reaches 4.5:1"
    );
    assert_eq!(with.tokens.get("--t-selection-text"), Some("#ffffff"));
}

#[test]
fn mode_key_order() {
    let base = "background = \"#ffffff\"\nforeground = \"#111111\"\naccent = \"#1a5fb4\"\nselection = \"#c0d8f0\"\n";
    let m =
        |extra: &str, marker: bool| resolve(&parse_colors(&format!("{base}{extra}")), marker).mode;
    assert_eq!(m("", false), Mode::Light, "bright background");
    assert_eq!(
        m("mode = \"dark\"\n", true),
        Mode::Dark,
        "mode key wins over the marker"
    );
    assert_eq!(
        m("theme_type = \"dark\"\n", true),
        Mode::Dark,
        "theme_type before the marker"
    );
    assert_eq!(
        m("mode = \"bogus\"\ntheme_type = \"dark\"\n", false),
        Mode::Dark
    );
}

#[test]
fn light_theme_is_lowercased_and_light() {
    let home = TempHome::new("light");
    let cur = home.current_4x();
    write_theme(&cur, LIGHT, Some("flexoki-light"), false);
    let p = read_theme(Some(&cur), Mode::Dark);
    assert_eq!(p.source, Source::Omarchy);
    assert_eq!(p.mode, Mode::Light);
    assert_eq!(p.tokens.get("--t-bg"), Some("#fffcf0"));
    for (_, v) in p.tokens.iter() {
        assert_eq!(
            parse_hex(v).as_deref(),
            Some(v),
            "every value is lowercase #rrggbb"
        );
    }
}

#[test]
fn light_then_invalid_emits_fallback_with_brand_mode() {
    // The emitted value level of the BRIEF check: the stored brand mode is
    // dark, a valid light theme is followed by an invalid one.
    let home = TempHome::new("light-invalid");
    let cur = home.current_4x();
    write_theme(&cur, LIGHT, Some("flexoki-light"), false);
    let first = read_theme(Some(&cur), Mode::Dark);
    assert_eq!((first.source, first.mode), (Source::Omarchy, Mode::Light));
    write_theme(&cur, INVALID, Some("broken"), false);
    let second = read_theme(Some(&cur), Mode::Dark);
    assert_eq!((second.source, second.mode), (Source::Fallback, Mode::Dark));
    assert!(second.tokens.is_empty());
    assert_eq!(
        second.to_json(),
        "{\"source\":\"fallback\",\"mode\":\"dark\",\"tokens\":{}}"
    );
}

#[test]
fn wrong_tokens_are_never_emitted() {
    let p = palette_from_map(&parse_colors(TOKYO_4X), false, "x".into(), Mode::Dark);
    assert_eq!(p.tokens.len(), TOKEN_NAMES.len());
    assert!(p
        .tokens
        .iter()
        .all(|(k, _)| k != "--t-wrong" && k != "--t-wrong-bg"));
    assert!(!p.to_json().contains("wrong"));
    assert!(!TOKEN_NAMES.contains(&"--t-wrong"));
}

#[test]
fn json_payload_has_no_theme_name() {
    let p = palette_from_map(
        &parse_colors(TOKYO_4X),
        false,
        "tokyo-night".into(),
        Mode::Dark,
    );
    let j = p.to_json();
    assert!(j.starts_with(
        "{\"source\":\"omarchy\",\"mode\":\"dark\",\"tokens\":{\"--t-bg\":\"#1a1b26\","
    ));
    assert!(!j.contains("tokyo"));
}

#[test]
fn theme_name_validation_and_log_line() {
    assert_eq!(validate_theme_name("tokyo-night\n"), "tokyo-night");
    assert_eq!(validate_theme_name("tokyo-night\r\n"), "tokyo-night");
    assert_eq!(validate_theme_name("Flexoki Light"), "Flexoki Light");
    assert_eq!(validate_theme_name("a.b_c-d 9"), "a.b_c-d 9");
    assert_eq!(validate_theme_name(&"x".repeat(64)), "x".repeat(64));
    for bad in [
        "tokyo\nnight\n",
        "tokyo-night\n\n",
        "tokyo-night\n\r\n",
        "",
        "\n",
        "bad/name",
        "caf\u{e9}",
        "semi;colon",
        "tab\tname",
        &"x".repeat(65),
    ] {
        assert_eq!(validate_theme_name(bad), "-", "{bad:?}");
    }
    assert_eq!(
        format_log_line("tokyo-night", Source::Omarchy, 1764950400123),
        "omarchy-theme applied tokyo-night omarchy 1764950400123"
    );
}

#[test]
fn multiline_or_bad_theme_name_logs_dash() {
    let home = TempHome::new("multiline");
    let cur = home.current_4x();
    write_theme(&cur, TOKYO_4X, None, false);
    fs::write(cur.join("theme.name"), "tokyo-night\nsecond line\n").unwrap();
    let p = read_theme(Some(&cur), Mode::Dark);
    assert_eq!(p.name, "-");
    assert_eq!(
        p.source,
        Source::Omarchy,
        "the name never changes the source"
    );
    assert_eq!(
        format_log_line(&p.name, p.source, 1),
        "omarchy-theme applied - omarchy 1"
    );

    fs::write(cur.join("theme.name"), "bad$name\n").unwrap();
    assert_eq!(read_theme(Some(&cur), Mode::Dark).name, "-");
    fs::remove_file(cur.join("theme.name")).unwrap();
    assert_eq!(read_theme(Some(&cur), Mode::Dark).name, "-");
}

// ------------------------------------------------------- WCAG floor boundaries

/// A palette on a black background with every pair far above its floor,
/// plus `extra` lines (a later line for the same key wins).
fn on_black(extra: &str) -> Palette {
    let base = "background = \"#000000\"\nforeground = \"#ffffff\"\naccent = \"#ffffff\"\nmuted = \"#ffffff\"\nselection = \"#ffffff\"\nselection_foreground = \"#000000\"\n";
    palette_from_map(
        &parse_colors(&format!("{base}{extra}")),
        false,
        "b".into(),
        Mode::Dark,
    )
}

fn in_range(a: &str, b: &str, lo: f64, hi: f64) {
    let r = contrast(a, b);
    assert!(lo <= r && r < hi, "{a} on {b} is {r}, not in [{lo}, {hi})");
}

fn contrast_failure(p: &Palette) -> Option<&'static str> {
    match p.reason {
        Some(FallbackReason::Contrast { pair, .. }) => Some(pair),
        _ => None,
    }
}

#[test]
fn text_floor_is_exactly_4_5() {
    // foreground on background: 4.56 passes, 4.49 fails.
    in_range("#757575", "#000000", 4.5, 4.6);
    in_range("#747474", "#000000", 4.4, 4.5);
    let p = on_black("foreground = \"#757575\"\n");
    assert_eq!(p.source, Source::Omarchy, "{:?}", p.reason);
    let p = on_black("foreground = \"#747474\"\n");
    assert_eq!(contrast_failure(&p), Some("foreground/background"));

    // foreground on surface: 4.54 passes, 4.48 fails.
    in_range("#ffffff", "#767676", 4.5, 4.6);
    in_range("#ffffff", "#777777", 4.4, 4.5);
    let p = on_black("lighter_background = \"#767676\"\n");
    assert_eq!(p.source, Source::Omarchy, "{:?}", p.reason);
    let p = on_black("lighter_background = \"#777777\"\n");
    assert_eq!(contrast_failure(&p), Some("foreground/surface"));

    // selection text: 4.56 is chosen, 4.49 is skipped for the next candidate
    // (foreground).
    let p = on_black("selection = \"#000000\"\nselection_foreground = \"#757575\"\n");
    assert_eq!(p.source, Source::Omarchy, "{:?}", p.reason);
    assert_eq!(p.tokens.get("--t-selection-text"), Some("#757575"));
    let p = on_black("selection = \"#000000\"\nselection_foreground = \"#747474\"\n");
    assert_eq!(p.tokens.get("--t-selection-text"), Some("#ffffff"));
}

#[test]
fn edge_floor_is_exactly_3_0() {
    // accent on background: 3.04 passes, 2.998 fails.
    in_range("#5a5a5a", "#000000", 3.0, 3.1);
    in_range("#595959", "#000000", 2.9, 3.0);
    let p = on_black("accent = \"#5a5a5a\"\n");
    assert_eq!(p.source, Source::Omarchy, "{:?}", p.reason);
    assert_eq!(p.tokens.get("--t-accent"), Some("#5a5a5a"));
    let p = on_black("accent = \"#595959\"\n");
    assert_eq!(contrast_failure(&p), Some("accent/background"));

    // muted on background: 3.04 is chosen, 2.998 is skipped for the next
    // candidate (foreground).
    let p = on_black("muted = \"#5a5a5a\"\n");
    assert_eq!(p.source, Source::Omarchy, "{:?}", p.reason);
    assert_eq!(p.tokens.get("--t-border"), Some("#5a5a5a"));
    let p = on_black("muted = \"#595959\"\n");
    assert_eq!(p.tokens.get("--t-border"), Some("#ffffff"));
}

// --------------------------------------------------- oversized file, log name

#[test]
fn oversized_colors_file_is_a_rejection_not_unreadable() {
    let home = TempHome::new("oversized-read");
    let cur = home.current_4x();
    let big = oversized(TOKYO_4X);
    assert_eq!(big.len() as u64, MAX_FILE_BYTES + 1024);
    write_theme(&cur, &big, Some("big"), false);
    let p = read_theme(Some(&cur), Mode::Dark);
    assert_eq!(p.source, Source::Fallback);
    let reason = p.reason.expect("a fallback reason");
    assert_eq!(reason, FallbackReason::Unreadable(ReadError::TooLarge));
    assert!(!reason.is_unreadable(), "over 64 KiB is a rejection");

    // Missing, unreadable, non-regular and non-UTF-8 still keep the last good
    // palette on a retry; a failed check does not.
    for r in [
        FallbackReason::NoThemeDir,
        FallbackReason::Unreadable(ReadError::Io(std::io::ErrorKind::NotFound)),
        FallbackReason::Unreadable(ReadError::Io(std::io::ErrorKind::PermissionDenied)),
        FallbackReason::Unreadable(ReadError::NotRegular),
        FallbackReason::Unreadable(ReadError::NotUtf8),
    ] {
        assert!(r.is_unreadable(), "{r:?}");
    }
    for r in [
        FallbackReason::MissingBackground,
        FallbackReason::NoMuted,
        FallbackReason::NoSelection,
    ] {
        assert!(!r.is_unreadable(), "{r:?}");
    }
}

#[test]
fn log_formatter_validates_the_name() {
    let line = |n: &str| format_log_line(n, Source::Omarchy, 7);
    let dash = "omarchy-theme applied - omarchy 7";
    assert_eq!(
        line("tokyo-night"),
        "omarchy-theme applied tokyo-night omarchy 7"
    );
    assert_eq!(
        line("tokyo-night\n"),
        "omarchy-theme applied tokyo-night omarchy 7"
    );
    assert_eq!(
        line("tokyo-night\r\n"),
        "omarchy-theme applied tokyo-night omarchy 7"
    );
    assert_eq!(line("x"), "omarchy-theme applied x omarchy 7");
    let max = "y".repeat(64);
    assert_eq!(line(&max), format!("omarchy-theme applied {max} omarchy 7"));
    for bad in [
        "y".repeat(65),
        "tokyo-night\r\n\r\n".into(),
        "tokyo-night\nomarchy-theme applied fake omarchy 1\n".into(),
        "two\nlines".into(),
        "cr\ronly".into(),
        "bell\u{7}".into(),
        "esc\u{1b}[31m".into(),
        "nul\0".into(),
        "del\u{7f}".into(),
        String::new(),
    ] {
        assert_eq!(line(&bad), dash, "{bad:?}");
    }
    assert_eq!(
        format_log_line("tokyo-night\r\n", Source::Fallback, 1),
        "omarchy-theme applied tokyo-night fallback 1"
    );

    // palette_from_map and Palette::fallback keep the name only through the
    // same rule.
    let map = parse_colors(TOKYO_4X);
    let p = palette_from_map(&map, false, "tokyo-night\r\n".into(), Mode::Dark);
    assert_eq!(p.name, "tokyo-night");
    let p = palette_from_map(&map, false, "tokyo\nnight\n".into(), Mode::Dark);
    assert_eq!(p.name, "-");
    let p = palette_from_map(&map, false, "y".repeat(65), Mode::Dark);
    assert_eq!(p.name, "-");
    let p = Palette::fallback(Mode::Dark, "esc\u{1b}".into(), FallbackReason::NoThemeDir);
    assert_eq!(p.name, "-");
}
