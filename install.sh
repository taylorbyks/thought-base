#!/bin/sh
# ThoughtBase installer.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/taylorbyks/thought-base/main/install.sh | sh
#
# On a fresh Mac, the installer also detects + installs missing prereqs
# (git, Node ≥20) via Homebrew when available. If Homebrew isn't installed,
# the installer points at the official install command instead of failing
# silently.
#
# Env overrides:
#   THOUGHTBASE_REPO  git URL or local path to clone from (default: canonical GitHub)
#   THOUGHTBASE_DIR   install dir (default: $HOME/.local/share/thoughtbase)
#   THOUGHTBASE_BIN   bin symlink dir (default: $HOME/.local/bin)
#
# Re-run to update — it git-pulls and reinstalls in place.

set -eu

THOUGHTBASE_REPO="${THOUGHTBASE_REPO:-https://github.com/taylorbyks/thought-base.git}"
THOUGHTBASE_DIR="${THOUGHTBASE_DIR:-$HOME/.local/share/thoughtbase}"
THOUGHTBASE_BIN="${THOUGHTBASE_BIN:-$HOME/.local/bin}"

# --- output helpers -------------------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  BOLD=$(printf '\033[1m')
  DIM=$(printf '\033[2m')
  GREEN=$(printf '\033[32m')
  YELLOW=$(printf '\033[33m')
  RED=$(printf '\033[31m')
  RESET=$(printf '\033[0m')
else
  BOLD=""; DIM=""; GREEN=""; YELLOW=""; RED=""; RESET=""
fi
say()  { printf '%s\n' "$*"; }
step() { printf '%s→%s %s\n' "$BOLD" "$RESET" "$*"; }
ok()   { printf '%s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }
die()  { printf '%s✗%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }

# --- prereq checks --------------------------------------------------------
say ""
say "${BOLD}ThoughtBase installer${RESET}"
say "${DIM}  repo:    $THOUGHTBASE_REPO${RESET}"
say "${DIM}  install: $THOUGHTBASE_DIR${RESET}"
say "${DIM}  bin:     $THOUGHTBASE_BIN${RESET}"
say ""

# Detect platform + Homebrew. We prefer brew on macOS because it lands
# everything in the user's prefix (no sudo, no GUI prompts mid-install).
OS=$(uname -s 2>/dev/null || echo unknown)
HAS_BREW=0
command -v brew >/dev/null 2>&1 && HAS_BREW=1

# install_via_brew <pkg> <human-name> <home-url>
install_via_brew() {
  pkg="$1"; human="$2"; url="$3"
  if [ "$HAS_BREW" -eq 1 ]; then
    step "installing $human via Homebrew"
    brew install "$pkg" >/dev/null 2>&1 \
      && ok "$human installed" \
      || die "brew install $pkg failed. Install $human manually: $url"
  else
    die "$human is required and Homebrew is not installed.
  on macOS:    /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\"
  then re-run this installer.
  alternative: install $human directly from $url"
  fi
}

# git — on a fresh Mac the binary triggers Xcode CLT prompt; we install it
# via brew when possible to avoid the GUI dialog mid-script.
if ! command -v git >/dev/null 2>&1; then
  warn "git not found"
  install_via_brew git "Git" "https://git-scm.com"
fi

# Node + npm. We require Node ≥20.
need_node=0
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  need_node=1
else
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  if [ "$NODE_MAJOR" -lt 20 ]; then
    warn "Node $(node --version) is too old (need >=20)"
    need_node=1
  fi
fi
if [ "$need_node" -eq 1 ]; then
  install_via_brew node "Node.js (>=20)" "https://nodejs.org"
fi

# claude CLI — soft prereq. Without it `tb build` and `tb ask` fail at
# call-time, but install can finish so the user can come back later.
if ! command -v claude >/dev/null 2>&1; then
  warn "claude CLI not found — ThoughtBase needs it for LLM calls."
  warn "  install: https://claude.com/claude-code"
  warn "  proceeding; MCP registration will be skipped."
fi

# --- fetch source (clone OR rsync) ---------------------------------------
# Remote URLs use git clone; local paths use rsync so we don't require an
# initial commit (useful for dev-loop installs pointing at a working copy).
case "$THOUGHTBASE_REPO" in
  http://*|https://*|git@*|ssh://*|git://*)
    IS_LOCAL=0 ;;
  *)
    IS_LOCAL=1 ;;
esac

if [ "$IS_LOCAL" -eq 1 ]; then
  [ -d "$THOUGHTBASE_REPO" ] || die "local source $THOUGHTBASE_REPO does not exist"
  step "copying from $THOUGHTBASE_REPO"
  mkdir -p "$THOUGHTBASE_DIR"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete \
      --exclude='node_modules/' --exclude='.git/' \
      --exclude='.thoughtbase/' --exclude='out/' --exclude='dist/' \
      "$THOUGHTBASE_REPO/" "$THOUGHTBASE_DIR/" \
      || die "rsync from $THOUGHTBASE_REPO failed"
  else
    # POSIX fallback: nuke and tar-pipe (slower, but portable).
    rm -rf "$THOUGHTBASE_DIR"
    mkdir -p "$THOUGHTBASE_DIR"
    (cd "$THOUGHTBASE_REPO" && \
      find . -type d \( -name node_modules -o -name .git -o -name .thoughtbase -o -name out -o -name dist \) -prune -o -print | \
      cpio -pdm "$THOUGHTBASE_DIR" >/dev/null 2>&1) \
      || die "copy from $THOUGHTBASE_REPO failed"
  fi
elif [ -d "$THOUGHTBASE_DIR/.git" ]; then
  step "updating existing install"
  git -C "$THOUGHTBASE_DIR" fetch --depth 1 origin HEAD >/dev/null 2>&1 || \
    git -C "$THOUGHTBASE_DIR" fetch >/dev/null 2>&1
  git -C "$THOUGHTBASE_DIR" reset --hard FETCH_HEAD >/dev/null 2>&1 || \
    git -C "$THOUGHTBASE_DIR" pull --ff-only >/dev/null 2>&1 || \
    warn "could not fast-forward $THOUGHTBASE_DIR — continuing with existing checkout"
else
  step "cloning into $THOUGHTBASE_DIR"
  mkdir -p "$(dirname "$THOUGHTBASE_DIR")"
  git clone --depth 1 "$THOUGHTBASE_REPO" "$THOUGHTBASE_DIR" >/dev/null 2>&1 \
    || die "git clone failed. Is $THOUGHTBASE_REPO reachable?"
fi

# --- npm install ----------------------------------------------------------
step "installing dependencies (npm install --omit=dev)"
(cd "$THOUGHTBASE_DIR" && npm install --omit=dev --silent 2>/dev/null) \
  || (cd "$THOUGHTBASE_DIR" && npm install --omit=dev) \
  || die "npm install failed."

# --- link bins ------------------------------------------------------------
mkdir -p "$THOUGHTBASE_BIN"
ln -sf "$THOUGHTBASE_DIR/bin/tb"              "$THOUGHTBASE_BIN/tb"
ln -sf "$THOUGHTBASE_DIR/bin/thoughtbase-mcp" "$THOUGHTBASE_BIN/thoughtbase-mcp"
ok "linked tb + thoughtbase-mcp → $THOUGHTBASE_BIN"

# --- PATH hint ------------------------------------------------------------
case ":${PATH-}:" in
  *":$THOUGHTBASE_BIN:"*) : ;;
  *)
    warn "$THOUGHTBASE_BIN is not on your PATH."
    warn "  add this to your shell rc (~/.zshrc or ~/.bashrc):"
    warn "    export PATH=\"$THOUGHTBASE_BIN:\$PATH\""
    ;;
esac

# --- optional python tools (graphify + docling) ---------------------------
PY_TOOL=""
if command -v uv   >/dev/null 2>&1; then PY_TOOL="uv tool install"; fi
[ -z "$PY_TOOL" ] && command -v pipx >/dev/null 2>&1 && PY_TOOL="pipx install"

step "installing optional Python tools (graphify, docling)"
if [ -n "$PY_TOOL" ]; then
  $PY_TOOL graphifyy >/dev/null 2>&1 \
    && { command -v graphify >/dev/null 2>&1 && graphify install >/dev/null 2>&1 && ok "graphify skill registered" \
         || warn "graphify install (skill registration) failed"; } \
    || warn "graphify install failed — skipping"

  # Docling is optional — provides structure-aware PDF/DOCX parsing.
  # ThoughtBase falls back to the bundled lightweight parser if Docling isn't present.
  if [ "${THOUGHTBASE_SKIP_DOCLING:-}" = "1" ]; then
    warn "skipping docling install (THOUGHTBASE_SKIP_DOCLING=1)"
  else
    $PY_TOOL docling >/dev/null 2>&1 && ok "docling installed (better PDF/DOCX parsing)" \
      || warn "docling install failed — ThoughtBase will fall back to lightweight parser"
  fi
else
  warn "neither uv nor pipx found — skipping graphify + docling."
  warn "  later: \`uv tool install graphifyy docling && graphify install\`"
fi

# --- MCP registration -----------------------------------------------------
# We always re-register at --scope user so the MCP works in every project.
# The default `claude mcp add` scope is `local`, which only registers the
# server for the directory where this installer happens to run. Removing
# any existing registration first makes re-runs idempotent regardless of
# the previous scope (local / user / project).
if command -v claude >/dev/null 2>&1; then
  step "registering MCP with claude (scope: user)"
  claude mcp remove thoughtbase -s local   >/dev/null 2>&1 || true
  claude mcp remove thoughtbase -s project >/dev/null 2>&1 || true
  claude mcp remove thoughtbase -s user    >/dev/null 2>&1 || true
  # Use the PATH-resolved name so the registration survives Node version
  # switches (nvm, asdf) without re-pointing.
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
  tb ask "what's in here?"
  tb status

Inside Claude Code, three MCP tools are available from any folder under a vault:
  ${BOLD}read_wiki${RESET}, ${BOLD}list_wiki${RESET}, ${BOLD}search_wiki${RESET}

More:   tb help
Update: re-run this installer (idempotent).
Uninstall:
  rm -rf "$THOUGHTBASE_DIR" "$THOUGHTBASE_BIN/tb" "$THOUGHTBASE_BIN/thoughtbase-mcp"
  claude mcp remove thoughtbase 2>/dev/null || true
EOF
