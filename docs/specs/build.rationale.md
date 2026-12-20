# Build: rationale

## Targets

The Intel Mac build is cross-compiled on an Apple silicon runner because GitHub's Intel macOS runner images are being retired. Cross-compiling needs only the `x86_64-apple-darwin` Rust target: the macOS SDK on the runner covers both architectures. The cost is that CI never runs that binary.

On a local macOS 27.3 machine with Xcode's `ld-27200` (2026-12), any `MACOSX_DEPLOYMENT_TARGET` makes freshly linked proc-macro dylibs fail to load ("mis-aligned LINKEDIT string pool"), and `tauri build` sets it from `minimumSystemVersion`. Plain `cargo build` and `cargo test`, which leave it unset, work.
