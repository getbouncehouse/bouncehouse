# Build: rationale

## Targets

The Intel Mac build is cross-compiled on an Apple silicon runner because GitHub's Intel macOS runner images are being retired. Cross-compiling needs only the `x86_64-apple-darwin` Rust target: the macOS SDK on the runner covers both architectures. The cost is that CI never runs that binary.

On a local macOS 27.3 machine with Xcode's `ld-27200` (2026-12), any `MACOSX_DEPLOYMENT_TARGET` makes freshly linked proc-macro dylibs fail to load ("mis-aligned LINKEDIT string pool"), and `tauri build` sets it from `minimumSystemVersion`. Plain `cargo build` and `cargo test`, which leave it unset, work.

## Linux

GNOME 51 has WebKitGTK 2.54.4, the newest of the runtimes with `webkit2gtk-4.1` in 2026-12. The Flatpak's ID is not the bundle identifier, as an ID that ends in `.desktop` confuses the tools that read the desktop file of that name; the data directory inside the Flatpak still has the identifier's name.

Run under Xvfb in WSL, 2026-12: panes, profiles, kid safe, `window.bounce`, the screens panel, the message boxes and the keyring. WSL has no `/dev/input` and no graphics device, so nothing is known from there of controllers, speed or Game Mode itself.
