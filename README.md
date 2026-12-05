# Omalang

Omalang, a language-learning app.

## Run locally

Use 64-bit Node.js 22.12.0 or later on the 22.x line, or Node.js 24 or later, and npm. This release was tested with Node.js 24.14.0.

~~~sh
cd app
npm ci
npm run dev
~~~

Open [http://localhost:3000](http://localhost:3000) and start the Taveli lesson. Taveli is an invented language. Its five notions and four example sentences were written for this release by the Omalang contributors and are available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Run `npm run build` in `app/` to build the web app. Use `npm start` to serve the built app.

## Release scope

Release 1 ships the web app, schema files, interface design styles, and one synthetic sample. The engine and tree builder are planned for release 2.

Course content, compiled language trees, the cloze corpus, and Reader items are outside release 1. Those items are planned for CC BY 4.0 release after their rights review.

## Tests

The release check installs dependencies, builds the app and opens the sample lesson. Cargo tests are not applicable because release 1 contains no Rust crate.

## Licence

The application source is licensed under the [GNU Affero General Public License, version 3](LICENSE). See [NOTICE](NOTICE) for third-party package licences.
