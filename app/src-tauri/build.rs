fn main() {
    // Listing the app's commands makes each one need a permission, so only
    // the webviews a capability names can call them: capabilities/.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["get_state", "set_route", "set_pointer", "navigate", "pane_history", "page_title", "add_app", "remove_app", "set_profile", "switch_profile", "add_profile", "leave_profile", "start_joining", "cancel_joining", "send_digits", "finish_joining", "request_profile", "ask_to_open", "cancel_opening", "show_card", "check_family", "set_kid_safe", "allow_title", "dismiss_title", "set_title_limit", "set_title_category", "set_app_category", "set_default_category", "set_category_limit", "disallow_title", "show_report", "grow_bar", "toggle_screens", "close_screens", "set_split", "open_issue_search", "copy_details", "approve_update", "restart_to_update", "bounce_call"]),
    ))
    .expect("failed to run tauri-build");
}
