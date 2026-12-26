use std::fmt::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

use omarchy_theme_reader::{spawn, Config, Emission, Handle, InotifyWatcher};
use tauri::{Manager, Runtime};

const RELOAD_STYLESHEET: &str = r#"
(() => {
    const link = document.querySelector('link#polku-system-theme');
    if (link) link.href = '/__desktop/theme.css?reload=' + Date.now();
})();
"#;

#[derive(Clone, Default)]
pub(crate) struct Stylesheet(Arc<RwLock<Vec<u8>>>);

impl Stylesheet {
    fn apply(&self, emission: &Emission) {
        let mut css = String::new();
        if !emission.palette.tokens.is_empty() {
            // The ID in the selector gives these roles precedence over each
            // product palette, including palettes selected after this link loads.
            css.push_str(":root:has(> head > #polku-system-theme) {\n");
            for (name, value) in emission.palette.tokens.iter() {
                let _ = writeln!(css, "  {name}: {value};");
            }
            css.push_str("}\n");
        }
        *self.0.write().expect("theme stylesheet lock poisoned") = css.into_bytes();
    }

    pub(crate) fn css(&self) -> Vec<u8> {
        self.0.read().expect("theme stylesheet lock poisoned").clone()
    }
}

pub(crate) fn start<R: Runtime>(app: &tauri::App<R>, stylesheet: Stylesheet) {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from).filter(|home| home.is_absolute()) else {
        return;
    };
    let handle = app.handle().clone();
    let reader = InotifyWatcher::new().and_then(|watcher| {
        spawn(Config::for_desktop(home), Box::new(watcher), move |emission| {
            stylesheet.apply(emission);
            if let Some(reason) = &emission.palette.reason {
                eprintln!("omarchy-theme fallback seq={}: {reason:?}", emission.seq);
            } else {
                eprintln!("omarchy-theme applied seq={}", emission.seq);
            }
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.eval(RELOAD_STYLESHEET);
            }
        })
    });
    match reader {
        Ok(reader) => {
            app.manage(Mutex::new(Some(reader)));
        }
        Err(error) => eprintln!("omarchy-theme fallback: {error}"),
    }
}

pub(crate) fn stop<R: Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(reader) = app.try_state::<Mutex<Option<Handle>>>() {
        let reader = reader.lock().expect("theme reader lock poisoned").take();
        drop(reader);
    }
}
