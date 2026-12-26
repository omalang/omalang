# Desktop CI pins

The desktop workflow in `.github/workflows/desktop-shell.yml` has read-only access to the repository.

## What is pinned

| Workflow | Input | Pinned as |
|---|---|---|
| desktop-shell.yml | actions/checkout, actions/setup-node, actions/cache, actions/upload-artifact | `uses: <owner>/<repo>@<commit SHA> # <release tag>` |
| desktop-shell.yml | Rust toolchain, shell crates, Tauri CLI | `app/src-tauri/rust-toolchain.toml`, `app/src-tauri/Cargo.lock`, `@tauri-apps/cli@2.12.2` |

The runner images (`ubuntu-latest`, `windows-latest`) and Node 24 patch version can change.

## Updating an action

1. Choose the release tag `vX.Y.Z` from the action's own repository and read its release notes.
2. Resolve the tag to its commit in the upstream repository with
   `gh api repos/<owner>/<repo>/commits/vX.Y.Z --jq .sha`
   For annotated tags, `git/ref/tags/` returns the tag object. Resolve the commit upstream because GitHub also serves fork commits under the parent repository’s URL.
3. Change every `uses:` line for that action to `@<SHA> # vX.Y.Z`, with nothing after the tag.
4. Have a reviewer resolve the tag independently and check that the commit matches.
5. Run the workflow manually on the review branch or verify the pin locally. Pushes to `main` also start the workflow in the public repository.
