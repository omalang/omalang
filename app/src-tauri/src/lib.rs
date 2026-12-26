//! Omalang desktop shell.
//!
//! The optional Linux learning connection is separate from legacy web exports.

#[cfg(all(feature = "installed-connection", any(not(target_os = "linux"), feature = "proof", feature = "updater")))]
compile_error!("installed-connection requires Linux without proof or updater");

#[cfg(all(target_os = "linux", feature = "installed-connection"))]
mod installed;

pub mod resolve;
pub mod rules;
pub mod serve;

#[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
mod theme;

#[cfg(feature = "proof")]
pub mod proof;

use tauri::webview::NewWindowResponse;
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

/// The scheme of the page handler.
pub const SCHEME: &str = "polku";

/// The app's one origin. Stored data belongs to it, so it must never change
/// after a release. On Windows the webview maps the scheme to this address.
#[cfg(windows)]
pub const ORIGIN: &str = "https://polku.localhost";
#[cfg(not(windows))]
pub const ORIGIN: &str = "polku://localhost";

/// Switches for the Windows webview (ignored elsewhere). The first is Tauri's
/// own default, which naming any switch replaces. The rest stop the browser
/// engine's own background network use (component updates, reliability
/// reports): a local-only app should not make the machine talk to anyone.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
--disable-background-networking --disable-component-update --disable-domain-reliability";

/// True for an address of the app's own origin.
pub fn own_origin(url: &Url) -> bool {
    let Ok(own) = Url::parse(ORIGIN) else {
        return false;
    };
    url.scheme() == own.scheme() && url.host_str() == own.host_str() && url.port() == own.port()
}

#[cfg(target_os = "linux")]
use std::ffi::OsString;

#[cfg(target_os = "linux")]
const MEDIA_READY_SCRIPT: &str = r#"
if (window.top === window && location.protocol === "polku:" && location.host === "localhost") {
    Object.defineProperty(window, "__OMALANG_MEDIA_READY__", {value: true, writable: false, configurable: false, enumerable: false});
}"#;
#[cfg(target_os = "linux")]
const MEDIA_LIMITED_SCRIPT: &str = r#"
if (window.top === window && location.protocol === "polku:" && location.host === "localhost") {
    Object.defineProperty(window, "__OMALANG_MEDIA_READY__", {value: false, writable: false, configurable: false, enumerable: false});
}"#;

// Presentation only. Direct starts have no launcher check to rely on.
#[cfg(target_os = "linux")]
fn linux_media_init_script(identifier: &str, args: &[OsString]) -> Option<&'static str> {
    if !matches!(identifier, "com.omalang.app" | "com.omalang.app.proof") {
        return None;
    }
    Some(if args.len() == 2 && args[1] == "--linux-media-ready" {
        MEDIA_READY_SCRIPT
    } else {
        MEDIA_LIMITED_SCRIPT
    })
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(all(target_os = "linux", feature = "installed-connection"))]
    let builder = builder.invoke_handler(installed::invoke);
    builder
        .register_asynchronous_uri_scheme_protocol(SCHEME, |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(serve::respond(&app, &request));
            });
        })
        .setup(|app| {
            #[cfg(all(target_os = "linux", feature = "installed-connection"))]
            {
                let policy = app.config().app.security.csp.as_ref().map(ToString::to_string);
                if app.config().identifier != "com.omalang.app"
                    || !installed::policy_ok(policy.as_deref().unwrap_or_default())
                {
                    return Err("invalid installed shell".into());
                }
                app.manage(installed::Bridge::open(app.path().app_local_data_dir()?)?);
            }
            let shell = serve::Shell::new(app.handle());
            #[cfg(feature = "proof")]
            if let Some(proof) = &shell.proof {
                proof.note("shell", &shell.summary());
            }
            app.manage(shell);

            let start = Url::parse(&format!("{SCHEME}://localhost/"))?;
            let title = app.config().product_name.clone().unwrap_or_else(|| "Polku".into());
            let handle = app.handle().clone();
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::CustomProtocol(start))
                .title(title)
                .inner_size(1280.0, 860.0)
                .min_inner_size(360.0, 480.0)
                .use_https_scheme(true)
                .additional_browser_args(BROWSER_ARGS)
                .on_navigation(move |url| {
                    let allowed = own_origin(url);
                    #[cfg(all(target_os = "linux", feature = "installed-connection"))]
                    let allowed = allowed && installed::local(url);
                    #[cfg(feature = "proof")]
                    if !allowed {
                        proof::note_from(&handle, "navigation-denied", url.as_str());
                    }
                    let _ = &handle;
                    allowed
                })
                .on_new_window(|_url, _features| NewWindowResponse::Deny);
            #[cfg(all(target_os = "linux", feature = "installed-connection"))]
            let builder = builder.initialization_script(installed::MARKER);
            #[cfg(target_os = "linux")]
            let builder = match linux_media_init_script(
                &app.config().identifier,
                &std::env::args_os().collect::<Vec<_>>(),
            ) {
                Some(script) => builder.initialization_script(script),
                None => builder,
            };
            #[cfg(feature = "proof")]
            let builder = proof::attach(builder, app.handle());
            let _main = builder.build()?;
            #[cfg(all(target_os = "linux", feature = "installed-connection"))]
            app.state::<installed::Bridge>().watch_visibility(&_main.gtk_window()?);

            #[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
            theme::start(app, app.state::<serve::Shell>().theme.clone());
            #[cfg(feature = "proof")]
            proof::drive(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build the Polku shell")
        .run(|_app, _event| {
            let activate = matches!(
                _event,
                tauri::RunEvent::WindowEvent {
                    ref label,
                    event: tauri::WindowEvent::Focused(true),
                    ..
                } if label == "main"
            ) || matches!(_event, tauri::RunEvent::Resumed);
            if activate {
                if let Some(window) = _app.get_webview_window("main") {
                    let _ = window.eval("window.dispatchEvent(new Event('omalang:native-resume'))");
                }
            }
            #[cfg(all(target_os = "linux", feature = "omarchy-theme"))]
            if matches!(_event, tauri::RunEvent::Exit) {
                theme::stop(_app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn only_a_checked_omalang_launch_reports_ready() {
        use std::os::unix::ffi::OsStringExt;
        let ready = [OsString::from("omalang.bin"), "--linux-media-ready".into()];
        for id in ["com.omalang.app", "com.omalang.app.proof"] {
            let script = |args: &[OsString]| linux_media_init_script(id, args);
            assert_eq!(script(&ready), Some(MEDIA_READY_SCRIPT));
            assert_eq!(script(&[]), Some(MEDIA_LIMITED_SCRIPT));
            assert_eq!(script(&ready[..1]), Some(MEDIA_LIMITED_SCRIPT));
            let mut extra = ready.to_vec();
            extra.push("extra".into());
            assert_eq!(script(&extra), Some(MEDIA_LIMITED_SCRIPT));
            for arg in ["--linux-media-limited".into(), "other".into(), OsString::from_vec(vec![255])] {
                assert_eq!(script(&[ready[0].clone(), arg]), Some(MEDIA_LIMITED_SCRIPT));
            }
        }
        for id in ["app.polku.shell.fixture", "com.ykipolku.app", "com.ykipolku.app.proof"] {
            assert_eq!(linux_media_init_script(id, &ready), None);
        }
    }

    #[test]
    fn only_the_app_origin_is_its_own() {
        let own = |text: &str| own_origin(&Url::parse(text).unwrap());
        assert!(own(&format!("{ORIGIN}/")));
        assert!(own(&format!("{ORIGIN}/library/abc?x=1#y")));
        for other in [
            "https://example.org/",
            "http://polku.localhost/",
            "https://polku.localhost:8443/",
            "https://polku.localhost.example.org/",
            "https://tauri.localhost/",
            "http://ipc.localhost/",
            "tauri://localhost/",
            "file:///C:/Windows/win.ini",
            "data:text/html,x",
            "about:blank",
        ] {
            if cfg!(windows) {
                assert!(!own(other), "{other}");
            }
        }
    }
}
