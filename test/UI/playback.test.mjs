import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";
import "./molecule.js";
import "./solution.js";
import "./renderer.js";
import { exportVideo, videoBoard, videoPlan } from "./video.mjs";

const { OMVisual: V, OMSolution: S, OMRenderer: R } = globalThis;
const root = fileURLToPath(new URL("../../", import.meta.url));
const airship = "105_Airship Fuel_R_I4_A_135G_1403C_34A_4I_8P.solution";
const water = "100_Stabilized Water_W2_80G_35C_9A_12I_7P.solution";
const powder = "102_Face Powder_R_I5_50G_184C_15A_5I_5P.solution";

async function load(name, start = 0, count = 1200, folder = "jinyou-archive") {
  const file = root + "test/solution/" + folder + "/" + name;
  const solution = S.parseSolutionBytes(readFileSync(file));
  const chapter = ["P026", "P024"].includes(solution.puzzle) ? "ch3" : "ch1-and-prologue";
  const puzzle = solution.puzzle === "OM2021_W7"
    ? root + "test/puzzle/tourney-2021/OM2021_W7.puzzle"
    : root + "test/puzzle/campaign/" + chapter + "/" + solution.puzzle + ".puzzle";
  const scene = S.buildScene(solution, V.parsePuzzleBytes(readFileSync(puzzle)));
  const { stdout } = await promisify(execFile)(root + "omsim-trace", [puzzle, file, String(count), String(start)]);
  scene.trace = JSON.parse(stdout);
  return { scene, frames: scene.trace.frames };
}

function close(a, b) {
  assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
}

function visible(transition, t) {
  return R.sampleTraceAtoms(transition, t).filter(a => a.opacity > 0);
}

test("long solution keeps Grab stationary and refills only after Track clears the input", async () => {
  const { scene, frames } = await load(airship);
  assert.equal(frames.length, 1201);
  assert.ok(frames.every((f, i) => f.cycle === i));
  const grab = R.buildTraceTransition(frames[0], frames[1]);
  const track = R.buildTraceTransition(frames[1], frames[2]);
  for (const t of [0, 0.1, 0.5, 0.75]) {
    assert.deepEqual(visible(grab, t).map(a => [a.u, a.v]), [[-2, 5]]);
    const carried = visible(track, t);
    assert.equal(carried.length, 1);
    close(carried[0].v, 5 - t);
    assert.deepEqual(V.cellToPixel(carried[0], scene.hexSize), S.getArmRenderStates(scene, 1, t)[0].grabbers[0]);
  }
  assert.equal(visible(track, 1).length, 2);
  const tail = await load(airship, 1200);
  assert.deepEqual(tail.frames[0].atoms, frames.at(-1).atoms);
  assert.equal(tail.frames.at(-1).cycle, scene.totalCycles);
  assert.ok(tail.frames.every((f, i) => f.cycle === 1200 + i));
});

test("Airship Fuel distinguishes empty grabs from successful later carries", async () => {
  const { scene, frames } = await load(airship);
  assert.equal(S.getCycleActions(scene, 4)[0].label, "empty grab");
  assert.equal(S.getArmRenderStates(scene, 5, 0)[0].grabbing, false);
  // Passing back over the input while closed does not acquire the new atom.
  assert.equal(S.getArmRenderStates(scene, 30, 0)[0].heldMask, 0);
  assert.equal(S.getArmRenderStates(scene, 33, 0)[0].heldMask, 1);
  assert.equal(S.nextAtomMove(scene.trace, 2), 34);
  assert.equal(S.nextAtomMove(scene.trace, 34), 62);
  assert.equal(S.nextAtomMove(scene.trace, 1163), 1202);
  assert.equal(S.skipEmptyTravel(scene.trace, 3), 32);
  const second = R.buildTraceTransition(frames[33], frames[34]);
  assert.deepEqual(visible(second, 0.5).map(a => [a.u, a.v]), [[-1.5, 3.5], [-2, 5]]);
  assert.deepEqual(visible(second, 1).map(a => [a.u, a.v]), [[-1, 3], [-2, 5]]);
});

test("skipping empty travel retains all 84 pickups, carries, drops and six deliveries", async () => {
  const pages = [await load(airship), await load(airship, 1200)];
  const seen = [], deliveries = [];
  for (const { scene, frames } of pages) {
    const trace = scene.trace;
    let cycle = frames[0].cycle;
    while (cycle < frames.at(-1).cycle) {
      cycle = S.skipEmptyTravel(trace, cycle);
      if (cycle === frames.at(-1).cycle) break;
      const before = S.traceFrameAt(trace, cycle);
      const after = S.traceFrameAt(trace, ++cycle);
      if (after.grips[0] !== before.grips[0]) seen.push(after.grips[0] ? "grab" : "release");
      if (after.moves.length) {
        const transition = R.buildTraceTransition(before, after);
        const [arm] = S.getArmRenderStates(scene, cycle - 1, 0.5);
        assert.equal(arm.grabbing, true);
        const atoms = visible(transition, 0.5).filter(a => a.origin);
        assert.equal(atoms.length, after.moves[0].atoms.length);
        const [u, v] = after.moves[0].atoms[0];
        const held = atoms.find(a => a.u === u - after.moves[0].delta[0] / 2 && a.v === v - after.moves[0].delta[1] / 2);
        assert.deepEqual(V.cellToPixel(held, scene.hexSize), arm.grabbers[0]);
        seen.push("move");
      }
      if (after.delivered !== before.delivered) deliveries.push([cycle, after.delivered]);
    }
  }
  assert.deepEqual(seen, Array(84).fill(["grab", "move", "release"]).flat());
  assert.deepEqual(deliveries, [[203, 1], [443, 2], [683, 3], [923, 4], [1163, 5], [1403, 6]]);
});

test("pivot holds the center fixed, swing carries the whole molecule around the base", async () => {
  const { scene, frames } = await load(powder, 21, 2);
  assert.deepEqual(frames[1].moves[0].center, [1, 0]);
  assert.deepEqual(frames[2].moves[0].center, [0, 1]);
  const pivot = R.buildTraceTransition(frames[0], frames[1]);
  const swing = R.buildTraceTransition(frames[1], frames[2]);
  for (const t of [0.1, 0.5, 0.75, 0.95]) {
    const [center, tip] = visible(pivot, t).filter(a => a.origin);
    close(center.u, 1);
    close(center.v, 0);
    const p = V.cellToPixel(center, scene.hexSize);
    const q = V.cellToPixel(tip, scene.hexSize);
    close(Math.hypot(p.x - q.x, p.y - q.y), Math.sqrt(3) * scene.hexSize);
    const moved = visible(swing, t).filter(a => a.origin);
    const [a, b] = moved.map(m => V.cellToPixel(m, scene.hexSize));
    close(Math.hypot(a.x - b.x, a.y - b.y), Math.sqrt(3) * scene.hexSize);
    assert.equal(moved[1].typeCode, t < 0.8 ? 3 : 1);
  }
});

test("swing, pivot, multi-arm, piston and track agree with the grippers throughout the cycle", async () => {
  const actions = new Set();
  for (const name of [water, powder, airship]) {
    const { scene, frames } = await load(name);
    for (let i = 1; i < frames.length; ++i) {
      const next = frames[i];
      const transition = R.buildTraceTransition(frames[i - 1], next);
      const end = visible(transition, 1).map(a => [a.u, a.v, a.typeCode]);
      assert.deepEqual(end.sort(), next.atoms.map(a => a.slice(0, 3)).sort());
      if (!next.moves.length) continue;
      for (const t of [0.12, 0.5, 0.92]) {
        const arms = S.getArmRenderStates(scene, next.cycle - 1, t);
        const atoms = R.sampleTraceAtoms(transition, t);
        for (const move of next.moves) {
          // sim.c starts each molecule traversal at the actual grabbed atom.
          const [u, v] = move.atoms[0];
          const j = transition.paths.findIndex(p => p.move === move && p.end.u === u && p.end.v === v);
          const a = V.cellToPixel(atoms[j], scene.hexSize);
          const arm = arms.find(st => st.grabbing && st.grabbers.some(
            g => Math.hypot(g.x - a.x, g.y - a.y) < 1e-8));
          assert.ok(arm, `${name} cycle ${next.cycle} at ${t}`);
          actions.add(arm.action);
        }
      }
    }
  }
  assert.deepEqual([...actions].sort(), ["a", "d", "e", "g", "s", "w"]);
});

test("consumption and creation of the same element do not imply movement", () => {
  const prev = { cycle: 0, atoms: [[1, 0, 3, 0]] };
  const next = { cycle: 1, atoms: [[2, 0, 3, 0]], moves: [] };
  const transition = R.buildTraceTransition(prev, next);
  for (const t of [0.1, 0.5, 0.9]) {
    assert.ok(visible(transition, t).every(a => a.u === 1 || a.u === 2));
  }
});

test("a sampled trace never starts the next movement early", () => {
  const prev = { cycle: 0, atoms: [[1, 0, 3, 0]] };
  const next = { cycle: 2, atoms: [[2, 0, 3, 0]], moves: [{ delta: [1, 0], atoms: [[2, 0, 3, 0]] }] };
  const gap = R.buildTraceTransition(prev, next);
  assert.deepEqual(visible(gap, 0.75).map(a => [a.u, a.v]), [[1, 0]]);
});

test("overlapping tracks choose the same branch as decode.c", async () => {
  const file = "OVERLAP_303-Seal Solvent N I2 210G 108o 30A 2I_19P.solution";
  const { scene, frames } = await load(file, 4, 2, "jinyou-Overlap");
  const branch = R.buildTraceTransition(frames[1], frames[2]);
  const [arm] = S.getArmRenderStates(scene, 5, 0.5);
  assert.deepEqual(arm.base, { u: 14.5, v: -2.5 });
  const lead = visible(branch, 0.5).find(a => a.origin?.u === 11);
  assert.deepEqual(V.cellToPixel(lead, scene.hexSize), arm.grabbers[0]);
});

test("unbonding on arrival keeps the bond during the swing", async () => {
  const { frames } = await load("301-Alcohol Separation NEW 2 190G 37C 47A 24I _15P.solution", 0, 2);
  const swing = R.buildTraceTransition(frames[1], frames[2]);
  assert.equal(swing.edges.filter(e => e.movingTypes).length, 3);
  assert.equal(swing.edges.filter(e => e.movingTypes && !e.nextTypes).length, 1);
});

test("MP4 uses the animated board without labels, controls or changes to playback", async () => {
  const { scene } = await load(water);
  const bounds = scene.axialBounds;
  const board = videoBoard(scene);
  assert.match(board.background, /width="1920" height="1080"/);
  assert.match(board.background, /<polygon/);
  const mid = board.frame(1, 0.5);
  assert.match(mid, /<circle/);
  assert.match(mid, /<text[^>]*>[A-Za-z]{2}<\/text>/);
  assert.doesNotMatch(board.background + mid + board.frame(scene.totalCycles, 0),
    /<title|<button|<tspan|DELIVERED|INPUT|OUTPUT|pathLength|paint-order/);
  assert.notEqual(mid, board.frame(1, 0));
  assert.equal(scene.axialBounds, bounds);
});

test("a repeating tape exports all 1725 cycles and never masks different board states", async () => {
  const { scene, frames } = await load("quintessential-stabilizer-OM2021_W7-17.solution",
    0, 1725, "tourney-2021/Week 7/BrotherMojo");
  const { ranges, order } = videoPlan(scene);
  assert.ok(ranges.length > 1);
  const cycles = order.flatMap(i => {
    const [start, end] = ranges[i];
    return Array.from({ length: end - start }, (_, j) => start + j);
  });
  assert.equal(cycles.length, 1725);
  const board = videoBoard(scene);
  for (const i of [0, 5, 6, 143, 285, 288, 294, 1200, 1583, 1724]) {
    assert.equal(board.frame(cycles[i], 0.5), board.frame(i, 0.5));
  }
  frames[1500].grips[0] ^= 1;
  assert.deepEqual(videoPlan(scene), { ranges: [[0, 1725]], order: [0] });
});

test("video refuses a partial or sampled trace instead of freezing the atoms", async () => {
  const { scene } = await load(airship);
  await assert.rejects(exportVideo(scene, null, 2), /consecutive object trace/);
});

test("MP4 download retains exact 60 fps across fractional-second cuts", async t => {
  const run = promisify(execFile);
  try {
    const decoders = await run("ffmpeg", ["-hide_banner", "-decoders"]);
    const encoders = await run("ffmpeg", ["-hide_banner", "-encoders"]);
    await run("ffprobe", ["-version"]);
    if (!decoders.stdout.includes("librsvg") || !encoders.stdout.includes("libx264 ")) {
      return t.skip("FFmpeg needs librsvg and libx264 for video export");
    }
  } catch (err) {
    if (err.code === "ENOENT") return t.skip("FFmpeg or ffprobe is not installed");
    throw err;
  }
  const { scene } = await load(water);
  const dir = await mkdtemp(join(tmpdir(), "omsim-video-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const percentages = [];
  await exportVideo(scene, dir, 6, new AbortController().signal, p => percentages.push(p));
  assert.equal(percentages.at(-1), 99);
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries",
    "stream=codec_name,width,height,avg_frame_rate:packet=pts,duration", "-of", "json", join(dir, "video.mp4")]);
  const { streams, packets } = JSON.parse(stdout);
  assert.deepEqual(streams, [{ codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "60/1" }]);
  assert.equal(packets.length, 35 * 10 + 30);
  const pts = packets.map(p => p.pts).sort((a, b) => a - b);
  assert.ok(pts.every((time, i) => time === i * packets[0].duration));
});
