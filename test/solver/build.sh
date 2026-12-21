#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$ROOT/_dotnet_env.sh"

# Build OpusSolver (pulls in LPSolve) and SolutionVerifier into bin/Release.
# Works on Linux/macOS/Windows with the .NET 8 SDK CLI; Visual Studio not needed.
"$DOTNET_BIN" build "$ROOT/OpusSolver/OpusSolver.csproj" -c Release -p:Platform=x64 --nologo "$@"
"$DOTNET_BIN" build "$ROOT/SolutionVerifier/SolutionVerifier.csproj" -c Release -p:Platform=x64 --nologo "$@"
