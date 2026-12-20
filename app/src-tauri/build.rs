fn main() {
    // Listing the app's commands makes each one need a permission, so only
    // the webviews a capability names can call them: capabilities/toolbar.json.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["get_state", "set_route", "navigate", "pane_history"]),
    ))
    .expect("failed to run tauri-build");
}
