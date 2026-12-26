# Omalang desktop shell

The shell wraps a static web export in one desktop window. This repository includes a fixture page for building and testing the unsigned shell. Course exports and desktop proof runs require records that are absent here.

## What the shell does

- **It answers every page request itself.** The window loads `https://polku.localhost/` (scheme `polku`; on Linux and macOS the origin is `polku://localhost`). The handler itself fetches nothing from another machine; what the whole app does on the network is a matter for the proof below, within its limits.
- **App files are compiled into the program**: pages, scripts, styles, fonts. They are the export without its `content` folder.
- **`/content/**` is read from a folder**: `content` in the app's resource folder, else `content` beside the program. Reads are confined to that folder.
- **The host rules are the export's own.** The handler reads `_redirects` and `_headers` from the export, the files that the Cloudflare Pages build writes from `app/hosting-rules.mjs`. So the desktop host and the Cloudflare host read one table. An unknown path is "not found"; it never falls back to the start page.
- **An exported file wins over a rewrite.** A redirect rule always applies. A rewrite rule (status 200, such as `/pathways/* /pathways/__shell`) applies only to an address that has no exported file of its own. Otherwise the family rule would swallow the real page `/pathways/browse` and every exported file below the family's folder. Cloudflare's documentation says its rules are followed "regardless of whether or not an asset matches", so the hosted site may differ here until the web app's rule table is narrowed.
- **Ordinary builds have no commands or permission grants.** The Linux learning connection below is optional. No build exposes a global Tauri object. The only plugin is the updater, compiled only with the off-by-default `updater` Cargo feature that no build script turns on. The window cannot open another window or leave its origin.
  Leave the updater disabled. The repository has no signing key or update endpoint.
- **Every answer carries the policy header** (`app.security.csp` in `tauri.conf.json`): the app's own origin only. Tauri adds the hashes of each page's inline start-up scripts at build time. Script files carry the policy too, because a worker takes its policy from its own script.

**The origin is permanent.** Stored data (progress, settings) belongs to the origin and to the app identifier. Changing `SCHEME`, `ORIGIN` or `use_https_scheme` in `src/lib.rs`, or a product identifier in the Tauri configuration, cuts existing installs off from their data.

## Installed Omalang learning connection on Linux

Only the `installed-connection` feature on Linux with identifier `com.omalang.app` enables this path. Proof and updater builds are incompatible. Packaging grants only `allow-learning-connection` to local main. Tauri generates command permission definitions at build time. Never grant those generated permissions. The bridge checks Tauri's local authorization and the main window, webview and current origin on every invocation of `installed_call`. Only the top frame receives the immutable `__OMALANG_INSTALLED_V1__` marker. The packaged policy must keep frames disabled and use exactly `connect-src 'self' ipc:`. Verify WebKitGTK status invocation and zero CSP violations in an isolated profile before release. HTTP IPC blocks release.

The installed export contains no hosted credentials or account endpoint. Keep the legacy website export settings below out of these builds. Packaging supplies the validated compile-time `OMALANG_CONNECTION_ORIGIN`. The worker posts only to the installed function at that HTTPS origin. A local fixture build stays on its disposable profile. A missing or unrecognized origin disables communication.

The process locks `installed/installed.lock` within the stable app-local data directory before opening the window. `installed/installed-v1.json` holds only versioned public recovery metadata. No exclusion means no persistent mutations. An existing owner stays locked. A fresh owner uses memory and needs Web Locks proof for a guest move.

### How Omarchy remembers this computer

Choose **Connect** in Settings and compare every character on the approval card. After approval, a **system** connection opens directly as the same owner, even offline. Reopening needs no password, new card, fingerprint or passkey. Study works without a connection.

A program running as you can ask for the connection key too. Someone who copies your disk or home folder to another computer can still read ordinary local files, but the copy alone cannot unlock the connection key.

The app runs `/usr/bin/systemd-creds` as the desktop user without prompts. It accepts only credentials bound to the host, TPM2 chip and user with a pinned storage root key. It checks the format, opens the result in memory and verifies the signing key before saving the sealed bytes. The two files `slot-0.cred` and `slot-1.cred` sit beside the lock in `${XDG_DATA_HOME:-$HOME/.local/share}/com.omalang.app/installed`. The app keeps access, the comparison code and the account hint in memory.

- If the chip or service is unavailable for a new connection, the app uses **memory**. “This device will need approval again after a restart.” Choose **Connect** again after restarting.
- The window opens while the app checks a remembered connection. After three seconds or a refusal, the owner stays hidden and guest study is available. “Unlock the system key store or connect again.” Each press of **Try again** allows up to ten seconds in total, with at most five seconds to open each slot. Changing the chip or user or restoring a home folder may prevent access. A restored system with all binding factors intact may still open it.
- A missing or permanently invalid signing key leaves local study with the disconnected owner. “Connect this device again.” Choose **Sign out**, then **Connect**. Sign-out records local denial before cleanup and never renews to revoke. If remote removal is unconfirmed, ask for disconnection by card too. Study records and unsent progress stay on this computer.

**Before release**, use a fresh test user and home on Omarchy hardware with TPM2 and the isolated fixture. Approve an invented account once and require **system**. Restart the app, then reboot. Each time, check that the window opens immediately and the start picture leads straight to the same offline owner without a prompt or guest flash. Start the first lesson as that owner. Check automatic sync online, rotation after lost replies and process death, refusal of a second launch, and guest startup after sign-out. Record only outcomes and counts. Stop release if a check fails or evidence is missing. Unit tests use invented pipe and service replies.

## Files

| File | What it holds |
|---|---|
| `src/rules.rs` | Reads `_redirects` and `_headers`; routes a path; picks its headers |
| `src/resolve.rs` | Path cleaning, the file index, content confinement, byte ranges, content types |
| `src/serve.rs` | The page handler |
| `src/lib.rs` | The one window and its limits |
| `src/proof.rs`, `proof/` | Proof builds only (cargo feature `proof`); see below |
| `tauri.conf.json` | The base config: the policy, no windows, no capabilities |
| `tauri.ykipolku.conf.json`, `tauri.omalang.conf.json` | Each product's name, identifier and program name |
| `installer/` | Installer builds only: the shared settings (NSIS, per user), and each product's version, publisher and icon |
| `fixture-dist/` | A stand-in page, so the shell builds and tests without a web export |
| `contract.nodetest.mjs` | What must stay true of this folder |
| `../scripts/tauri/` | Export, staging, build and proof scripts |

## Pins

`tauri =2.12.5`, `tauri-build =2.7.4`, CLI `@tauri-apps/cli` 2.12.2, `Cargo.lock` as committed. Builds are `--locked --offline`: a changed dependency is a decision, not a side effect of a build.

## Build

Every build folder is named through the environment; none defaults to the system drive. Set `CARGO_HOME`, `CARGO_TARGET_DIR`, `TMP`, `TEMP`, `POLKU_TAURI_CLI` (the path of the CLI's `tauri.js`) and, on Windows, `POLKU_VCVARS` (the path of `vcvars64.bat`). Run the commands from `app/`.

Set `DESKTOP_WORK` to a new build folder. With the pinned tools installed and locked crates cached, run the fixture build from `app/`.

```sh
node scripts/tauri/build-shell.mjs --product fixture --work "$DESKTOP_WORK" --release
```

The program and its build receipt go in `DESKTOP_WORK`.

## Tests

- `cargo test --lib --locked --offline` and the same with `--features proof` (in `src-tauri/`): the rule table, path handling, confinement.
- `node --test src-tauri/contract.nodetest.mjs scripts/tauri/host-rules.nodetest.mjs scripts/tauri/watch-result.nodetest.mjs` (in `app/`): the folder's contract, the rule files, the connection watch reader (a missing or failed watch is never a clean result).

The node tests are not named `*.test.mjs`, so the app's vitest run does not pick them up.

## Linux system packages

The webview needs `webkit2gtk-4.1`, `gtk3` and `librsvg`. Audio playback needs GStreamer core, base libraries and system plugins, compatible codec libraries and a working audio service. M4A/AAC support is optional.

## The runtime proof

A proof build is a debug build with the cargo feature `proof` (`build-shell.mjs --proof`). It is never shipped: its product name ends in "PROOF" and its identifier in `.proof`, so it never touches a product's data. The feature adds:

- a log of every request the handler answers (`requests.jsonl`);
- one local address, `/__proof/report`, and a script in every page that reports policy violations, script errors and what the page looks like after loading (`reports.jsonl`);
- a probe page, `/__proof/probe.html`, that tries each forbidden act and each needed act;
- a driver that walks the window through a list of routes, then the probe, then closes the app.

All of it is off unless `POLKU_PROOF_DIR` is set. No debug port is used.

The proof scripts refuse to run without the lesson records. The following rules describe how they evaluate a run.

- **A route passes only on its intended screen.** `scripts/tauri/route-expectations.mjs` names, for every route of the run, the address the window must end on, the file that must answer, the heading and (for some) a line of text, and whether the route is a screen, a redirect, a feature that is closed for a new learner, or an intentional probe of a missing record. The run visits exactly the routes of that table. The strings are the web app's own; when the web app changes one, the table fails first.
- **"No connection" only counts when the watch was looking.** `watch-tree.ps1` is started before the app, shows that its look-up calls work, writes a receipt line for every look, and ends non-zero on any failed look. `watch-result.mjs` reads that for the proof run and the release check alike; a missing file, a bad exit, a failed look, a gap, a late start or an early stop makes the network check FAIL. So does a list that does not agree with the receipt: the helper's last line says how many processes and connections it wrote down, and `processes.jsonl` and `tcp.jsonl` must hold exactly that many. A missing or empty `tcp.jsonl` passes only when the receipt recorded no connection and no look saw one. `node scripts/tauri/watch-recheck.mjs --evidence <folder>` reads the watch of an existing evidence folder again without starting anything.
- **Nothing is skipped in silence.** An unreadable evidence line or a missing evidence file is a FAIL.

The watch samples the TCP connections of the app's process tree about once a second. It is not a packet capture: a connection that opens and closes between two looks can be missed. The WebView2 runtime's own browser process does open a connection to a Microsoft address in many runs; that is recorded in each verdict and not judged, so the finding is never "the app talks to no other machine". It is: in the looks of a valid watch, the app's own process and the webview's child processes (the network process among them) had no TCP connection to another machine.

No script here takes a picture of a window or of the screen. What a page looks like is reported by the page itself, as counts and text.

## Checking a release build

A release build holds no proof code, so it is checked from outside: `node scripts/tauri/release-check.mjs --exe <release program> --title YKIPolku --identifier com.ykipolku.app --evidence <new folder> --proof-exe <a proof build>`. It checks that the program holds none of the proof code's markers (and that the proof build holds all of them), starts the app once with its data folders sent into the evidence folder, moves the window outside every display, and checks the window title, the webview's processes, the network watch and where the stored data landed. Then it ends its own process tree.
