#!/usr/bin/env bash
# Inspect the actual distributables, including the native register inside them.
set -euo pipefail
shopt -s nullglob
arch="${1:?expected arm64 or x86_64}"
[[ "$arch" = arm64 || "$arch" = x86_64 ]]
[[ "$(uname -m)" = "$arch" ]]
zips=(release/*.zip)
images=(release/*.dmg)
[[ ${#zips[@]} = 1 && ${#images[@]} = 1 ]]
scratch=$(mktemp -d)
mounted=false
cleanup() {
  if [[ "$mounted" = true ]]; then hdiutil detach "$scratch/disk"; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
check_app() {
  local apps=("$1"/*.app)
  [[ ${#apps[@]} = 1 ]]
  local app="${apps[0]}" binary worker signature
  binary="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw -o - "$app/Contents/Info.plist")"
  worker="$app/Contents/Resources/aot/prism-worker"
  [[ -x "$binary" && -x "$worker" && -s "$app/Contents/Resources/aot/caisse.json" ]]
  for executable in "$binary" "$worker"; do
    lipo "$executable" -verify_arch "$arch"
    codesign --verify --strict --verbose=2 "$executable"
    signature="$(codesign --display --verbose=4 "$executable" 2>&1)"
    [[ "$signature" == *"Authority=Developer ID Application:"* ]]
    [[ "$signature" == *"TeamIdentifier=${APPLE_TEAM_ID:?}"* ]]
    [[ "$signature" == *"Timestamp="* ]]
  done
  codesign --verify --deep --strict --verbose=2 "$app"
  if [[ "${VERIFY_ONLY:-false}" = true ]]; then
    echo "Internal verification build. Apple notarization and Gatekeeper assessment pending."
  else
    xcrun stapler validate "$app"
    spctl --assess --type execute --verbose=2 "$app"
  fi
  echo "Verified $arch bundle in $1"
  if [[ "$1" = "$scratch/zip" ]]; then node scripts/test-packaged.mjs "$binary"; fi
}
ditto -x -k "${zips[0]}" "$scratch/zip"
check_app "$scratch/zip"
hdiutil verify "${images[0]}"
hdiutil attach -nobrowse -readonly -mountpoint "$scratch/disk" "${images[0]}"
mounted=true
check_app "$scratch/disk"
