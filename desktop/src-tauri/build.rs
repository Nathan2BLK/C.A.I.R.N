fn main() {
    // Only these commands exist for the app, and each must be granted in capabilities/ to be callable.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_state",
            "retry",
            "use_default_repo",
            "pick_repo",
            "open_download",
        ]),
    ))
    .expect("tauri build");
}
