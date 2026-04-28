#!/bin/sh
# Build single-file binaries of `tb` and `thoughtbase-mcp` for distribution.
#
# Output: dist/<target>/{tb,thoughtbase-mcp}
# Targets: darwin-arm64, darwin-x64, linux-x64, linux-arm64
#
# Usage:
#   ./scripts/build-release.sh                 # all targets
#   ./scripts/build-release.sh darwin-arm64    # one target
#
# Requires `bun`. Install once:
#   curl -fsSL https://bun.sh/install | bash
#
# Each binary self-contains the Bun runtime + all JS deps + the compiled-in
# `_assets.generated.ts` (browse-template + marked UMD). No node_modules,
# no source tree, no Node, no npm needed at runtime.

set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIST="$ROOT/dist"

if ! command -v bun >/dev/null 2>&1; then
  echo "bun is required. Install: curl -fsSL https://bun.sh/install | bash" >&2
  exit 1
fi

# Always regenerate inlined assets first, in case the template/marked changed.
bun run "$ROOT/scripts/inline-assets.ts" >/dev/null

ALL_TARGETS="bun-darwin-arm64 bun-darwin-x64 bun-linux-x64-modern bun-linux-arm64"
TARGETS="${1:-$ALL_TARGETS}"

# Translate user-friendly suffix → bun's --target name.
canon() {
  case "$1" in
    darwin-arm64)  echo bun-darwin-arm64 ;;
    darwin-x64)    echo bun-darwin-x64 ;;
    linux-x64)     echo bun-linux-x64-modern ;;
    linux-arm64)   echo bun-linux-arm64 ;;
    bun-*)         echo "$1" ;;
    *) echo "" ;;
  esac
}

# Friendly suffix (for output dir naming).
short() {
  case "$1" in
    bun-darwin-arm64)     echo darwin-arm64 ;;
    bun-darwin-x64)       echo darwin-x64 ;;
    bun-linux-x64-modern) echo linux-x64 ;;
    bun-linux-arm64)      echo linux-arm64 ;;
    *)                    echo "$1" ;;
  esac
}

mkdir -p "$DIST"
for t in $TARGETS; do
  c=$(canon "$t")
  if [ -z "$c" ]; then
    echo "skipping unknown target: $t" >&2
    continue
  fi
  s=$(short "$c")
  out="$DIST/$s"
  mkdir -p "$out"

  echo "==> building $s"
  bun build --compile --target="$c" \
    --minify --sourcemap=none \
    "$ROOT/src/cli/index.ts" \
    --outfile "$out/tb"
  bun build --compile --target="$c" \
    --minify --sourcemap=none \
    "$ROOT/src/mcp/index.ts" \
    --outfile "$out/thoughtbase-mcp"

  # Tarball each target separately so the installer can grab one without
  # downloading every architecture.
  (cd "$DIST" && tar czf "thoughtbase-$s.tar.gz" "$s")
  echo "    → $DIST/thoughtbase-$s.tar.gz"
done

echo
echo "✓ done. Artifacts in $DIST/"
ls -lh "$DIST"/*.tar.gz 2>/dev/null || true
