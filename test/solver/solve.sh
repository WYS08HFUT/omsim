#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$ROOT/_dotnet_env.sh"

if [ ! -f "$ROOT/bin/Release/OpusSolver.dll" ] || [ ! -f "$ROOT/bin/Release/SolutionVerifier.dll" ] || [ ! -x "$ROOT/bin/Release/SolutionVerifier" ]; then
  "$ROOT/build.sh" >/dev/null
fi

# Run OpusSolver via the dotnet CLI. Generated .solution files are verified
# automatically by the bundled SolutionVerifier (omsim libverify).
exec "$DOTNET_BIN" "$ROOT/bin/Release/OpusSolver.dll" "$@"
