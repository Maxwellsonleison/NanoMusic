#!/bin/bash
# Per-process environment only. No shell profiles or global installations change.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${1:-}" == "init" && -f src-tauri/gen/android/settings.gradle ]]; then
  echo "Android project already exists; preserving native customizations. Run android:build directly."
  exit 0
fi

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/30.0.16248370}"
if [[ -z "${JAVA_HOME:-}" ]]; then
  JAVA_HOME="$(/usr/libexec/java_home -v 21 2>/dev/null || true)"
  # Reuse an existing local JDK on the audited development host.
  if [[ -z "$JAVA_HOME" && -x "$HOME/.local/share/nava-ci/java21/Contents/Home/bin/javac" ]]; then
    JAVA_HOME="$HOME/.local/share/nava-ci/java21/Contents/Home"
  fi
fi
export JAVA_HOME
# Keep native backtrace line tables without shipping full local-variable DWARF
# in every Android Debug APK. Desktop Cargo profiles are unaffected.
export CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-1}"
# Scene image conversion processes millions of pixels; unoptimized Rust made
# cold Android caches look stuck. Keep a debuggable profile with line tables.
# This per-process override does not change desktop Cargo profiles.
export CARGO_PROFILE_DEV_OPT_LEVEL="${CARGO_PROFILE_DEV_OPT_LEVEL:-1}"
for required in "$JAVA_HOME/bin/javac" "$ANDROID_HOME/platform-tools/adb" "$NDK_HOME/toolchains/llvm/prebuilt/darwin-x86_64/bin/clang"; do
  if [[ ! -x "$required" ]]; then
    echo "Missing Android prerequisite: $required. Set JAVA_HOME, ANDROID_HOME and NDK_HOME; see docs/android/M0.md." >&2
    exit 1
  fi
done
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
exec bun tauri android "$@"
