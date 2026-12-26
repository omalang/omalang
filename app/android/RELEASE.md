# Android release builds

Prepare the Android web stage and run `cap sync android` from `app` first.
Set these environment variables before invoking Gradle from `app/android`.

| Variable | Value |
| --- | --- |
| `OMALANG_UPLOAD_KEYSTORE` | Absolute path to the upload keystore outside the checkout |
| `OMALANG_UPLOAD_KEY_ALIAS` | Alias for the private upload key |
| `OMALANG_UPLOAD_STORE_PASSWORD_FILE` | Absolute path to a private UTF-8 file containing the keystore password |
| `OMALANG_UPLOAD_KEY_PASSWORD_FILE` | Absolute path to a private UTF-8 file containing the key password |
| `OMALANG_BUILD` | Optional integer from 0 to 99, default 0 |

Keep the keystore and both password files outside the checkout, including after
resolving symlinks. Gradle reads the password files only for an explicitly named
release packaging or signing task and removes one optional trailing newline.
All four signing variables are required. Run `signingReport` separately.
The alias appears in the public `META-INF` signature filenames. Use `upload`.

Run `./gradlew --offline --no-build-cache --no-configuration-cache :app:bundleRelease`.
Release packaging fails when the configuration cache is enabled. Use the same
flags with `:app:assembleRelease` for an APK. The signed bundle is
`app/build/outputs/bundle/release/app-release.aab` under `app/android`.

`versionName` comes from `app/package.json` as `major.minor.patch`. Minor and
patch each use 0–999. Gradle calculates
`versionCode = (major × 1,000,000 + minor × 1,000 + patch) × 100 + OMALANG_BUILD`.
For `0.1.0` and build `3`, the result is `100003`. Use a higher code for each
Play upload. The result must be in Play's range of 1–2,100,000,000.

After the offline `:app:assembleDebug` and `:app:bundleRelease` builds, run
`node --test tests/*.test.mjs release-tests/*.test.mjs` with `JAVA_HOME`,
`GRADLE_USER_HOME`, the Android SDK, `xmllint`, and `unzip` available.
The release tests use the offline wrapper and the built artifacts.
