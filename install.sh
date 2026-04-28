#!/bin/sh
# ThoughtBase installer — fetches a self-contained binary release.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/taylorbyks/thought-base/main/install.sh | sh
#
# What it does:
#   - Detects your platform (darwin-arm64 / darwin-x64 / linux-x64 / linux-arm64).
#   - Downloads the matching tarball from the latest GitHub release.
#   - Extracts `tb` and `thoughtbase-mcp` into ~/.local/bin (override with THOUGHTBASE_BIN).
#   - Registers the MCP with Claude Code at user scope, if `claude` is on PATH.
#   - (Optional) installs graphify via uv/pipx if available.
#
# What it does NOT need:
#   - Node.js, npm, git, or Homebrew. The binary is self-contained.
#   - sudo. Everything lands in your home dir.
#
# To update: re-run this same command — fetches the latest release.
#
# Env overrides:
#   THOUGHTBASE_BIN        bin install dir (default: $HOME/.local/bin)
#   THOUGHTBASE_VERSION    pin a specific release tag (default: latest)
#   THOUGHTBASE_REPO_SLUG  GitHub owner/repo (default: taylorbyks/thought-base)

set -eu

THOUGHTBASE_BIN="${THOUGHTBASE_BIN:-$HOME/.local/bin}"
THOUGHTBASE_VERSION="${THOUGHTBASE_VERSION:-latest}"
THOUGHTBASE_REPO_SLUG="${THOUGHTBASE_REPO_SLUG:-taylorbyks/thought-base}"

# --- output helpers -------------------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  BOLD=$(printf '\033[1m'); DIM=$(printf '\033[2m')
  GREEN=$(printf '\033[32m'); YELLOW=$(printf '\033[33m'); RED=$(printf '\033[31m')
  RESET=$(printf '\033[0m')
else
  BOLD=""; DIM=""; GREEN=""; YELLOW=""; RED=""; RESET=""
fi
say()  { printf '%s\n' "$*"; }
step() { printf '%s→%s %s\n' "$BOLD" "$RESET" "$*"; }
ok()   { printf '%s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }
die()  { printf '%s✗%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }

say ""
say "${BOLD}ThoughtBase installer${RESET}"
say "${DIM}  release: $THOUGHTBASE_VERSION ($THOUGHTBASE_REPO_SLUG)${RESET}"
say "${DIM}  bin:     $THOUGHTBASE_BIN${RESET}"
say ""

# --- prereqs (curl + tar are universal; no node/git/brew) -----------------
command -v curl >/dev/null 2>&1 || die "curl is required."
command -v tar  >/dev/null 2>&1 || die "tar is required."

# --- detect platform ------------------------------------------------------
OS=$(uname -s 2>/dev/null || echo unknown)
ARCH=$(uname -m 2>/dev/null || echo unknown)
case "$OS-$ARCH" in
  Darwin-arm64)   TARGET=darwin-arm64 ;;
  Darwin-x86_64)  TARGET=darwin-x64 ;;
  Linux-x86_64)   TARGET=linux-x64 ;;
  Linux-aarch64)  TARGET=linux-arm64 ;;
  *)
    die "unsupported platform: $OS $ARCH.
  supported: macOS (arm64/x86_64), Linux (x86_64/aarch64).
  for other platforms, install from source: https://github.com/$THOUGHTBASE_REPO_SLUG"
    ;;
esac
ok "detected $TARGET"

# --- resolve release URL --------------------------------------------------
TAR_NAME="thoughtbase-$TARGET.tar.gz"
if [ "$THOUGHTBASE_VERSION" = "latest" ]; then
  URL="https://github.com/$THOUGHTBASE_REPO_SLUG/releases/latest/download/$TAR_NAME"
else
  URL="https://github.com/$THOUGHTBASE_REPO_SLUG/releases/download/$THOUGHTBASE_VERSION/$TAR_NAME"
fi

# --- download + extract ---------------------------------------------------
TMP=$(mktemp -d 2>/dev/null || mktemp -d -t thoughtbase)
trap 'rm -rf "$TMP"' EXIT

step "downloading $TAR_NAME"
if ! curl -fsSL "$URL" -o "$TMP/tb.tar.gz"; then
  die "download failed.
  url:    $URL
  fix:    check the release exists at https://github.com/$THOUGHTBASE_REPO_SLUG/releases
  or pin: THOUGHTBASE_VERSION=v0.0.1 sh -c \"\$(curl -fsSL …install.sh)\""
fi

step "extracting"
tar -xzf "$TMP/tb.tar.gz" -C "$TMP"

if [ ! -x "$TMP/$TARGET/tb" ] || [ ! -x "$TMP/$TARGET/thoughtbase-mcp" ]; then
  die "release tarball is missing expected binaries (tb, thoughtbase-mcp)."
fi

# --- install bins ---------------------------------------------------------
mkdir -p "$THOUGHTBASE_BIN"
mv "$TMP/$TARGET/tb"              "$THOUGHTBASE_BIN/tb"
mv "$TMP/$TARGET/thoughtbase-mcp" "$THOUGHTBASE_BIN/thoughtbase-mcp"
chmod +x "$THOUGHTBASE_BIN/tb" "$THOUGHTBASE_BIN/thoughtbase-mcp"
ok "installed tb + thoughtbase-mcp → $THOUGHTBASE_BIN"

# --- PATH hint ------------------------------------------------------------
case ":${PATH-}:" in
  *":$THOUGHTBASE_BIN:"*) : ;;
  *)
    warn "$THOUGHTBASE_BIN is not on your PATH."
    warn "  add this to your shell rc (~/.zshrc or ~/.bashrc):"
    warn "    export PATH=\"$THOUGHTBASE_BIN:\$PATH\""
    ;;
esac

# --- claude CLI hint (soft) ----------------------------------------------
if ! command -v claude >/dev/null 2>&1; then
  warn "claude CLI not found — required for \`tb build\` and \`tb ask\`."
  warn "  install: https://claude.com/claude-code"
fi

# --- optional Python tools (graphify + docling) ---------------------------
PY_TOOL=""
command -v uv   >/dev/null 2>&1 && PY_TOOL="uv tool install"
[ -z "$PY_TOOL" ] && command -v pipx >/dev/null 2>&1 && PY_TOOL="pipx install"
if [ -n "$PY_TOOL" ]; then
  step "installing optional Python tools (graphify, docling)"
  $PY_TOOL graphifyy >/dev/null 2>&1 \
    && { command -v graphify >/dev/null 2>&1 && graphify install >/dev/null 2>&1 \
         && ok "graphify skill registered" \
         || warn "graphify install (skill registration) failed"; } \
    || warn "graphify install failed — skipping"
  if [ "${THOUGHTBASE_SKIP_DOCLING:-}" != "1" ]; then
    $PY_TOOL docling >/dev/null 2>&1 && ok "docling installed (better PDF/DOCX parsing)" \
      || warn "docling install failed — ThoughtBase will fall back to lightweight parser"
  fi
else
  warn "neither uv nor pipx found — skipping optional graphify + docling."
  warn "  later: \`uv tool install graphifyy docling && graphify install\`"
fi

# --- MCP registration -----------------------------------------------------
if command -v claude >/dev/null 2>&1; then
  step "registering MCP with claude (scope: user)"
  claude mcp remove thoughtbase -s local   >/dev/null 2>&1 || true
  claude mcp remove thoughtbase -s project >/dev/null 2>&1 || true
  claude mcp remove thoughtbase -s user    >/dev/null 2>&1 || true
  claude mcp add thoughtbase thoughtbase-mcp --scope user >/dev/null 2>&1 \
    && ok "MCP 'thoughtbase' registered (user scope, all projects)" \
    || warn "could not register MCP automatically — run manually:
    claude mcp add thoughtbase thoughtbase-mcp --scope user"
fi

# --- getting-started blurb -----------------------------------------------
cat <<EOF

${GREEN}✓${RESET} ${BOLD}ThoughtBase installed.${RESET}

Try it:
  ${DIM}# in any folder with markdown / PDFs / .docx${RESET}
  cd ~/your-notes
  tb build                 ${DIM}# writes .thoughtbase/wiki/ + auto-runs graphify${RESET}
  tb ui                    ${DIM}# opens the browse.html wiki + graph viewer${RESET}
  tb ask "what's in here?"
  tb status

Inside Claude Code, three MCP tools are available from any folder under a vault:
  ${BOLD}read_wiki${RESET}, ${BOLD}list_wiki${RESET}, ${BOLD}search_wiki${RESET}

More:    tb help
Update:  re-run this installer (idempotent).
Uninstall:
  rm -f "$THOUGHTBASE_BIN/tb" "$THOUGHTBASE_BIN/thoughtbase-mcp"
  claude mcp remove thoughtbase 2>/dev/null || true
EOF
