/*
 * Contract of the desktop shell's source: what must stay true whatever the
 * web export holds. Run with `node --test src-tauri/contract.nodetest.mjs`
 * from app/. (Not named *.test.mjs: the app's vitest run must not pick it up.)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => readFileSync(path.join(here, relative), "utf8");
const json = (relative) => JSON.parse(read(relative));
const config = json("tauri.conf.json");
const manifest = read("Cargo.toml");
const linuxDependencies = `target.'cfg(target_os = "linux")'.dependencies`;
const sources = readdirSync(path.join(here, "src")).filter((name) => name.endsWith(".rs"));
const productSources = sources.filter((name) => name !== "proof.rs");

function section(name) {
  const lines = manifest.split("\n");
  const start = lines.findIndex((line) => line.trim() === `[${name}]`);
  assert.notEqual(start, -1, `missing [${name}]`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^\[.*\]$/.test(line.trim()));
  return rest.slice(0, end === -1 ? rest.length : end).filter((line) => line.trim() && !line.trim().startsWith("#"));
}

function directives(policy) {
  const map = new Map();
  for (const part of policy.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) map.set(name, values);
  }
  return map;
}

test("the shell and engine pin the same Rust toolchain channel", (t) => {
  const engineToolchain = "../../rust/rust-toolchain.toml";
  if (!existsSync(path.join(here, engineToolchain))) {
    t.skip('engine toolchain file is closed');
    return;
  }
  const channel = (file) => read(file).match(/^channel = "(\d+\.\d+\.\d+)"$/m)?.[1];
  const engineChannel = channel(engineToolchain);
  assert.ok(engineChannel, "the engine pins an exact channel");
  assert.equal(channel("rust-toolchain.toml"), engineChannel);
});

test("the pinned versions are exactly tauri 2.12.5, tauri-build 2.7.4 and the optional tauri-plugin-updater 2.14.1, with the optional Linux reader and connection", () => {
  assert.deepEqual(section("dependencies"), ['tauri = { version = "=2.12.5", features = [] }', 'tauri-plugin-updater = { version = "=2.14.1", optional = true }']);
  assert.deepEqual(section("build-dependencies"), ['tauri-build = { version = "=2.7.4", features = [] }']);
  assert.deepEqual(section(linuxDependencies), [
    'omarchy-theme-reader = { path = "theme-reader", optional = true }',
    'gtk = { version = "=0.18.2", default-features = false, optional = true }',
    'reqwest = { version = "=0.13.5", default-features = false, features = ["blocking", "rustls"], optional = true }',
    'ring = { version = "=0.17.14", optional = true }',
    'base64 = { version = "=0.23.1", optional = true }',
    'serde = { version = "=1.0.229", features = ["derive"], optional = true }',
    'serde_json = { version = "=1.0.154", optional = true }',
    'zeroize = { version = "=1.9.1", optional = true }',
  ]);
  assert.match(read("theme-reader/Cargo.toml"), /\n\[dependencies\]\s*$/);
});

test("the manifest has only the expected sections and features", () => {
  const names = manifest.split("\n").map((line) => line.trim()).filter((line) => /^\[.*\]$/.test(line));
  assert.deepEqual(names, ["[package]", "[lib]", "[[bin]]", "[build-dependencies]", "[dependencies]", `[${linuxDependencies}]`, "[features]"]);
  assert.deepEqual(section("features"), ['installed-connection = ["dep:gtk","dep:reqwest","dep:ring","dep:base64","dep:serde","dep:serde_json","dep:zeroize"]', 'custom-protocol = ["tauri/custom-protocol"]', "proof = []", 'omarchy-theme = ["dep:omarchy-theme-reader"]', 'updater = ["dep:tauri-plugin-updater"]']);
  assert.ok(section("package").includes("publish = false"));
  assert.deepEqual(manifest.split("\n").filter((line) => line.trimStart().startsWith("default")), [], "no default feature may be set");
});

test("the lock file names the shell and the pinned packages", () => {
  const lock = read("Cargo.lock");
  for (const block of ['name = "polku-shell"\nversion = "0.0.0"', 'name = "tauri"\nversion = "2.12.5"', 'name = "tauri-build"\nversion = "2.7.4"', 'name = "wry"\nversion = "0.57.2"', 'name = "tauri-plugin"\nversion = "2.7.2"', 'name = "tauri-plugin-updater"\nversion = "2.14.1"']) {
    assert.ok(lock.includes(block), `Cargo.lock must hold: ${block.replace("\n", " ")}`);
  }
  const pluginPackages = lock
    .split("\n")
    .filter((line) => line.startsWith('name = "'))
    .map((line) => line.slice('name = "'.length, -1))
    .filter((name) => name.startsWith("tauri-plugin"))
    .sort();
  assert.deepEqual(pluginPackages, ["tauri-plugin", "tauri-plugin-updater"], "the lock's plugin crates are tauri-plugin and tauri-plugin-updater only");
});

test("the build has no dev server, hooks, installer or plugin settings", () => {
  for (const key of ["devUrl", "beforeDevCommand", "beforeBuildCommand", "beforeBundleCommand"]) {
    assert.equal(config.build[key], undefined, `build.${key} must be absent`);
  }
  assert.equal(config.bundle.active, false);
  for (const key of ["targets", "windows", "macOS", "linux", "createUpdaterArtifacts", "resources", "externalBin"]) {
    assert.equal(config.bundle[key], undefined, `bundle.${key} must be absent`);
  }
  assert.equal(config.plugins, undefined);
});

test("the default export folder is the committed fixture, relative and inside src-tauri", () => {
  assert.equal(config.build.frontendDist, "fixture-dist");
  const dist = realpathSync(path.join(here, config.build.frontendDist));
  assert.ok(dist.startsWith(realpathSync(here) + path.sep));
  for (const name of ["index.html", "_redirects", "_headers"]) assert.ok(existsSync(path.join(dist, name)), name);
});

test("the fixture page says it is a fixture and holds no script, link or remote address", () => {
  const html = read("fixture-dist/index.html");
  assert.ok(html.includes("<h1>Polku shell FIXTURE - NOT RELEASE</h1>"));
  const lower = html.toLowerCase();
  for (const token of ["<script", "<link", "<style", "<img", "<iframe", "<form", "<a ", "javascript:", "http://", "https://"]) {
    assert.equal(lower.includes(token), false, `the fixture page must not contain ${token}`);
  }
  assert.equal(html.split("RELEASE").length - 1, html.split("NOT RELEASE").length - 1);
});

test("the icons are the approved web favicon and the Linux window icon", () => {
  assert.deepEqual(config.bundle.icon, ["../src/app/favicon.ico", "icons/icon.png"]);
  const icon = realpathSync(path.join(here, config.bundle.icon[0]));
  assert.equal(icon, path.join(realpathSync(path.join(here, "..")), "src", "app", "favicon.ico"));
  assert.ok(statSync(icon).isFile());
  assert.equal(readFileSync(icon).subarray(0, 4).toString("hex"), "00000100");

  const linuxIcon = realpathSync(path.join(here, config.bundle.icon[1]));
  assert.equal(linuxIcon, path.join(realpathSync(here), "icons", "icon.png"));
  assertRgbaWindowIcon(linuxIcon);
});

function assertRgbaWindowIcon(file) {
  const png = readFileSync(file);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert.equal(png.readUInt32BE(16), 512);
  assert.equal(png.readUInt32BE(20), 512);
  assert.equal(png[24], 8);
  assert.equal(png[25], 6);
}

function rustModules() {
  const files = readdirSync(path.join(here, "src"), { recursive: true }).filter((name) => name.endsWith(".rs"));
  for (const name of sources) assert.ok(files.includes(name));
  return files.map((name) => name.split(path.sep).join("/"));
}

test("only installed Linux can register the one local command, with no global or default grant", () => {
  assert.equal(config.app.withGlobalTauri, false);
  assert.deepEqual(config.app.security.capabilities, []);
  assert.equal(existsSync(path.join(here, "capabilities")), false);
  const permissions = readdirSync(path.join(here, "permissions")).sort();
  if (permissions.includes("autogenerated")) {
    assert.deepEqual(readdirSync(path.join(here, "permissions/autogenerated")), ["installed_call.toml"]);
    assert.equal(read("permissions/autogenerated/installed_call.toml"), `# Automatically generated - DO NOT EDIT!

[[permission]]
identifier = "allow-installed-call"
description = "Enables the installed_call command without any pre-configured scope."
commands.allow = ["installed_call"]

[[permission]]
identifier = "deny-installed-call"
description = "Denies the installed_call command without any pre-configured scope."
commands.deny = ["installed_call"]
`);
    permissions.shift();
  }
  assert.deepEqual(permissions, ["installed.toml"]);
  assert.equal(read("permissions/installed.toml"), `[[permission]]
identifier = "allow-learning-connection"
description = "Use the installed Omalang learning connection."
commands.allow = ["installed_call"]
`);
  for (const name of ["tauri.conf.json", "tauri.ykipolku.conf.json", "tauri.omalang.conf.json"]) {
    assert.equal(read(name).includes('"permissions"'), false, name);
    assert.equal(read(name).includes('"capabilities": ['.concat('"')), false, name);
  }
  for (const name of rustModules()) {
    const source = read(`src/${name}`);
    const registrations = source.match(/invoke_handler/g) ?? [];
    assert.equal(registrations.length, name === "lib.rs" ? 1 : 0);
    for (const forbidden of ["tauri::command", "#[command", "generate_handler", "add_capability", "register_plugin"]) {
      assert.equal(source.includes(forbidden), false, `${name} must not contain ${forbidden}`);
    }
  }
  // The one exception, and it is switched off: the updater plugin, registered
  // in lib.rs alone, on one line, under the off-by-default updater feature.
  for (const name of rustModules()) {
    if (name === "lib.rs") continue;
    assert.equal(read(`src/${name}`).includes(".plugin("), false, `${name} must not add a plugin`);
    assert.equal(read(`src/${name}`).includes("tauri_plugin_updater"), false, `${name} must not name the updater`);
  }
  const lib = read("src/lib.rs");
  const gate = '#[cfg(all(target_os = "linux", feature = "installed-connection"))]';
  for (const statement of ["mod installed;", "let builder = builder.invoke_handler(installed::invoke);",
    "let builder = builder.initialization_script(installed::MARKER);"]) {
    assert.ok(lib.split("\n").map((line) => line.trim()).join("\n").includes(gate + "\n" + statement));
  }
  const setup = lib.slice(lib.indexOf(".setup("), lib.indexOf("let shell ="));
  assert.ok(setup.includes(gate + "\n            {"));
  assert.ok(setup.includes('app.config().identifier != "com.omalang.app"'));
  assert.ok(setup.includes("app.manage(installed::Bridge::open(app.path().app_local_data_dir()?)?);"));
  assert.ok(lib.includes('any(not(target_os = "linux"), feature = "proof", feature = "updater")'));
  const bridge = read("src/installed.rs");
  assert.equal(bridge.split("message.command()").length - 1, 1);
  assert.match(bridge, /if call\.message\.command\(\)\s*!=\s*"installed_call"\s*\{\s*return false/);
  for (const required of ["ExecutionContext::Local", "web.url()", "web.window().label()", "web.label()", "window.top === window", "__OMALANG_INSTALLED_V1__"]) {
    assert.ok(bridge.includes(required), required);
  }
  assert.equal(lib.split(".plugin(").length - 1, 1, "the updater plugin is registered exactly once");
  const pluginLines = lib.split("\n").flatMap((line, index, lines) => (line.includes(".plugin(") || line.includes("tauri_plugin_updater") ? [{ line, above: lines[index - 1] ?? "" }] : []));
  assert.equal(pluginLines.length, 1, "the plugin and its crate sit on one line");
  assert.ok(pluginLines[0].line.includes(".plugin(") && pluginLines[0].line.includes("tauri_plugin_updater"), "that one line holds the plugin and its crate");
  assert.equal(pluginLines[0].above.trim(), '#[cfg(feature = "updater")]', "the plugin is compiled only with the off-by-default updater feature");
  const build = readFileSync(path.join(here, "../scripts/tauri/build-shell.mjs"), "utf8");
  assert.equal(build.includes("updater"), false, "no build the scripts make turns the updater feature on");
});

test("the windows are made in code: one window, own origin, no new windows, no outside navigation", () => {
  assert.deepEqual(config.app.windows, []);
  const lib = read("src/lib.rs");
  assert.equal(lib.split("WebviewWindowBuilder::new(").length - 1, 1, "exactly one window is built");
  for (const required of [".use_https_scheme(true)", ".on_navigation(", "own_origin(url)", "NewWindowResponse::Deny", 'pub const SCHEME: &str = "polku";', 'pub const ORIGIN: &str = "https://polku.localhost";']) {
    assert.ok(lib.includes(required), `lib.rs must contain ${required}`);
  }
  assert.equal(lib.includes("NewWindowResponse::Allow"), false);
});

test("the policy allows the app's own origin only", () => {
  const policy = config.app.security.csp;
  assert.equal(typeof policy, "string");
  const map = directives(policy);
  const none = ["object-src", "frame-src", "frame-ancestors"];
  for (const name of none) assert.deepEqual(map.get(name), ["'none'"], `${name} must be 'none'`);
  for (const name of ["default-src", "script-src", "style-src", "connect-src", "worker-src", "font-src", "media-src", "manifest-src", "base-uri", "form-action"]) {
    assert.deepEqual(map.get(name), ["'self'"], `${name} must be exactly 'self'`);
  }
  // The two additions that the real pages need: style
  // attributes in the page text, and data: images. Neither can run script or reach a host.
  assert.deepEqual(map.get("style-src-attr"), ["'unsafe-inline'"]);
  assert.deepEqual(map.get("img-src"), ["'self'", "data:"]);
  assert.equal(map.size, 15, "no directive beyond the reviewed list");
  for (const [name, values] of map) {
    for (const value of values) {
      assert.ok(!/^(https?:|wss?:|\*|ipc:|tauri:)/.test(value), `${name} must not name another host: ${value}`);
      assert.ok(!["'unsafe-eval'", "'unsafe-hashes'", "'strict-dynamic'"].includes(value), `${name} must not allow ${value}`);
      if (name !== "style-src-attr") assert.notEqual(value, "'unsafe-inline'", `${name} must not allow inline code`);
      if (name !== "img-src") assert.ok(!/^(data|blob|filesystem):$/.test(value), `${name} must not allow ${value}`);
    }
  }
  assert.equal(config.app.security.devCsp, undefined);
  assert.equal(config.app.security.dangerousDisableAssetCspModification, undefined, "inline start-up scripts are admitted by hash");
  assert.equal(config.app.security.assetProtocol, undefined);
});

test("the product overlays set approved names, identifiers and product window icons", () => {
  // The app identifier determines the data folder and must stay stable.
  for (const [file, name, identifier, binary] of [
    ["tauri.ykipolku.conf.json", "YKIPolku", "com.ykipolku.app", "ykipolku"],
    ["tauri.omalang.conf.json", "Omalang", "com.omalang.app", "omalang"],
  ]) {
    const overlay = json(file);
    assert.deepEqual(Object.keys(overlay).sort(), ["bundle", "identifier", "mainBinaryName", "productName"], file);
    assert.equal(overlay.productName, name);
    assert.equal(overlay.identifier, identifier);
    assert.equal(overlay.mainBinaryName, binary);
    assert.deepEqual(overlay.bundle, { icon: [config.bundle.icon[0], `icons/${binary}.png`] });
    assertRgbaWindowIcon(path.join(here, overlay.bundle.icon[1]));
  }
});

test("the installer settings are their own files: NSIS only, per user, unsigned, no updater yet", () => {
  // These files apply only to --installer builds.
  assert.deepEqual(readdirSync(path.join(here, "installer")).sort(), ["installer.conf.json", "omalang.conf.json", "omalang.ico", "ykipolku.conf.json", "ykipolku.ico"]);
  const shared = json("installer/installer.conf.json");
  assert.deepEqual(Object.keys(shared), ["bundle"]);
  assert.deepEqual(Object.keys(shared.bundle).sort(), ["active", "targets", "windows"]);
  assert.equal(shared.bundle.active, true);
  assert.deepEqual(shared.bundle.targets, ["nsis"], "one installer kind: NSIS, not MSI");
  assert.deepEqual(Object.keys(shared.bundle.windows).sort(), ["nsis", "webviewInstallMode"], "no signing setting: the installers are unsigned");
  assert.deepEqual(shared.bundle.windows.webviewInstallMode, { type: "embedBootstrapper" });
  assert.deepEqual(shared.bundle.windows.nsis, { installMode: "currentUser", languages: ["English", "Finnish"], displayLanguageSelector: false });
  for (const product of ["ykipolku", "omalang"]) {
    const own = json(`installer/${product}.conf.json`);
    assert.deepEqual(Object.keys(own).sort(), ["bundle", "version"], product);
    assert.match(own.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(Object.keys(own.bundle).sort(), ["icon", "publisher"], product);
    assert.deepEqual(own.bundle.icon, [`installer/${product}.ico`]);
    assert.equal(readFileSync(path.join(here, own.bundle.icon[0])).subarray(0, 4).toString("hex"), "00000100", "a Windows icon file");
  }
  const text = ["installer.conf.json", "ykipolku.conf.json", "omalang.conf.json"].map((name) => read(`installer/${name}`)).join("\n");
  for (const forbidden of ["createUpdaterArtifacts", "certificateThumbprint", "signCommand", "installerHooks", "template", "plugins", "capabilities", "permissions", "http://", "https://"]) {
    assert.equal(text.includes(forbidden), false, `the installer settings must not contain ${forbidden}`);
  }
  const build = readFileSync(path.join(here, "../scripts/tauri/build-shell.mjs"), "utf8");
  assert.ok(build.includes('if (installer && (!release || product === "fixture")) refuse("shell-arguments", "an installer requires a product release build");'), "an installer is made from a release build of a product only");
  assert.ok(build.includes('...(installer ? ["--bundles", "nsis"] : ["--no-bundle"])'), "a build packs nothing unless asked");
  assert.ok(build.includes('refuse("installer-tools-on-system-drive", "POLKU_TOOLS_PROFILE must be off the system drive");'), "the packing tools never land on the system drive");
  assert.ok(build.includes("...(installer ? { USERPROFILE: toolsProfile } : {})"), "the packing step runs under the named profile");
  assert.ok(build.includes("realToolsAfter !== realToolsBefore"), "and the build fails when tools landed in the real profile after all");
});

test("a proof build never carries a product's identity", () => {
  const build = readFileSync(path.join(here, "../scripts/tauri/build-shell.mjs"), "utf8");
  assert.ok(build.includes("overlay.identifier = `${overlay.identifier ?? base.identifier}.proof`;"), "the proof build adds .proof to the identifier");
  assert.ok(build.includes('if (release && proof) refuse("shell-arguments", "a proof build requires a debug build");'), "a proof build is a debug build; a release build never holds the proof code");
});

test("only installed transport uses reqwest, no other sockets, processes or evaluation", () => {
  const modules = rustModules().filter((name) => name !== "proof.rs");
  for (const name of productSources) assert.ok(modules.includes(name));
  assert.deepEqual(modules.filter((name) => read(`src/${name}`).includes("reqwest")), ["installed/transport.rs"]);
  const store = "installed/store.rs";
  assert.ok(modules.includes(store), "the credential invocation must be in the installed store");
  const invocation = `impl Pipe for System {
    fn run_creds(&self, op: OpKind, slot: usize) -> Result<Pipes> {
        let args: &[&str] = match (op, slot) {
            (OpKind::Seal, 0) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-0", "encrypt", "-", "-"],
            (OpKind::Seal, 1) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-1", "encrypt", "-", "-"],
            (OpKind::Open, 0) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-0", "--newline=no", "decrypt", "-", "-"],
            (OpKind::Open, 1) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-1", "--newline=no", "decrypt", "-", "-"],
            _ => return Err(locked()),
        };
        let mut child = std::process::Command::new("/usr/bin/systemd-creds")
            .args(args)
            .env_clear()
            .current_dir("/")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn().map_err(|_| locked())?;`;
  function mask(name, source) {
    const parts = source.split(invocation);
    assert.equal(parts.length - 1, name === store ? 1 : 0, `${name} credential invocation count`);
    return parts.join("");
  }
  function forbidProcess(source, name) {
    assert.doesNotMatch(source, /\bstd\s*(?:as\b|::\s*(?:\{[^;]*\b)?(?:r#)?process\b)/, name);
  }
  const masked = new Map(modules.map((name) => [name, mask(name, read(`src/${name}`))]));
  for (const fixture of [
    invocation + "\nuse std::process::Stdio;",
    invocation + "\nuse std::{process as child};",
    invocation + "\nuse std::process as child;",
    invocation.replace("--no-ask-password", "--ask-password"),
    invocation + "\n" + invocation,
  ]) assert.throws(() => forbidProcess(mask(store, fixture), store), assert.AssertionError);
  assert.throws(() => mask("installed.rs", invocation), assert.AssertionError);
  for (const name of modules) {
    const source = masked.get(name).split("#[cfg(test)]")[0];
    forbidProcess(source, name);
    for (const forbidden of ["std::process::Command", "Command::new", "TcpListener", "TcpStream", "UdpSocket", "std::net", "UnixStream", "UnixListener", "UnixDatagram", "socket2", "ureq", "hyper::", "unsafe "]) {
      assert.equal(source.includes(forbidden), false, `${name} must not contain ${forbidden}`);
    }
  }
  for (const name of modules) {
    const source = masked.get(name);
    if (name !== "theme.rs") {
      const expected = name === "lib.rs" ? ['.eval("window.dispatchEvent(new Event(\'omalang:native-resume\'))")'] : [];
      assert.deepEqual(source.match(/\.eval\(.*\)/g) ?? [], expected);
    }
    if (name.startsWith("installed")) forbidProcess(source, name);
    if (name.startsWith("installed")) assert.doesNotMatch(source, /env::var|Command::new|std::process|\.plugin\(|unsafe\s*\{/);
  }
  const transport = read("src/installed/transport.rs");
  for (const required of [".no_proxy()", ".https_only(true)", ".redirect(Policy::none())", "reqwest::retry::never()", 'option_env!("OMALANG_CONNECTION_ORIGIN")']) assert.ok(transport.includes(required));
  assert.doesNotMatch(transport, /danger_accept|cookie_store|connection_verbose|\.proxy\(/);
  const theme = read("src/theme.rs");
  assert.deepEqual(theme.match(/std::env::var(?:_os)?\("[^"]*"\)/g), ['std::env::var_os("HOME")']);
  assert.deepEqual(theme.match(/\.eval\([^)]*\)/g), [".eval(RELOAD_STYLESHEET)"]);
  assert.ok(theme.includes("Config::for_desktop(home)"));
  const serve = read("src/serve.rs");
  const settings = serve.split("std::env::var").length - 1;
  const guarded = serve.split('#[cfg(feature = "proof")]\n    if let Some(dir) = std::env::var_os("POLKU_CONTENT_DIR")').length - 1;
  assert.equal(settings, 1, "serve.rs reads one environment setting");
  assert.equal(guarded, 1, "and that one is compiled into proof builds only");
});

test("the proof code is compiled only with the proof feature", () => {
  const lib = read("src/lib.rs");
  assert.ok(lib.includes('#[cfg(feature = "proof")]\npub mod proof;'));
  const withoutGuards = lib.split("\n").filter((line, index, lines) => line.includes("proof::") && !lines[index - 1].includes('#[cfg(feature = "proof")]') && !lines[index - 2].includes('#[cfg(feature = "proof")]'));
  assert.deepEqual(withoutGuards, [], "every use of the proof module sits under the feature guard");
  const serve = read("src/serve.rs");
  for (const line of serve.split("\n").map((text, index, lines) => ({ text, before: lines.slice(Math.max(0, index - 3), index).join("\n") }))) {
    if (line.text.includes("crate::proof::") || line.text.includes("proof.log_request") || line.text.includes("proof.answer")) {
      assert.ok(line.before.includes('#[cfg(feature = "proof")]'), `unguarded proof use: ${line.text.trim()}`);
    }
  }
  assert.ok(read("src/proof.rs").startsWith("//! Proof build only"));
  for (const name of readdirSync(path.join(here, "proof"))) {
    assert.ok(read(`proof/${name}`).includes("Proof build only") || read(`proof/${name}`).includes("PROOF"), `${name} must say it is proof-only`);
  }
});

test("the handler serves no start-page fallback and confines content reads", () => {
  const whole = read("src/serve.rs");
  assert.equal(whole.split("#[cfg(test)]").length - 1, 1, "serve.rs keeps its tests in one block at the end, so the checks below see all handler code");
  const serve = whole.split("#[cfg(test)]")[0];
  assert.ok(serve.includes("shell.index.resolve(target)"), "pages resolve through the file index");
  assert.ok(serve.includes("content_file(root, relative)"), "content goes through the confinement check");
  assert.equal(serve.split("std::fs::File::open(").length - 1, 1, "one place opens a file from disk");
  assert.equal(serve.split("std::fs::read(").length - 1, 0, "no content answer reads a whole file it does not send");
  assert.equal(serve.split("std::fs::read_to_string(").length - 1, 0, "no whole-file string read in serve.rs");
  assert.equal(serve.includes("OpenOptions"), false, "no other way to open a file in serve.rs");
  const resolve = read("src/resolve.rs").split("#[cfg(test)]")[0];
  assert.ok(resolve.includes("std::fs::canonicalize(&path)"));
  assert.ok(resolve.includes("real.starts_with(root)"));
});

test("build.rs only invokes Tauri build with the optional installed command manifest", () => {
  const build = read("build.rs");
  assert.equal(build, `fn main() {
    #[cfg(not(feature = "installed-connection"))]
    tauri_build::build();

    #[cfg(feature = "installed-connection")]
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new()
            .commands(&["installed_call"])
            .permissions_path_pattern("permissions/installed.toml"),
    ))
    .expect("installed app manifest");
}
`);
  assert.equal(build.split("tauri_build::build()").length - 1, 1);
  for (const forbidden of ["println!", "std::process", "Command::new", "std::net", "std::env", "std::fs"]) {
    assert.equal(build.includes(forbidden), false, `build.rs must not contain ${forbidden}`);
  }
});

test("main.rs only starts the shell", () => {
  const main = read("src/main.rs");
  assert.ok(main.includes("polku_shell::run();"));
  assert.equal(main.split(";").length - 1, 1, "one statement");
});

test("this test reads local files only", () => {
  const source = read("contract.nodetest.mjs");
  const imports = source.split("\n").filter((line) => line.startsWith("import ")).map((line) => line.slice(line.indexOf(' from "') + 7, line.lastIndexOf('"')));
  assert.deepEqual(imports.sort(), ["node:assert/strict", "node:fs", "node:path", "node:test", "node:url"]);
  assert.equal(source.includes("import" + "("), false);
  assert.equal(source.includes("fetch" + "("), false);
});
