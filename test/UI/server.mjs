#!/usr/bin/env node
/**
 * Local web server for the Opus Magnum solution hex visualizer
 * (omsim official .puzzle / .solution formats only; non-production puzzles).
 *
 * Usage:
 *   node server.mjs
 *   node server.mjs --solution ../solution/.../some.solution
 *   node server.mjs --input ../solution/.../some.solution --puzzle ../puzzle/.../P010.puzzle
 *   node server.mjs --solution some.solution --export-html some.html
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));

function findOmsimRoot() {
  const candidates = [
    path.resolve(APP_DIR, "../.."),          // omsim/test/UI -> omsim
    path.resolve(APP_DIR, "../../../omsim"), // project/Opus_Magnum_sim/app_ui -> omsim
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "test", "solution")) &&
        fs.existsSync(path.join(c, "test", "puzzle"))) {
      return c;
    }
  }
  return candidates[0];
}

const OMSIM_ROOT = findOmsimRoot();
const PUZZLE_ROOT = path.resolve(OMSIM_ROOT, "test/puzzle");
const SOLUTION_ROOT = path.resolve(OMSIM_ROOT, "test/solution");

await import(pathToFileURL(path.join(APP_DIR, "molecule.js")).href);
await import(pathToFileURL(path.join(APP_DIR, "solution.js")).href);
const OMVisual = globalThis.OMVisual;
const OMSolution = globalThis.OMSolution;

const ARM_PART_NAMES = new Set(["arm1", "arm2", "arm3", "arm6", "piston", "baron", "ravari"]);

function parseArgs(argv) {
  const opts = {
    input: null,
    puzzle: null,
    host: "127.0.0.1",
    port: 8000,
    noBrowser: false,
    exportHtml: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === "--input" || arg === "-i" || arg === "--solution" || arg === "-s") {
      opts.input = path.resolve(next());
    } else if (arg === "--puzzle" || arg === "-p") {
      opts.puzzle = path.resolve(next());
    } else if (arg === "--host") {
      opts.host = next();
    } else if (arg === "--port") {
      const port = Number(next());
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error("--port must be an integer between 0 and 65535");
      }
      opts.port = port;
    } else if (arg === "--no-browser") {
      opts.noBrowser = true;
    } else if (arg === "--export-html") {
      opts.exportHtml = path.resolve(next());
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function walkFiles(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, ext, out);
    else if (ent.name.toLowerCase().endsWith(ext)) out.push(p);
  }
  return out;
}

// --------------------------------------------------------- puzzle matching
let puzzleIndexCache = null;
function getPuzzleIndex() {
  if (puzzleIndexCache) return puzzleIndexCache;
  const map = new Map();
  for (const file of walkFiles(PUZZLE_ROOT, ".puzzle")) {
    const stem = path.basename(file, ".puzzle");
    if (!map.has(stem)) map.set(stem, file);
  }
  puzzleIndexCache = map;
  return map;
}

const puzzleDataCache = new Map();
function parsePuzzleCached(puzzlePath) {
  if (puzzleDataCache.has(puzzlePath)) return puzzleDataCache.get(puzzlePath);
  const data = OMVisual.parsePuzzleBytes(fs.readFileSync(puzzlePath));
  puzzleDataCache.set(puzzlePath, data);
  return data;
}

function findPuzzlePathForStem(stem, explicitPuzzle) {
  if (explicitPuzzle && fs.existsSync(explicitPuzzle)) return explicitPuzzle;
  const idx = getPuzzleIndex();
  if (idx.has(stem)) return idx.get(stem);
  return null;
}

// ------------------------------------------------------- solution loading
function loadSolutionPayload(filePath, explicitPuzzle) {
  if (path.extname(filePath).toLowerCase() === ".json") {
    throw new Error(
      "JSON solver/plan results are not supported in omsim/test/UI; " +
        "provide an official .solution file (matched .puzzle found under omsim/test/puzzle or via --puzzle)."
    );
  }
  if (!fs.existsSync(filePath)) throw new Error(`Solution file not found: ${filePath}`);
  let solution;
  try {
    solution = OMSolution.parseSolutionBytes(fs.readFileSync(filePath));
  } catch (err) {
    throw new Error(`Invalid .solution file ${filePath}: ${err.message}`);
  }
  if (OMSolution.isProduction(solution, null)) {
    throw new Error(
      `Production solution "${solution.name}" is not supported ` +
        "(contains out-rep / pipe parts)."
    );
  }
  const puzzlePath = findPuzzlePathForStem(solution.puzzle, explicitPuzzle);
  if (!puzzlePath) {
    throw new Error(
      `Could not find matching puzzle "${solution.puzzle}.puzzle" under ${PUZZLE_ROOT}`
    );
  }
  const puzzleData = parsePuzzleCached(puzzlePath);
  if (puzzleData.production) {
    throw new Error(
      `Puzzle "${solution.puzzle}" is a production puzzle; production solutions are not supported.`
    );
  }
  return {
    kind: "solution",
    source: filePath,
    solution_path: filePath,
    puzzle_path: puzzlePath,
    puzzle_stem: solution.puzzle,
    solution_data: solution,
    puzzle_data: puzzleData,
  };
}

// ------------------------------------------------ non-production solution list
let solutionListCache = null;
function listNonProductionSolutions() {
  if (solutionListCache) return solutionListCache;
  const results = [];
  const files = walkFiles(SOLUTION_ROOT, ".solution");
  const puzzleIdx = getPuzzleIndex();
  for (const file of files) {
    let sol;
    try {
      sol = OMSolution.parseSolutionBytes(fs.readFileSync(file));
    } catch {
      continue;
    }
    if (sol.hasProductionParts) continue;
    const puzzlePath = puzzleIdx.get(sol.puzzle);
    if (!puzzlePath) continue;
    let puz;
    try {
      puz = parsePuzzleCached(puzzlePath);
    } catch {
      continue;
    }
    if (puz.production) continue;
    const rel = path.relative(SOLUTION_ROOT, file).split(path.sep).join("/");
    const m = sol.metrics || {};
    results.push({
      path: rel,
      puzzle: sol.puzzle,
      name: sol.name,
      solved: sol.solved,
      cycles: m.cycles != null ? m.cycles : null,
      cost: m.cost != null ? m.cost : null,
      area: m.area != null ? m.area : null,
      instructions: m.instructions != null ? m.instructions : null,
      parts: sol.parts.length,
      arms: sol.parts.filter((p) => ARM_PART_NAMES.has(p.name)).length,
    });
  }
  results.sort((a, b) => a.path.localeCompare(b.path));
  solutionListCache = results;
  return results;
}

// ------------------------------------------------------------- static assets
function readAssets() {
  return {
    html: fs.readFileSync(path.join(APP_DIR, "index.html"), "utf8"),
    css: fs.readFileSync(path.join(APP_DIR, "styles.css"), "utf8"),
    moleculeJs: fs.readFileSync(path.join(APP_DIR, "molecule.js"), "utf8"),
    solutionJs: fs.readFileSync(path.join(APP_DIR, "solution.js"), "utf8"),
    rendererJs: fs.readFileSync(path.join(APP_DIR, "renderer.js"), "utf8"),
    appJs: fs.readFileSync(path.join(APP_DIR, "app.js"), "utf8"),
  };
}

function encodeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(new RegExp(String.fromCharCode(8232), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(8233), "g"), "\\u2029");
}

function inlineScript(source) {
  return "<script>\n" + source.replace(/<\/script/gi, "<\\/script") + "\n</script>";
}

function buildStandaloneHtml(assets, data, inputPath) {
  const payload = { ...data, input_path: inputPath };
  const dataScript =
    "<script>window.__SOLUTION_DATA__ = " +
    encodeJsonForScript(payload) +
    ";</script>";

  let html = assets.html.replace(
    '<link rel="stylesheet" href="styles.css">',
    () => "<style>\n" + assets.css + "\n</style>"
  );
  html = html.replace(
    '<script src="molecule.js"></script>',
    () => dataScript + "\n" + inlineScript(assets.moleculeJs)
  );
  html = html.replace(
    '<script src="solution.js"></script>',
    () => inlineScript(assets.solutionJs)
  );
  html = html.replace(
    '<script src="renderer.js"></script>',
    () => inlineScript(assets.rendererJs)
  );
  html = html.replace(
    '<script src="app.js"></script>',
    () => inlineScript(assets.appJs)
  );
  return html;
}

function openBrowser(url) {
  let command;
  let args;
  if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", url];
  } else {
    command = "xdg-open";
    args = [url];
  }
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // best effort
  }
}

function send(res, status, contentType, body, headOnly = false) {
  const length = Buffer.byteLength(body);
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": length,
    "Cache-Control": "no-store",
  });
  if (headOnly) res.end();
  else res.end(body);
}

function sendJson(res, status, value, headOnly = false) {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(value), headOnly);
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
  if (opts.help) {
    console.log(
      "Usage: node server.mjs [--solution file.solution] [--input file.solution] " +
        "[--puzzle P.puzzle] [--host 127.0.0.1] [--port 8000] [--no-browser] " +
        "[--export-html out.html]"
    );
    return;
  }

  let data = null;
  let assets;
  let loadError = null;
  try {
    assets = readAssets();
    if (opts.input) {
      data = loadSolutionPayload(opts.input, opts.puzzle);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  if (opts.exportHtml) {
    if (!data) {
      console.error("Error: --export-html requires --solution/--input file.solution");
      process.exit(1);
    }
    const html = buildStandaloneHtml(assets, data, opts.input);
    fs.mkdirSync(path.dirname(opts.exportHtml), { recursive: true });
    fs.writeFileSync(opts.exportHtml, html, "utf8");
    console.log(`Exported standalone visualizer page to ${opts.exportHtml}`);
    return;
  }

  const payload = data
    ? { ...data, input_path: opts.input }
    : { error: "No solution loaded" };
  const jsonBody = JSON.stringify(payload);

  const staticRoutes = {
    "/": ["text/html; charset=utf-8", assets.html],
    "/index.html": ["text/html; charset=utf-8", assets.html],
    "/styles.css": ["text/css; charset=utf-8", assets.css],
    "/molecule.js": ["text/javascript; charset=utf-8", assets.moleculeJs],
    "/solution.js": ["text/javascript; charset=utf-8", assets.solutionJs],
    "/renderer.js": ["text/javascript; charset=utf-8", assets.rendererJs],
    "/app.js": ["text/javascript; charset=utf-8", assets.appJs],
  };

  const server = http.createServer((req, res) => {
    const headOnly = req.method === "HEAD";
    if (req.method !== "GET" && !headOnly) {
      send(res, 405, "text/plain; charset=utf-8", "Method not allowed");
      return;
    }
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      send(res, 400, "text/plain; charset=utf-8", "Bad request");
      return;
    }
    const pathname = url.pathname;
    if (pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === "/payload.json") {
      send(res, data ? 200 : 404, "application/json; charset=utf-8", jsonBody, headOnly);
      return;
    }
    if (pathname === "/api/solutions") {
      try {
        const list = listNonProductionSolutions();
        send(res, 200, "application/json; charset=utf-8", JSON.stringify(list), headOnly);
      } catch (err) {
        sendJson(res, 500, { error: err.message }, headOnly);
      }
      return;
    }
    if (pathname === "/api/solution") {
      try {
        const rel = url.searchParams.get("path");
        if (!rel) throw new Error("missing ?path=");
        const target = path.resolve(SOLUTION_ROOT, rel);
        const rootWithSep = SOLUTION_ROOT.endsWith(path.sep) ? SOLUTION_ROOT : SOLUTION_ROOT + path.sep;
        if (!target.startsWith(rootWithSep)) throw new Error("path outside solution directory");
        const solutionPayload = loadSolutionPayload(target, opts.puzzle);
        sendJson(res, 200, { ...solutionPayload, input_path: target }, headOnly);
      } catch (err) {
        sendJson(res, 400, { error: err.message }, headOnly);
      }
      return;
    }
    const route = staticRoutes[pathname];
    if (route) {
      send(res, 200, route[0], route[1], headOnly);
    } else {
      send(res, 404, "text/plain; charset=utf-8", "Not found", headOnly);
    }
  });

  server.on("error", (err) => {
    console.error(`Error: cannot bind ${opts.host}:${opts.port}: ${err.message}`);
    process.exit(1);
  });

  server.listen(opts.port, opts.host, () => {
    const address = server.address();
    const host =
      typeof address === "object" && address && address.address
        ? address.address
        : opts.host;
    const port =
      typeof address === "object" && address ? address.port : opts.port;
    const url = `http://${host}:${port}/`;
    console.log(`Opus Magnum solution hex visualizer running at ${url}`);
    if (data) {
      console.log(`Loaded solution "${data.solution_data.name}" for puzzle ${data.puzzle_stem} from ${opts.input}`);
      console.log(`Matched puzzle file ${data.puzzle_path}`);
    } else {
      console.log("No initial solution loaded; pick one from the Solution library or pass --solution file.solution.");
    }
    console.log(`Puzzle root: ${PUZZLE_ROOT}`);
    console.log(`Solution library root: ${SOLUTION_ROOT}`);
    console.log("Press Ctrl+C to stop.");
    if (!opts.noBrowser) openBrowser(url);
  });

  process.on("SIGINT", () => {
    console.log("\nStopping visualizer...");
    server.close(() => process.exit(0));
  });
}

main();
