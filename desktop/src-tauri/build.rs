fn main() {
    // Only these commands exist for the app, and each must be granted in capabilities/ to be callable:
    // the start page gets get_state, retry and export_diagnostics, the update window (updater build only) the others.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_state",
            "retry",
            "export_diagnostics",
            "get_update",
            "get_compat",
            "check_update",
            "install_update",
            "later_update",
            "skip_update",
            "open_releases",
            "set_update_channel",
        ]),
    ))
    .expect("tauri build");
}
