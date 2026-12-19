#!/bin/sh
# Install or remove the zero-patch Orca `qoder-cn` (`qoderclicn`) shim for Abyss.
# Keeps official signed Orca intact so auto-updates continue without re-patching.
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SOURCE_SHIM="$SCRIPT_DIR/bin/qoderclicn"
MARKER="abyss-orca-qoder-shim"
BIN_DIR="${ABYSS_SHIM_DIR:-$HOME/.local/bin}"
ACTION="install"
FORCE=0

usage() {
  cat <<'EOF'
Usage: integrations/orca/install-qoder-shim.sh [options]

Options:
  --bin-dir <dir>   Target directory for `qoderclicn` (default: ~/.local/bin)
  --uninstall       Remove an Abyss-managed `qoderclicn` shim
  --force           Overwrite an existing non-Abyss `qoderclicn` binary
  -h, --help        Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --bin-dir)
      shift
      [ "$#" -gt 0 ] || { echo "Missing value for --bin-dir" >&2; exit 2; }
      BIN_DIR="$1"
      ;;
    --uninstall)
      ACTION="uninstall"
      ;;
    --force)
      FORCE=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

TARGET="$BIN_DIR/qoderclicn"

is_managed_shim() {
  [ -f "$1" ] && grep -q "$MARKER" "$1" 2>/dev/null
}

if [ "$ACTION" = "uninstall" ]; then
  if [ ! -e "$TARGET" ] && [ ! -L "$TARGET" ]; then
    echo "No shim found at $TARGET"
    exit 0
  fi
  if is_managed_shim "$TARGET" || [ "$FORCE" -eq 1 ]; then
    rm -f "$TARGET"
    echo "Removed $TARGET"
    exit 0
  fi
  echo "Refusing to remove $TARGET: not an Abyss shim (pass --force to override)." >&2
  exit 1
fi

if [ ! -f "$SOURCE_SHIM" ]; then
  echo "Source shim not found: $SOURCE_SHIM" >&2
  exit 1
fi

if ! command -v abyss >/dev/null 2>&1 && [ ! -x "$SCRIPT_DIR/bin/abyss" ]; then
  echo "Warning: 'abyss' is not currently on PATH. Build/install Abyss or set ABYSS_BIN before launching from Orca." >&2
fi

if [ -e "$TARGET" ] || [ -L "$TARGET" ]; then
  if ! is_managed_shim "$TARGET" && [ "$FORCE" -ne 1 ]; then
    echo "Refusing to overwrite existing $TARGET (looks like a real Qoder CLI install; pass --force to override)." >&2
    exit 1
  fi
fi

# Also check if a different `qoderclicn` earlier in PATH would shadow the shim
if existing="$(command -v qoderclicn 2>/dev/null || true)"; then
  if [ -n "$existing" ] && [ "$existing" != "$TARGET" ] && ! is_managed_shim "$existing" && [ "$FORCE" -ne 1 ]; then
    echo "Refusing to install: another 'qoderclicn' already exists at $existing (pass --force to override)." >&2
    exit 1
  fi
fi

mkdir -p "$BIN_DIR"
cp "$SOURCE_SHIM" "$TARGET"
chmod 755 "$TARGET"

echo "Installed Abyss zero-patch Orca shim at: $TARGET"
echo ""
echo "In Orca:"
echo "  1. Open a new tab (+) and select 'Qoder CLI China' (routes directly to 'abyss')."
echo "  2. Official Orca auto-updates continue normally without re-patching Orca.app."
echo ""
echo "To remove later:"
echo "  $0 --uninstall --bin-dir \"$BIN_DIR\""
