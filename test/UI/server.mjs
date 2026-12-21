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
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import "./molecule.js";
import "./solution.js";
import { exportVideo } from "./video.mjs";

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
const TRACE_BIN = path.join(OMSIM_ROOT, "omsim-trace");
const traceCache = new Map();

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

// --------------------------------------------------------------- trace
function runTraceProcess(puzzlePath, solutionPath, maxFrames = 1200, startCycle = null, signal) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(TRACE_BIN)) {
      reject(new Error("omsim-trace helper not found; run `make omsim-trace` in the omsim root"));
      return;
    }
    const args = [puzzlePath, solutionPath, String(maxFrames)];
    if (startCycle != null) {
      const start = Number(startCycle);
      if (!Number.isSafeInteger(start) || start < 0) throw new Error("invalid start_cycle");
      args.push(String(start));
    }
    const child = spawn(TRACE_BIN, args, { signal, stdio: ["ignore", "pipe", "pipe"] });
    const outChunks = [];
    const errChunks = [];
    child.stdout.on("data", (d) => outChunks.push(d));
    child.stderr.on("data", (d) => errChunks.push(d));
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`omsim-trace exited with code ${code}: ${Buffer.concat(errChunks).toString("utf8").trim()}`));
        return;
      }
      resolve(Buffer.concat(outChunks).toString("utf8"));
    });
  });
}

async function getTraceForPaths(puzzlePath, solutionPath, maxFrames, startCycle) {
  const key = [solutionPath, puzzlePath, maxFrames, startCycle].join("|");
  if (traceCache.has(key)) return traceCache.get(key);
  const json = await runTraceProcess(puzzlePath, solutionPath, maxFrames, startCycle);
  // A single long solution can span many windows.
  if (traceCache.size >= 8) traceCache.delete(traceCache.keys().next().value);
  traceCache.set(key, json);
  return json;
}

function readRequestBody(req, limitBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// The same input selection is used by playback and video export. Uploaded
// files stay in the request's private directory, never in the solution library.
function resolveInput(name, root, active) {
  if (!name && !active) throw new Error("Missing file path");
  const file = path.resolve(root, name || active);
  if (file !== active && !fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep)) {
    throw new Error("File outside the library");
  }
  return file;
}

function inputFiles(body, dir, active, explicitPuzzle) {
  let solutionPath, puzzlePath;
  if (body.solution_bytes_base64) {
    solutionPath = path.join(dir, "upload.solution");
    fs.writeFileSync(solutionPath, Buffer.from(body.solution_bytes_base64, "base64"));
  } else {
    if (!body.path) throw new Error("Missing solution");
    solutionPath = resolveInput(body.path, SOLUTION_ROOT, active?.solution_path);
  }
  if (body.puzzle_bytes_base64) {
    puzzlePath = path.join(dir, "upload.puzzle");
    fs.writeFileSync(puzzlePath, Buffer.from(body.puzzle_bytes_base64, "base64"));
  } else if (body.puzzle_path) {
    puzzlePath = resolveInput(body.puzzle_path, PUZZLE_ROOT, active?.puzzle_path || explicitPuzzle);
  } else {
    const solution = OMSolution.parseSolutionBytes(fs.readFileSync(solutionPath));
    puzzlePath = findPuzzlePathForStem(solution.puzzle, explicitPuzzle);
    if (!puzzlePath) throw new Error("Missing matching puzzle");
  }
  return { solutionPath, puzzlePath };
}

let exporting = false;
const downloads = new Map();

async function handleExport(req, res, active, explicitPuzzle) {
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return sendJson(res, 415, { error: "Expected a JSON export request" });
  }
  if (exporting) return sendJson(res, 409, { error: "An MP4 export is already running." });
  exporting = true;
  const controller = new AbortController();
  res.on("close", () => { if (!res.writableEnded) controller.abort(); });
  let dir;
  const update = value => res.write(JSON.stringify(value) + "\n");
  try {
    const body = JSON.parse(await readRequestBody(req));
    if (!Number.isInteger(body.speed) || body.speed < 1 || body.speed > 6) throw new Error("Invalid playback speed");
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "omsim-video-"));
    const { solutionPath, puzzlePath } = inputFiles(body, dir, active, explicitPuzzle);
    const solution = OMSolution.parseSolutionBytes(fs.readFileSync(solutionPath));
    const puzzle = OMVisual.parsePuzzleBytes(fs.readFileSync(puzzlePath));
    if (OMSolution.isProduction(solution, puzzle)) throw new Error("Production puzzles are unsupported.");
    const scene = OMSolution.buildScene(solution, puzzle);
    if (!scene.totalCycles) throw new Error("This solution has no cycles to export.");
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    update({ progress: 0 });
    const { signal } = controller;
    scene.trace = JSON.parse(await runTraceProcess(puzzlePath, solutionPath, scene.totalCycles, 0, signal));
    await exportVideo(scene, dir, body.speed, signal, progress => update({ progress }));
    signal.throwIfAborted();
    // Let the browser download directly to disk, even for very long runs.
    const url = "/api/export/" + randomUUID();
    const folder = dir;
    const file = path.join(folder, "video.mp4");
    const size = fs.statSync(file).size;
    for (const entry of fs.readdirSync(folder)) {
      if (entry !== "video.mp4") fs.unlinkSync(path.join(folder, entry));
    }
    downloads.set(url, { file, size });
    setTimeout(() => {
      downloads.delete(url);
      fs.rm(folder, { recursive: true, force: true }, () => {});
    }, 15 * 60 * 1000).unref();
    dir = null;
    update({ url });
  } catch (err) {
    if (!res.destroyed) {
      if (res.headersSent) update({ error: err.message });
      else sendJson(res, 400, { error: err.message });
    }
  } finally {
    if (dir) fs.rm(dir, { recursive: true, force: true }, () => {});
    if (!res.writableEnded) res.end();
    exporting = false;
  }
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

  const server = http.createServer(async (req, res) => {
    const headOnly = req.method === "HEAD";
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      send(res, 400, "text/plain; charset=utf-8", "Bad request");
      return;
    }
    const pathname = url.pathname;
    if (req.method === "POST" && pathname === "/api/export") {
      return handleExport(req, res, data, opts.puzzle);
    }
    if (req.method === "POST" && pathname === "/api/trace") {
      let tmpDir = null;
      try {
        const body = JSON.parse(await readRequestBody(req));
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omsim-trace-"));
        const { solutionPath, puzzlePath } = inputFiles(body, tmpDir, data, opts.puzzle);
        const maxFrames = Number(body.max_frames) || 1200;
        const json = await runTraceProcess(puzzlePath, solutionPath, maxFrames, body.start_cycle);
        send(res, 200, "application/json; charset=utf-8", json, headOnly);
      } catch (err) {
        sendJson(res, 500, { error: err.message }, false);
      } finally {
        if (tmpDir) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      }
      return;
    }
    if (req.method !== "GET" && !headOnly) {
      send(res, 405, "text/plain; charset=utf-8", "Method not allowed");
      return;
    }
    if (downloads.has(pathname)) {
      const { file, size } = downloads.get(pathname);
      res.writeHead(200, {
        "Content-Type": "video/mp4", "Content-Length": size,
        "Cache-Control": "no-store", "Content-Disposition": "attachment",
      });
      if (headOnly) res.end();
      else await pipeline(fs.createReadStream(file), res).catch(() => res.destroy());
      return;
    }
    if (pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === "/payload.json") {
      send(res, data ? 200 : 404, "application/json; charset=utf-8", jsonBody, headOnly);
      return;
    }
    if (pathname === "/api/trace") {
      try {
        const rawPath = url.searchParams.get("path");
        const target = resolveInput(rawPath, SOLUTION_ROOT, data?.solution_path);
        const payload = loadSolutionPayload(target, opts.puzzle);
        const maxFrames = Number(url.searchParams.get("max_frames")) || 1200;
        const json = await getTraceForPaths(payload.puzzle_path, target, maxFrames, url.searchParams.get("start_cycle"));
        send(res, 200, "application/json; charset=utf-8", json, headOnly);
      } catch (err) {
        sendJson(res, 400, { error: err.message }, headOnly);
      }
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

  process.on("exit", () => {
    for (const { file } of downloads.values()) {
      try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* already removed */ }
    }
  });
  process.on("SIGINT", () => {
    console.log("\nStopping visualizer...");
    server.close(() => process.exit(0));
  });
}

main();
