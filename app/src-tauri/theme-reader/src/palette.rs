//! Roles, WCAG check, token mapping and the emitted palette (RESEARCH 7).

use std::collections::BTreeMap;
use std::fmt;
use std::path::Path;

use crate::input::{light_mode_exists, parse_colors, read_limited, ReadError};
use crate::locate::{COLORS_FILE, LIGHT_MODE_FILE, NAME_FILE};

/// Where the emitted look comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The theme passed every check; the token map is set.
    Omarchy,
    /// The app's own brand look; the token map is empty.
    Fallback,
}

impl Source {
    /// `omarchy` or `fallback`.
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Omarchy => "omarchy",
            Source::Fallback => "fallback",
        }
    }
}

impl fmt::Display for Source {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Colour scheme mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Dark,
    Light,
}

impl Mode {
    /// `dark` or `light`.
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Dark => "dark",
            Mode::Light => "light",
        }
    }

    fn parse(s: &str) -> Option<Mode> {
        match s {
            "dark" => Some(Mode::Dark),
            "light" => Some(Mode::Light),
            _ => None,
        }
    }
}

impl fmt::Display for Mode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Every key the token map can hold, in emitted order. `--t-wrong` and
/// `--t-wrong-bg` are never emitted: they stay paired on the brand layer.
pub const TOKEN_NAMES: [&str; 16] = [
    "--t-bg",
    "--t-surface",
    "--t-raised",
    "--t-inset",
    "--t-text",
    "--t-text-secondary",
    "--t-text-muted",
    "--t-border",
    "--t-border-strong",
    "--t-accent",
    "--t-accent-text",
    "--t-on-accent",
    "--t-focus",
    "--t-progress",
    "--t-selection-bg",
    "--t-selection-text",
];

/// Ordered map from `--t-*` names to lowercase `#rrggbb` values.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TokenMap(Vec<(&'static str, String)>);

impl TokenMap {
    /// The value for a `--t-*` name, if set.
    pub fn get(&self, name: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v.as_str())
    }
    /// Entries in emitted order.
    pub fn iter(&self) -> impl Iterator<Item = (&'static str, &str)> {
        self.0.iter().map(|(k, v)| (*k, v.as_str()))
    }
    pub fn len(&self) -> usize {
        self.0.len()
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// Why the result is `fallback`.
#[derive(Debug, Clone, PartialEq)]
pub enum FallbackReason {
    /// No theme directory is located and watched: neither the 4.x nor the
    /// 3.x current-theme directory exists, or the watch on it could not be
    /// set (then nothing is read).
    NoThemeDir,
    /// `theme/colors.toml` could not be read or was rejected.
    Unreadable(ReadError),
    /// No valid `background`, `bg` or `color0`.
    MissingBackground,
    /// No valid `foreground`, `fg` or `color7`.
    MissingForeground,
    /// No valid `accent`, `color4` or `blue`.
    MissingAccent,
    /// No muted candidate reaches 3:1 on the background.
    NoMuted,
    /// No selection fill has a text candidate reaching 4.5:1 on it.
    NoSelection,
    /// A contrast pair is under its floor.
    Contrast {
        pair: &'static str,
        ratio: f64,
        floor: f64,
    },
}

impl FallbackReason {
    /// True when the theme could not be read at all: no directory, or
    /// `colors.toml` missing, unreadable, not a regular file or not UTF-8. A
    /// live retry that still cannot read keeps the last good palette.
    ///
    /// A readable regular file over 64 KiB (`Unreadable(TooLarge)`) is a
    /// rejection, not unavailable: like a file that fails the check, its
    /// fallback result applies on the retry.
    pub fn is_unreadable(&self) -> bool {
        match self {
            FallbackReason::NoThemeDir => true,
            FallbackReason::Unreadable(e) => *e != ReadError::TooLarge,
            _ => false,
        }
    }
}

/// The checked result the reader emits.
#[derive(Debug, Clone, PartialEq)]
pub struct Palette {
    /// `omarchy` or `fallback`.
    pub source: Source,
    /// The theme's mode on `omarchy`; the supplied brand mode on `fallback`.
    pub mode: Mode,
    /// The validated theme name, or `-`. Log only, never sent to the web view.
    pub name: String,
    /// `--t-*` to `#rrggbb`; empty on `fallback`.
    pub tokens: TokenMap,
    /// Set on `fallback`; `None` on `omarchy`.
    pub reason: Option<FallbackReason>,
}

impl Palette {
    /// A brand-look result. `name` goes through [`validate_theme_name`].
    pub fn fallback(brand_mode: Mode, name: String, reason: FallbackReason) -> Palette {
        Palette {
            source: Source::Fallback,
            mode: brand_mode,
            name: validate_theme_name(&name),
            tokens: TokenMap::default(),
            reason: Some(reason),
        }
    }

    /// JSON for the web view: source, mode and tokens. The theme name is left
    /// out on purpose (it reaches the log only). Every value is a fixed word or
    /// a checked `#rrggbb`, so no escaping is needed.
    pub fn to_json(&self) -> String {
        let tokens: Vec<String> = self
            .tokens
            .iter()
            .map(|(k, v)| format!("\"{k}\":\"{v}\""))
            .collect();
        format!(
            "{{\"source\":\"{}\",\"mode\":\"{}\",\"tokens\":{{{}}}}}",
            self.source,
            self.mode,
            tokens.join(",")
        )
    }
}

/// The resolved Omarchy roles (RESEARCH 7.2). `None` means no candidate was
/// valid (or, for muted and selection, none reached its floor).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Roles {
    pub mode: Mode,
    pub background: Option<String>,
    pub surface: Option<String>,
    pub foreground: Option<String>,
    pub accent: Option<String>,
    pub muted: Option<String>,
    pub selection: Option<String>,
    pub selection_text: Option<String>,
    /// Resolved for completeness; never emitted (wrong and wrong-bg stay on
    /// the brand layer for beta).
    pub error: Option<String>,
}

const BACKGROUND_KEYS: &[&str] = &["background", "bg", "color0"];
const SURFACE_KEYS: &[&str] = &["lighter_background", "lighter_bg"];
const FOREGROUND_KEYS: &[&str] = &["foreground", "fg", "color7"];
const ACCENT_KEYS: &[&str] = &["accent", "color4", "blue"];
const MUTED_KEYS: &[&str] = &[
    "muted",
    "color8",
    "dark_foreground",
    "light_foreground",
    "foreground",
    "fg",
    "color7",
];
const SELECTION_FILL_KEYS: &[&str] = &["selection", "selection_background", "color8"];
const SELECTION_TEXT_KEYS: &[&str] = &[
    "selection_foreground",
    "foreground",
    "fg",
    "color7",
    "background",
    "bg",
    "color0",
];
const ERROR_KEYS: &[&str] = &["red", "color1"];

/// Floor for text pairs (foreground, selection text).
const TEXT_FLOOR: f64 = 4.5;
/// Floor for muted edges and the accent.
const EDGE_FLOOR: f64 = 3.0;

/// Parses a colour value: `#rrggbb`, or `#rrggbbaa` used as `#rrggbb`
/// (either case). Returns lowercase `#rrggbb`; anything else is `None`.
pub fn parse_hex(value: &str) -> Option<String> {
    let hex = value.strip_prefix('#')?;
    if !(hex.len() == 6 || hex.len() == 8) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{}", hex[..6].to_ascii_lowercase()))
}

fn rgb(hex: &str) -> [u8; 3] {
    let n = u32::from_str_radix(&hex[1..7], 16).unwrap_or(0);
    [(n >> 16) as u8, (n >> 8) as u8, n as u8]
}

/// WCAG 2.x relative luminance of a `#rrggbb` value (as `contrast.ts`).
pub fn luminance(hex: &str) -> f64 {
    let lin = |c: u8| {
        let s = c as f64 / 255.0;
        if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    };
    let [r, g, b] = rgb(hex);
    0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/// WCAG 2.x contrast ratio of two `#rrggbb` values, unrounded.
pub fn contrast(a: &str, b: &str) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    (la.max(lb) + 0.05) / (la.min(lb) + 0.05)
}

fn candidates<'a>(
    map: &'a BTreeMap<String, String>,
    keys: &'a [&'a str],
) -> impl Iterator<Item = String> + 'a {
    keys.iter()
        .filter_map(move |k| map.get(*k).and_then(|v| parse_hex(v)))
}

fn first(map: &BTreeMap<String, String>, keys: &[&str]) -> Option<String> {
    candidates(map, keys).next()
}

/// Resolves the roles from parsed `colors.toml` keys. `light_marker` is the
/// metadata-only result for `theme/light.mode`.
pub fn resolve(map: &BTreeMap<String, String>, light_marker: bool) -> Roles {
    let background = first(map, BACKGROUND_KEYS);
    let surface = first(map, SURFACE_KEYS).or_else(|| background.clone());
    let foreground = first(map, FOREGROUND_KEYS);
    let accent = first(map, ACCENT_KEYS);
    let error = first(map, ERROR_KEYS);

    // Mode: `mode`, `theme_type`, the light.mode file, background brightness.
    let mode = map
        .get("mode")
        .and_then(|v| Mode::parse(v))
        .or_else(|| map.get("theme_type").and_then(|v| Mode::parse(v)))
        .or(if light_marker {
            Some(Mode::Light)
        } else {
            None
        })
        .unwrap_or_else(|| match &background {
            Some(bg) => {
                let [r, g, b] = rgb(bg);
                if r as u32 + g as u32 + b as u32 > 382 {
                    Mode::Light
                } else {
                    Mode::Dark
                }
            }
            None => Mode::Dark,
        });

    // Muted: the first valid key that reaches 3:1 on the background.
    let muted = background
        .as_ref()
        .and_then(|bg| candidates(map, MUTED_KEYS).find(|m| contrast(m, bg) >= EDGE_FLOOR));

    // Selection: the first fill with a text candidate reaching 4.5:1 on it.
    let (selection, selection_text) = candidates(map, SELECTION_FILL_KEYS)
        .find_map(|fill| {
            candidates(map, SELECTION_TEXT_KEYS)
                .find(|t| contrast(t, &fill) >= TEXT_FLOOR)
                .map(|t| (fill, t))
        })
        .map_or((None, None), |(f, t)| (Some(f), Some(t)));

    Roles {
        mode,
        background,
        surface,
        foreground,
        accent,
        muted,
        selection,
        selection_text,
        error,
    }
}

impl Roles {
    /// The five contrast pairs: (name, ratio if both colours resolved, floor).
    pub fn checks(&self) -> Vec<(&'static str, Option<f64>, f64)> {
        let pair = |a: &Option<String>, b: &Option<String>| match (a, b) {
            (Some(a), Some(b)) => Some(contrast(a, b)),
            _ => None,
        };
        vec![
            (
                "foreground/background",
                pair(&self.foreground, &self.background),
                TEXT_FLOOR,
            ),
            (
                "foreground/surface",
                pair(&self.foreground, &self.surface),
                TEXT_FLOOR,
            ),
            (
                "muted/background",
                pair(&self.muted, &self.background),
                EDGE_FLOOR,
            ),
            (
                "accent/background",
                pair(&self.accent, &self.background),
                EDGE_FLOOR,
            ),
            (
                "selection-text/selection",
                pair(&self.selection_text, &self.selection),
                TEXT_FLOOR,
            ),
        ]
    }

    /// Runs the check (RESEARCH 7.3). `Ok` means source `omarchy`.
    pub fn check(&self) -> Result<(), FallbackReason> {
        if self.background.is_none() {
            return Err(FallbackReason::MissingBackground);
        }
        if self.foreground.is_none() {
            return Err(FallbackReason::MissingForeground);
        }
        if self.accent.is_none() {
            return Err(FallbackReason::MissingAccent);
        }
        for (pair, ratio, floor) in self.checks() {
            match ratio {
                Some(r) if r >= floor => {}
                Some(r) => {
                    return Err(FallbackReason::Contrast {
                        pair,
                        ratio: r,
                        floor,
                    })
                }
                None if pair.starts_with("muted") => return Err(FallbackReason::NoMuted),
                None => return Err(FallbackReason::NoSelection),
            }
        }
        Ok(())
    }

    /// Maps checked roles to the token map (RESEARCH 7.4). Call only after
    /// [`Roles::check`] passed; returns an empty map if a role is missing.
    pub fn tokens(&self) -> TokenMap {
        let (
            Some(bg),
            Some(surface),
            Some(fg),
            Some(accent),
            Some(muted),
            Some(sel),
            Some(sel_text),
        ) = (
            &self.background,
            &self.surface,
            &self.foreground,
            &self.accent,
            &self.muted,
            &self.selection,
            &self.selection_text,
        )
        else {
            return TokenMap::default();
        };
        let accent_text =
            if contrast(accent, bg) >= TEXT_FLOOR && contrast(accent, surface) >= TEXT_FLOOR {
                accent
            } else {
                fg
            };
        // on-accent: background or foreground, whichever is higher on the
        // accent (background on a tie), if it reaches 4.5:1; else black or
        // white, whichever is higher (black on a tie).
        let (c_bg, c_fg) = (contrast(bg, accent), contrast(fg, accent));
        let best = if c_bg >= c_fg {
            (bg.clone(), c_bg)
        } else {
            (fg.clone(), c_fg)
        };
        let on_accent = if best.1 >= TEXT_FLOOR {
            best.0
        } else if contrast("#000000", accent) >= contrast("#ffffff", accent) {
            "#000000".to_string()
        } else {
            "#ffffff".to_string()
        };
        let values: [&str; 16] = [
            bg,
            surface,
            surface,
            bg,
            fg,
            fg,
            fg,
            muted,
            muted,
            accent,
            accent_text,
            &on_accent,
            accent,
            accent,
            sel,
            sel_text,
        ];
        TokenMap(
            TOKEN_NAMES
                .iter()
                .zip(values.iter())
                .map(|(k, v)| (*k, v.to_string()))
                .collect(),
        )
    }
}

/// Validates the raw `theme.name` content for the log: removes at most one
/// trailing `\n` or `\r\n`, then accepts 1 to 64 characters from
/// `[A-Za-z0-9 ._-]`. Anything else (extra lines, invalid characters, empty,
/// too long) gives `-`.
pub fn validate_theme_name(raw: &str) -> String {
    let s = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(raw);
    let ok = (1..=64).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'.' | b'_' | b'-'));
    if ok {
        s.to_string()
    } else {
        "-".to_string()
    }
}

/// Builds the palette from parsed keys: resolve, check, map. `name` is the
/// raw `theme.name` content; it is kept only through [`validate_theme_name`].
pub fn palette_from_map(
    map: &BTreeMap<String, String>,
    light_marker: bool,
    name: String,
    brand_mode: Mode,
) -> Palette {
    let name = validate_theme_name(&name);
    let roles = resolve(map, light_marker);
    match roles.check() {
        Ok(()) => Palette {
            source: Source::Omarchy,
            mode: roles.mode,
            name,
            tokens: roles.tokens(),
            reason: None,
        },
        Err(reason) => Palette::fallback(brand_mode, name, reason),
    }
}

/// Reads and checks the theme in `dir` (the located current-theme directory).
///
/// Opens only `theme/colors.toml` and `theme.name`, through
/// [`read_limited`]; checks `theme/light.mode` by metadata only. `brand_mode`
/// is the app's resolved mode, used as the mode of a `fallback` result.
pub fn read_theme(dir: Option<&Path>, brand_mode: Mode) -> Palette {
    let Some(dir) = dir else {
        return Palette::fallback(brand_mode, "-".into(), FallbackReason::NoThemeDir);
    };
    let name = read_limited(&dir.join(NAME_FILE))
        .map(|raw| validate_theme_name(&raw))
        .unwrap_or_else(|_| "-".into());
    let text = match read_limited(&dir.join(COLORS_FILE)) {
        Ok(t) => t,
        Err(e) => return Palette::fallback(brand_mode, name, FallbackReason::Unreadable(e)),
    };
    let map = parse_colors(&text);
    let light_marker = light_mode_exists(&dir.join(LIGHT_MODE_FILE));
    palette_from_map(&map, light_marker, name, brand_mode)
}
