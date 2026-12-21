#!/usr/bin/env bash
# Shared helper: locate a dotnet CLI without Visual Studio.
SOLVER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

find_dotnet() {
  if [ -n "${DOTNET:-}" ] && [ -x "${DOTNET}" ]; then
    printf '%s\n' "${DOTNET}"
    return 0
  fi
  local c
  for c in "$HOME/.dotnet8/dotnet" "$HOME/.dotnet/dotnet" "/usr/share/dotnet/dotnet" "$(command -v dotnet 2>/dev/null || true)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then
      printf '%s\n' "$c"
      return 0
    fi
  done
  echo "error: dotnet SDK 8.0 not found. Set DOTNET=/path/to/dotnet or install .NET 8 SDK." >&2
  return 1
}

DOTNET_BIN="$(find_dotnet)"
export DOTNET_ROOT="$(dirname "$(readlink -f "$DOTNET_BIN")")"
export PATH="$(dirname "$DOTNET_BIN"):$PATH"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
