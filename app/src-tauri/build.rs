fn main() {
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
