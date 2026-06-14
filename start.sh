#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if command -v cygpath >/dev/null 2>&1; then
    SCRIPT_PATH="$(cygpath -w "$SCRIPT_DIR/start.ps1")"
else
    SCRIPT_PATH="$SCRIPT_DIR/start.ps1"
fi

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$SCRIPT_PATH" "$@"
