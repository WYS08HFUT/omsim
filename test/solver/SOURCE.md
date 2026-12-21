# OpusSolver reference copy (`omsim/test/solver`)

Copied from the sibling repository `OpusSolver` (commit `fdedd3f`, "Update version to 3.0.0")
as a reference implementation for a staged Opus Magnum solver.

## Tech stack

- C# / .NET 8.0 (`OpusSolver.sln`, `OpusSolver/OpusSolver.csproj`)
- `lp_solve` 5.5.2.11 via `LPSolve/` (P/Invoke wrapper) and `ThirdParty/lp_solve-5.5.2.11/`
- `omsim` verifier (`libverify`) via `SolutionVerifier/` and `ThirdParty/omsim/`
- Tests: `OpusSolver.Tests/` (xUnit/NUnit style project; see csproj)
- Helper CLI: `CollateBestSolutions/`

## Copied contents

- `OpusSolver/` — complete solver source (`Puzzle/`, `Solution/`, `Solver/`, `IO/`, `Utils/`, `Verifier/`)
- `LPSolve/` — lp_solve binding (`LinearProgram.cs`, `NativeMethods.cs`, `Constants.cs`)
- `SolutionVerifier/` — validator calling omsim `libverify`
- `OpusSolver.Tests/`, `CollateBestSolutions/`
- `ThirdParty/` — lp_solve headers/libs and omsim `libverify` runtime
- `OpusSolver.sln`, `README.md`, `LICENSE.txt`, `.gitignore`, `.gitattributes`
- Linux/dotnet CLI helpers: `_dotnet_env.sh`, `build.sh`, `solve.sh`, `verify.sh`
- Upstream Windows wrappers `run.ps1`, `run.bat`, `analyze.ps1`, `analyze.bat` were removed (not used by the Linux/dotnet workflow).

Excluded from the copy: `.git/`, `images/`, and `test/` (the 9.6 MB puzzle/solution
fixtures already exist under `omsim/test/puzzle` and `omsim/test/solution`).

## Staged pipeline -> source files

1. **Recipe (配方)**: `OpusSolver/Solver/RecipeGenerator.cs`,
   `RecipeBuilder.cs`, `Recipe.cs`, `Reaction.cs`; integer linear equations via
   `LPSolve/LinearProgram.cs` (lp_solve), scale retries and waste relaxation in
   `RecipeBuilder.cs` (`FindFeasibleRecipes` / `SolveLinearProgram`).
2. **Processing order (处理顺序)**: `SolutionPlan.cs`, `RecipeOptions`/
   `SolutionParameterSet.cs`/`SolutionParameterRegistry.cs`,
   `Solver/Standard/Input/MoleculeDisassemblerFactory.cs` and
   `Solver/LowCost/Input/MoleculeDisassemblerFactory.cs`,
   `Solver/Standard/Output/MoleculeAssemblerFactory.cs` and
   `Solver/LowCost/Output/MoleculeAssemblerFactory.cs`.
3. **Execution flow (执行流程)**: `ElementPipeline.cs`,
   `ElementGenerator.cs`, `ElementGenerators/*` (InputGenerator, OutputGenerator,
   MetalProjector, MetalPurifier, SaltGenerator, buffers, etc.),
   `Command.cs`, `CommandSequence.cs`.
4. **Arm programming (机械臂程序)**: `AtomGenerator.cs`,
   `Solver/Standard/SolutionBuilder.cs`, `Solver/LowCost/SolutionBuilder.cs`,
   `Solver/LowCost/ArmController.cs`, `ArmPathFinder.cs` (modified A*),
   `GridState.cs`, `RotationalCollisionDetector.cs`, `TrackPathBuilder.cs`,
   `ArmArea.cs`, `AtomBuffer*.cs`, `CommandSequence.cs`, `ProgramBuilder.cs`,
   `ProgramWriter.cs`.
5. **Output and verify (输出并验证)**: `IO/SolutionWriter.cs`,
   `Solution/` (`Solution.cs`, `Arm.cs`, `Glyph.cs`, `Track.cs`, `Program.cs`,
   `Metrics.cs`), `GeneratedSolution.cs`, `Solver/Verifier/SolutionVerifier.cs`,
   and the standalone `SolutionVerifier/` project (omsim `libverify`).

## Linux / dotnet CLI build & verification (no Visual Studio)

The copy has been made buildable/runnable with the plain .NET 8 CLI on Linux:

- `.NET 8 SDK` was installed locally at `~/.dotnet8` (`8.0.428`) for this
  workspace; `_dotnet_env.sh` locates it (or `DOTNET=/path/to/dotnet` or a
  `dotnet` on `PATH`).
- Native Linux libraries added under `ThirdParty/`:
  - `ThirdParty/lp_solve-linux/liblpsolve55.so` (Ubuntu `liblpsolve55-dev`
    5.5.2.14; API-compatible with the 5.5.2.11 headers)
  - `ThirdParty/omsim-linux/libverify.so` (copied from `omsim/libverify.so`)
- Cross-platform patches:
  - `LPSolve/NativeMethods.cs`: P/Invoke name `lpsolve55.dll` -> `lpsolve55`
    (resolves `lpsolve55.dll` on Windows / `liblpsolve55.so` on Linux)
  - `LPSolve/LPSolve.csproj` and `SolutionVerifier/SolutionVerifier.csproj` copy
    the native libraries for the current platform into `bin/Release`
  - `OpusSolver/Verifier/SolutionVerifier.cs`: launches `SolutionVerifier.exe`
    on Windows, `SolutionVerifier` apphost on Linux/macOS
  - `OpusSolver/App.config`: log path uses forward slash (`log/OpusSolver.log`)

Scripts (all use the dotnet CLI; no `.sln` / Visual Studio required):

```bash
cd omsim/test/solver
./build.sh          # dotnet build OpusSolver.csproj + SolutionVerifier.csproj -> bin/Release
./solve.sh ../puzzle/campaign/ch1-and-prologue/P010.puzzle --solver standard \
    --output /tmp/out --report /tmp/out/report.csv
./verify.sh ../puzzle/campaign/ch1-and-prologue/P010.puzzle /tmp/out/P010_Standard.solution
```

### Verification results (2026-12-21)

- `standard` solver: **9/9** campaign `ch1-and-prologue` puzzles solved and
  verified internally (`P007`–`P015`), e.g.
  - `P009`: cost 145, cycles 65, area 36, instructions 36
  - `P010`: cost 120, cycles 146, area 29, instructions 56
  - `P015`: cost 710, cycles 657, area 163, instructions 520
- `lowcost` solver: `P009` solved and verified
  (cost 55, cycles 127, area 29, instructions 22); `P015` reports the known
  low-cost limitation (more than 1 complex reagent).
- Independent verification: `SolutionVerifier --batch` reports `SUCCESS:
  <cost>/<cycles>/<area>/<instructions>` for all 9 generated solutions, and
  `omsim/omsim -p <puzzle> <solution>` accepts them
  (e.g. P010: `120g/56i@0 146c/29a@V`).
