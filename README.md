# Omalang

Omalang, a language-learning app.

## Run locally

Use 64-bit Node.js 22.12.0 or later on the 22.x line, or Node.js 24 or later, and npm. This release was tested with Node.js 24.24.0.

~~~sh
cd app
npm ci
export NEXT_PUBLIC_POLKU_PRODUCT=omalang NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES=fi
POLKU_PUBLIC_SAMPLE=1 npm run build:static
~~~

Serve the static export in `app/out/` and start the Taveli lesson. Taveli is an invented language. Its five notions and four example sentences were written for this release by the Omalang contributors and are available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Release scope

This repository holds the web app, the desktop app with Tauri, the Android app, the interface design styles, and one invented sample (Taveli). The engine and tree builder are planned for release 2.

Course content, compiled language trees, the cloze corpus, and Reader items are not in this repository. They are planned for release after their rights review: sentences, grammar, themes and lesson order under CC BY 4.0, word files (words, meanings, forms) under CC BY-SA 4.0.

## Tests

The release check installs dependencies, builds the app and opens the sample lesson. For the desktop shell, run `cargo fetch --locked` in `app/src-tauri/` first, then `cargo test --lib --locked --offline`.

## Licence

The application source is licensed under the [GNU Affero General Public License, version 3](LICENSE). See [NOTICE](NOTICE) for third-party package licences.
