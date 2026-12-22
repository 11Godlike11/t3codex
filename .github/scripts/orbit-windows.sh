#!/usr/bin/env bash
set -euo pipefail
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends librsvg2-bin imagemagick
brand=assets/nightly/nightly
for px in 16 32 48 64 128 180 192 256 512 1024; do
  rsvg-convert -w "$px" -h "$px" assets/orbit.svg -o "$RUNNER_TEMP/o$px.png"
done
convert "$RUNNER_TEMP"/o{16,32,48,64,128,256}.png "$brand-windows.ico"
convert "$RUNNER_TEMP"/o{16,32,48}.png "$brand-web-favicon.ico"
for px in 16 32; do cp "$RUNNER_TEMP/o$px.png" "$brand-web-favicon-${px}x${px}.png"; done
for px in 192 512; do cp "$RUNNER_TEMP/o$px.png" "$brand-web-icon-${px}x${px}.png"; done
cp "$RUNNER_TEMP/o180.png" "$brand-web-apple-touch-180.png"
cp "$RUNNER_TEMP/o1024.png" "$brand-universal-1024.png"

# Keep the upstream WSL CLI at this source revision. The installer expects its
# enclosing directory to carry the desktop's own version.
runtime="$RUNNER_TEMP/orbit-wsl"
mkdir -p "$runtime"
(
  cd "$runtime"
  source="t3-${UPSTREAM#v}-linux-x64"
  target="t3-$VERSION-linux-x64"
  url="https://github.com/pingdotgg/t3code/releases/download/$UPSTREAM"
  curl -fLsS --retry 3 "$url/$source.tar.gz" -o "$source.tar.gz"
  curl -fLsS --retry 3 "$url/SHA256SUMS" -o SHA256SUMS
  awk -v f="$source.tar.gz" '$2 == f || $2 == "*"f {print}' SHA256SUMS | sha256sum --check -
  tar xzf "$source.tar.gz"
  if [[ "$target" != "$source" ]]; then mv "$source" "$target"; fi
  tar czf runtime.tar.gz "$target"
)

# Use upstream's production identifiers for source builds. Never source the
# whole example file or import unrelated variables into the release job.
for key in T3CODE_CLERK_PUBLISHABLE_KEY T3CODE_CLERK_JWT_TEMPLATE T3CODE_CLERK_CLI_OAUTH_CLIENT_ID T3CODE_RELAY_URL; do
  value=$(sed -n "s/^$key=//p" .env.example)
  if [[ -z "$value" || "$value" == *[[:space:]]* ]]; then
    echo "Missing or ambiguous T3 Connect setting: $key" >&2
    exit 1
  fi
  export "$key=$value"
done
[[ "$T3CODE_RELAY_URL" == https://relay.t3.codes && "$T3CODE_CLERK_PUBLISHABLE_KEY" == pk_live_* ]] || {
  echo "Expected production T3 Connect configuration" >&2
  exit 1
}

node scripts/update-release-package-versions.ts "$VERSION"
vp run build:desktop:bundle
vp run dist:desktop:artifact --platform win --target nsis --arch x64 \
  --build-version "$VERSION" --wsl-runtime "$runtime/runtime.tar.gz" \
  --skip-build --verbose --keep-stage --output-dir "$PWD/publish"

unpacked=$(ls -d "${TMPDIR:-/tmp}"/t3code-desktop-win-stage-*/app/dist/win-unpacked)
test -s "$unpacked/T3 Code (Nightly).exe"
node scripts/verify-orbit-connect.mjs "$unpacked/resources"
feed="$unpacked/resources/app-update.yml"
grep -Fx 'provider: github' "$feed"
grep -Fx 'repo: t3codex' "$feed"
grep -Fx 'owner: 11Godlike11' "$feed"
grep -Fx 'channel: nightly' "$feed"
(
  cd publish
  file="Orbit-$VERSION-x64.exe"
  test -s "$file.blockmap"
  grep -Fx "version: $VERSION" nightly.yml
  grep -Fx "path: $file" nightly.yml
  grep -Fx "sha512: $(openssl dgst -sha512 -binary "$file" | openssl base64 -A)" nightly.yml
  sha256sum "$file" "$file.blockmap" nightly.yml > SHA256SUMS
)
mkdir verify
tar -C "$(dirname "$unpacked")" -cf verify/unpacked.tar win-unpacked
banner="import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);"
scripts/node_modules/.bin/esbuild scripts/verify-windows-desktop-artifact.ts \
  --bundle --platform=node --format=esm --target=node24 --define:import.meta.main=false \
  --banner:js="$banner" --outfile=verify/verify.mjs
