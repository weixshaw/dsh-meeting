#!/usr/bin/env bash
# Build the macOS sidecars (MeetingOverlay.app and SystemAudio.app) as universal
# binaries, stamp the package version into their Info.plists, sign them, and
# refresh macos-manifest.json with their hashes.
#
# Run on macOS with Xcode / the Command Line Tools:
#   bash scripts/build-macos-sidecars.sh [output-dir]
#   MACOS_SIDECAR_ONLY=MeetingOverlay bash scripts/build-macos-sidecars.sh
#
# Without MACOS_SIGN_IDENTITY the bundles get an ad-hoc signature, which is fine
# for local testing. Set MACOS_SIGN_IDENTITY (for example "Developer ID
# Application: Name (TEAMID)") to sign with a real identity for distribution.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${MACOS_SIDECAR_OUT:-$ROOT/sidecar/macos}"
if [[ $# -gt 0 ]]; then OUT="$1"; fi

if [[ -z "${VERSION:-}" ]]; then
  VERSION="$(sed -n 's/^[[:space:]]*"version": "\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -n 1)"
fi
if [[ -z "$VERSION" ]]; then
  echo "build-macos-sidecars: cannot determine the package version" >&2
  exit 1
fi
if ! xcrun --find swiftc >/dev/null 2>&1; then
  echo "build-macos-sidecars: Xcode Command Line Tools (swiftc) are required" >&2
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/dsh-meeting-macos.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

build_app() {
  local name="$1"
  local minimum_os="$2"
  local source="$ROOT/sidecar/macos/$name/$name.swift"
  local plist="$ROOT/sidecar/macos/$name/Info.plist"
  local app="$OUT/$name.app"
  local binary="$app/Contents/MacOS/$name"

  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS"

  for arch in arm64 x86_64; do
    xcrun --sdk macosx swiftc -O -whole-module-optimization -swift-version 5 -parse-as-library \
      -target "${arch}-apple-macos${minimum_os}" \
      -o "$WORK/${name}-${arch}" "$source"
  done
  lipo -create "$WORK/${name}-arm64" "$WORK/${name}-x86_64" -output "$binary"
  chmod 755 "$binary"

  cp "$plist" "$app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${VERSION//[!0-9.]/}" "$app/Contents/Info.plist"

  if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
    codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$app"
  else
    codesign --force --sign - "$app"
  fi
  codesign --verify --strict --verbose=1 "$app"
  echo "built $app ($(lipo -archs "$binary"))"
}

# Build one helper on its own: macOS ties the Audio Recording permission to the
# helper's signature, so re-signing SystemAudio when only the overlay changed
# would make the user grant that permission again. A release rebuilds both.
ONLY="${MACOS_SIDECAR_ONLY:-}"
want() { [[ -z "$ONLY" || " $ONLY " == *" $1 "* ]]; }

if want MeetingOverlay; then build_app MeetingOverlay 12.0; fi
if want SystemAudio; then build_app SystemAudio 14.2; fi

# Refresh the manifest the way the `macos-sidecars` workflow does; the two
# recipes must agree. It names the commit the Swift sources were at, marked
# `-dirty` while they have uncommitted changes, so a local build is never
# mistaken for a release artifact. Only for a build into the repository itself.
MANIFEST="$ROOT/sidecar/macos/macos-manifest.json"
if [[ "$OUT" == "$ROOT/sidecar/macos" && -f "$MANIFEST" ]]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "build-macos-sidecars: python3 is required to refresh macos-manifest.json" >&2
    exit 1
  fi
  COMMIT=unknown
  if git -C "$ROOT" rev-parse HEAD >/dev/null 2>&1; then
    COMMIT="$(git -C "$ROOT" rev-parse HEAD)"
    if ! git -C "$ROOT" diff --quiet HEAD -- \
      sidecar/macos/MeetingOverlay/MeetingOverlay.swift sidecar/macos/MeetingOverlay/Info.plist \
      sidecar/macos/SystemAudio/SystemAudio.swift sidecar/macos/SystemAudio/Info.plist; then
      COMMIT="$COMMIT-dirty"
    fi
  fi
  SIGNED=false
  if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then SIGNED=true; fi
  ROOT="$ROOT" VERSION="$VERSION" COMMIT="$COMMIT" SIGNED="$SIGNED" python3 - <<'PY'
import hashlib, json, os

root = os.environ["ROOT"]
sha256 = {}
for bundle, binary in (("MeetingOverlay.app", "MeetingOverlay"), ("SystemAudio.app", "SystemAudio")):
    with open(os.path.join(root, "sidecar", "macos", bundle, "Contents", "MacOS", binary), "rb") as fh:
        sha256[bundle] = hashlib.sha256(fh.read()).hexdigest()
manifest = {
    "version": os.environ["VERSION"],
    "commit": os.environ["COMMIT"],
    "protocol": 2,
    "signed": os.environ["SIGNED"] == "true",
    # Notarization happens in the workflow, after this script's signing step.
    "notarized": False,
    "bundles": ["MeetingOverlay.app", "SystemAudio.app"],
    "sha256": sha256,
}
with open(os.path.join(root, "sidecar", "macos", "macos-manifest.json"), "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2)
    fh.write("\n")
PY
  echo "wrote $MANIFEST ($COMMIT)"
fi
