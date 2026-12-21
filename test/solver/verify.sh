#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$ROOT/_dotnet_env.sh"

if [ ! -f "$ROOT/bin/Release/SolutionVerifier.dll" ]; then
  "$ROOT/build.sh" >/dev/null
fi

# Verify one solution:  verify.sh <puzzle.puzzle> <solution.solution>
# Or verify a batch:    verify.sh --batch list.txt  (lines: puzzle;solution)
exec "$DOTNET_BIN" "$ROOT/bin/Release/SolutionVerifier.dll" "$@"
