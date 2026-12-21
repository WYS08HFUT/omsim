// Offline board rendering. The encoder runs independently of the browser's
// animation clock, zoom, screen resolution and currently visible trace page.
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import "./molecule.js";
import "./solution.js";
import "./renderer.js";

const { OMVisual: V, OMSolution: S, OMRenderer: R } = globalThis;
const FPS = 60, WIDTH = 1920, HEIGHT = 1080;

function escapeXml(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

// Only the SVG operations used by renderer.js. Keep the element tree between
// frames so the grid, rails and input/output zones need only be drawn once.
class SvgNode {
  constructor(tag, attrs = {}) {
    this.tag = tag;
    this.attrs = attrs;
    this.children = [];
    this.style = {};
    this.classList = new Set((attrs.class || "").split(" "));
    this.classList.toggle = (key, on) => on ? this.classList.add(key) : this.classList.delete(key);
    this.classList.remove = key => this.classList.delete(key);
  }
  get firstChild() { return this.children[0]; }
  appendChild(el) { this.children.push(el); }
  removeChild(el) { this.children.splice(this.children.indexOf(el), 1); }
  setAttribute(k, v) { this.attrs[k] = v; }

  xml(parent) {
    const tag = this.tag;
    if (tag === "title" || this.classList.has("hidden") || this.style.display === "none") return "";
    const a = { ...this.attrs };
    if (tag === "text") {
      // Retain only atom symbols and glyph icons, including wheel symbols.
      if (a["paint-order"]) return "";
      a["font-family"] = "DejaVu Sans, sans-serif";
      if (parent.classList.has("glyph-station")) {
        a["fill-opacity"] = 0.83;
        a["font-size"] = 28;
        a.y += 1.2;
      }
    }
    // Inline the trace-specific styles normally supplied by styles.css.
    if (this.classList.has("ghost-mol")) {
      if (parent.classList.has("input")) return "";
      a.opacity = 0.15;
    }
    if (tag === "polygon") a["fill-opacity"] = 0.04;
    if (this.classList.has("glyph-origin") && parent.classList.has("active")) {
      Object.assign(a, { stroke: "#fff", "stroke-width": 3.6, "stroke-opacity": 1, "fill-opacity": 0.34 });
    }
    // librsvg ignores pathLength. Convert the jaw angles to arc lengths.
    if (a.pathLength) {
      const scale = 2 * Math.PI * a.r / a.pathLength;
      a["stroke-dasharray"] = a["stroke-dasharray"].split(" ").map(n => n * scale).join(" ");
      delete a.pathLength;
    }
    let start = "<" + tag;
    for (const [key, value] of Object.entries(a)) {
      if (value == null || value === "" || key === "class" || key === "pointer-events") continue;
      start += ' ' + key + '="' + escapeXml(value) + '"';
    }
    const body = escapeXml(this.textContent || "") + this.children.map(c => c.xml(this)).join("");
    return body ? start + ">" + body + "</" + tag + ">" : start + "/>";
  }
}

function camera(scene) {
  const H = scene.hexSize;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  function include({ x, y }) {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  for (const s of scene.stations.concat(scene.tracks)) {
    for (const c of s.cells) include(V.cellToPixel(c, H));
  }
  for (const zone of scene.inputZones.concat(scene.outputZones)) {
    for (const a of zone.atoms) include(V.cellToPixel(a.cell, H));
  }
  for (const f of scene.trace.frames) {
    for (const [u, v] of f.atoms) include(V.axialToPixel(u, v, H));
    for (const arm of S.getArmRenderStates(scene, f.cycle, 0)) {
      include(arm.basePx);
      arm.grabbers.forEach(include);
      arm.wheelAtoms.forEach(include);
    }
    // Long molecules can swing outside the rectangle of their end points.
    for (const m of f.moves || []) {
      if (!m.rotation) continue;
      const [u, v] = m.center;
      for (const [x, y] of m.atoms) {
        const d = V.rotateOffset(V.axialSub({ u: x, v: y }, { u, v }), -m.rotation / 2);
        include(V.axialToPixel(u + d.u, v + d.v, H));
      }
    }
  }
  const pad = 1.75 * H;
  const h = Math.max(bottom - top + 2 * pad, (right - left + 2 * pad) * HEIGHT / WIDTH);
  const w = h * WIDTH / HEIGHT;
  const x = (left + right - w) / 2, y = (top + bottom - h) / 2;
  if (!Number.isFinite(h)) throw new Error("The solution has no visible board.");
  // Extend the hex grid all the way to the edges of the 16:9 view.
  const a = V.pixelToAxial(x, y + h, H), b = V.pixelToAxial(x + w, y, H);
  const bounds = { minU: a.u - 2, maxU: b.u + 2, minV: b.v - 2, maxV: a.v + 2 };
  return { x, y, w, h, bounds };
}

export function videoBoard(scene) {
  const { x, y, w, h, bounds } = camera(scene);
  const container = new SvgNode("div");
  const renderer = R.createRenderer(container, (tag, attrs) => new SvgNode(tag, attrs));
  renderer.setScene({ ...scene, axialBounds: bounds });
  const layers = renderer.svg.firstChild.children;
  const fixed = layers.filter(l => ["layer-grid", "layer-tracks", "layer-io"].includes(l.attrs.class));
  const moving = layers.filter(l => !fixed.includes(l));
  const svg = content => `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="${x} ${y} ${w} ${h}">${content}</svg>`;
  const fill = id => `<rect x="${x - 1}" y="${y - 1}" width="${w + 2}" height="${h + 2}" fill="url(#${id})"/>`;
  const background = svg(`<defs>
    <radialGradient id="sky" cx=".5" cy=".41" r=".57">
      <stop stop-color="#172540"/><stop offset=".85" stop-color="#080e1c"/><stop offset="1" stop-color="#070c18"/>
    </radialGradient>
    <radialGradient id="edge" r=".68">
      <stop offset=".52" stop-color="#020714" stop-opacity="0"/><stop offset="1" stop-color="#020714" stop-opacity=".65"/>
    </radialGradient>
  </defs>` + fill("sky") + fixed[0].xml() + fill("edge") + fixed.slice(1).map(l => l.xml()).join(""));
  return {
    background,
    frame(cycle, fraction) {
      renderer.render(cycle, fraction);
      return svg(moving.map(l => l.xml()).join(""));
    },
  };
}

// A repeated instruction tape alone doesn't imply repeated chemistry.
// Only reuse video after comparing all poses, atoms, bonds, motions and
// delivery highlights. Leave the initial six cycles of history separate.
export function videoPlan(scene) {
  const { totalCycles: end, tapePeriod: period, trace, arms } = scene;
  const start = 6;
  const full = { ranges: [[0, end]], order: [0] };
  if (!period || end < start + 2 * period) return full;
  const delivered = new Map();
  for (const { cycle, index } of trace.outputs) {
    if (!delivered.has(cycle)) delivered.set(cycle, []);
    delivered.get(cycle).push(index);
  }
  for (let i = period; i <= end; ++i) {
    const a = trace.frames[i], b = trace.frames[i - period];
    if (!isDeepStrictEqual([a.atoms, a.grips, a.disjoint, a.moves || [], delivered.get(i)],
                           [b.atoms, b.grips, b.disjoint, b.moves || [], delivered.get(i - period)])) return full;
    for (const arm of arms) {
      if (!isDeepStrictEqual(S.getArmStateAtFrame(arm, i), S.getArmStateAtFrame(arm, i - period)) ||
          S.getArmInstructionAt(scene, arm, i) !== S.getArmInstructionAt(scene, arm, i - period)) return full;
    }
  }
  const rest = (end - start) % period;
  const ranges = [[0, start], [start, start + period]], order = [0];
  if (rest) ranges.splice(1, 1, [start, start + rest], [start + rest, start + period]);
  for (let i = start; i < end; i += period) {
    order.push(1);
    if (rest && i + period <= end) order.push(2);
  }
  return { ranges, order };
}

async function ffmpeg(dir, args, signal, input) {
  signal.throwIfAborted();
  const child = spawn("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", ...args], {
    cwd: dir, signal, stdio: [input ? "pipe" : "ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", chunk => { errors = (errors + chunk).slice(-2000); });
  const done = new Promise((resolve, reject) => {
    child.on("error", e => reject(e.code === "ENOENT" ? new Error("Install FFmpeg with librsvg and libx264 to export MP4.") : e));
    child.on("close", code => code === 0 ? resolve() : reject(new Error(errors.trim() || "FFmpeg stopped unexpectedly.")));
  });
  try {
    await Promise.all([done, input && pipeline(input, child.stdin, { signal })]);
  } catch (err) {
    child.kill();
    if (err.code === "EPIPE") await done;
    throw err;
  }
}

export async function exportVideo(scene, dir, speed, signal, progress) {
  const { frames } = scene.trace;
  const end = scene.totalCycles;
  if (!end || frames.length !== end + 1 ||
      frames.some((f, i) => f.cycle !== i || !f.grips || (i && !Array.isArray(f.moves)))) {
    throw new Error("A complete, consecutive object trace is required. Check the solution and rebuild omsim-trace.");
  }
  const board = videoBoard(scene);
  await writeFile(dir + "/board.svg", board.background);
  const { ranges, order } = videoPlan(scene);
  // Always finish on the actual solved board, including its delivery flash.
  order.push(ranges.length);
  ranges.push([end, end + speed / 2]);
  const perCycle = FPS / speed;
  const total = ranges.reduce((n, [a, b]) => n + (b - a) * perCycle, 0);
  // FFmpeg's image2pipe needs fixed byte boundaries for SVG. Reserve room
  // for appearing/disappearing atoms, their bonds, rings and motion trails.
  const peak = frames.reduce((n, f) => Math.max(n, f.atoms.length), 0);
  const size = Buffer.byteLength(board.frame(0, 0)) + 8192 * (1 + scene.arms.length) + 4096 * peak;
  let count = 0, last = 0;
  function* packets(from, to) {
    for (let n = from * perCycle; n < to * perCycle; n++) {
      const xml = board.frame(Math.min(end, Math.floor(n / perCycle)), (n % perCycle) / perCycle);
      if (Buffer.byteLength(xml) > size) throw new Error("Board frame exceeds the SVG packet size.");
      const packet = Buffer.alloc(size, 32);
      packet.write(xml);
      yield packet;
      const pct = Math.floor(++count * 99 / total);
      if (pct !== last) {
        progress(pct);
        last = pct;
      }
    }
  }
  for (const [i, [from, to]] of ranges.entries()) {
    await ffmpeg(dir, [
      "-framerate", String(FPS), "-i", "board.svg",
      "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "librsvg", "-frame_size", String(size), "-i", "pipe:0",
      "-filter_complex", "[0:v]loop=-1:1:0[bg];[bg][1:v]overlay=shortest=1:format=rgb:alpha=premultiplied,scale=out_color_matrix=bt709,format=yuv420p",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "15", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
      `${i}.mp4`,
    ], signal, packets(from, to));
  }
  // MP4 container durations may be rounded to milliseconds. Specify every
  // boundary in microseconds from the running frame count to avoid drift.
  let elapsed = 0;
  const parts = order.map(i => {
    const [from, to] = ranges[i];
    const before = Math.round(elapsed * 1e6 / FPS);
    elapsed += (to - from) * perCycle;
    const duration = Math.round(elapsed * 1e6 / FPS) - before;
    return `file ${i}.mp4\nduration ${(duration / 1e6).toFixed(6)}\n`;
  });
  await writeFile(dir + "/parts.txt", parts.join(""));
  await ffmpeg(dir, ["-f", "concat", "-i", "parts.txt", "-c", "copy", "-movflags", "+faststart", "video.mp4"], signal);
}
