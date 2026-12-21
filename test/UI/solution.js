/* Opus Magnum .solution parser + real solution layout scene builder.
 *
 * Supports non-production puzzle solutions (no out-rep / pipe / cabinet).
 * Ports the relevant geometry and arm-instruction semantics from
 * omsim/parse.c, omsim/decode.c and omsim/sim.c:
 *   - part positions, rotations (mechanism_relative_position basis)
 *   - glyph footprints (rotated)
 *   - input / out-std molecule placement from the matched .puzzle
 *   - track cells and track plus/minus motions
 *   - arm instruction tapes (R/r, P/p, G/g, E/e, A/a, O, B, C repeat, X reset)
 *   - per-cycle arm kinematics (rotation, piston length, track carriage, grab)
 */
(function (global) {
  "use strict";

  const V = global.OMVisual;
  const HEX_SIZE = 38;
  const ARM_NAMES = new Set(["arm1", "arm2", "arm3", "arm6", "piston", "baron", "ravari"]);
  const GLYPH_NAMES = new Set([
    "glyph-calcification", "glyph-life-and-death", "glyph-projection",
    "glyph-dispersion", "glyph-purification", "glyph-duplication",
    "glyph-unification", "bonder", "unbonder", "bonder-prisma",
    "bonder-speed", "glyph-disposal", "glyph-marker", "glyph-rejection",
    "glyph-division", "glyph-proliferation",
  ]);
  const ACTION_TEXT = {
    a: "rotate CCW", d: "rotate CW", f: "grab", r: "release",
    w: "extend", s: "retract", g: "track +", t: "track -",
    q: "pivot CCW", e: "pivot CW",
  };
  const ACTION_BADGE = {
    a: "⟲", d: "⟳", f: "G", r: "R", w: "↑", s: "↓",
    g: "▶", t: "◀", q: "↺", e: "↻",
  };
  const ARM_COLORS = [
    "#f5b942", "#38bdf8", "#b388ff", "#34d399", "#fb7185",
    "#2dd4bf", "#f472b6", "#60a5fa", "#facc15", "#a78bfa",
  ];

  function mod6(x) {
    const n = Math.round(x);
    return ((n % 6) + 6) % 6;
  }
  function cellKey(c) { return c.u + "," + c.v; }
  function clamp01(x) { return Math.max(0, Math.min(1, x)); }
  function lerpCell(a, b, t) {
    return { u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t };
  }
  function summarizeAtoms(atoms) {
    const counts = new Map();
    for (const a of atoms || []) {
      const t = String(a.type || "atom");
      counts.set(t, (counts.get(t) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([t, c]) => (c > 1 ? c + "× " + t : t))
      .join(" + ");
  }

  // ------------------------------------------------------------ .solution parser
  function parseSolutionBytes(input) {
    let bytes = input;
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    else if (ArrayBuffer.isView(bytes)) {
      bytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 0;
    const need = (n) => {
      if (pos + n > bytes.length) throw new Error("unexpected end of solution file");
    };
    const u8 = () => { need(1); return dv.getUint8(pos++); };
    const u32 = () => { need(4); const v = dv.getUint32(pos, true); pos += 4; return v; };
    const i32 = () => { need(4); const v = dv.getInt32(pos, true); pos += 4; return v; };
    const str = () => {
      let len = 0, shift = 0;
      while (true) {
        const b = u8();
        len |= (b & 0x7f) << shift;
        shift += 7;
        if (!(b & 0x80)) break;
        if (shift > 28) throw new Error("bad string length in solution file");
      }
      need(len);
      const raw = bytes.slice(pos, pos + len);
      pos += len;
      return new TextDecoder("utf-8").decode(raw);
    };

    const version = u32();
    if (version !== 7) throw new Error("unsupported solution format version " + version);
    const puzzle = str();
    const name = str();
    const solvedFlag = u32();
    let metrics = null;
    if (solvedFlag) {
      const zero = u32();
      const cycles = u32();
      const one = u32();
      const cost = u32();
      const two = u32();
      const area = u32();
      const three = u32();
      const instructions = u32();
      if (zero !== 0 || one !== 1 || two !== 2 || three !== 3) {
        throw new Error("invalid solution metric sentinels");
      }
      metrics = { cycles, cost, area, instructions };
    }
    const numberParts = u32();
    if (numberParts > 9999) throw new Error("too many parts in solution file");
    const parts = [];
    for (let i = 0; i < numberParts; i++) {
      const partName = str();
      const flag = u8();
      if (flag !== 1) throw new Error("invalid solution part flag");
      const u = i32();
      const v = i32();
      const size = u32();
      const rotation = i32();
      const which = u32();
      const nInst = u32();
      if (nInst > 99999) throw new Error("too many instructions in solution part");
      const instructions = [];
      for (let j = 0; j < nInst; j++) {
        const index = i32();
        const ch = String.fromCharCode(u8());
        instructions.push({ index, char: ch });
      }
      let trackHexes = null;
      if (partName === "track") {
        const nHex = u32();
        if (nHex > 9999) throw new Error("too many track hexes");
        trackHexes = [];
        for (let j = 0; j < nHex; j++) {
          const hu = i32();
          const hv = i32();
          trackHexes.push({ u: hu, v: hv });
        }
      }
      const armNumber = u32();
      let conduitId = null;
      let conduitHexes = null;
      if (partName === "pipe") {
        conduitId = u32();
        const nHex = u32();
        if (nHex > 9999) throw new Error("too many conduit hexes");
        conduitHexes = [];
        for (let j = 0; j < nHex; j++) {
          const hu = i32();
          const hv = i32();
          conduitHexes.push({ u: hu, v: hv });
        }
      }
      parts.push({
        name: partName,
        u, v, size, rotation, which,
        instructions, trackHexes, armNumber, conduitId, conduitHexes,
      });
    }
    const solution = {
      version, puzzle, name,
      solved: !!metrics,
      metrics,
      parts,
      hasProductionParts: parts.some((p) => p.name === "pipe" || p.name === "out-rep"),
    };
    solution.partCounts = {};
    for (const p of parts) solution.partCounts[p.name] = (solution.partCounts[p.name] || 0) + 1;
    return solution;
  }

  function isProduction(solutionData, puzzleData) {
    if (solutionData && solutionData.hasProductionParts) return true;
    if (puzzleData && puzzleData.production) return true;
    if (solutionData && solutionData.parts.some((p) => p.name === "out-rep" || p.name === "pipe")) return true;
    return false;
  }

  // --------------------------------------------------------------- geometry
  function mechCell(base, rotation, du, dv) {
    const r = mod6(rotation);
    const dirU = V.DIRECTIONS[r];
    const dirV = V.DIRECTIONS[(r + 1) % 6];
    return {
      u: base.u + dirU.u * du + dirV.u * dv,
      v: base.v + dirU.v * du + dirV.v * dv,
    };
  }

  function armGrabberCell(base, rotation, direction, length) {
    const d = V.DIRECTIONS[mod6(rotation + direction)];
    return {
      u: base.u + d.u * length,
      v: base.v + d.v * length,
    };
  }

  function armGrabberPixel(base, rotation, direction, length, hexSize) {
    const offset = V.rotateOffset({ u: length, v: 0 }, rotation + direction);
    return V.cellToPixel(V.axialAdd(base, offset), hexSize);
  }

  function armInfo(partName) {
    switch (partName) {
      case "arm1": return { step: 6, count: 1, piston: false, wheel: null };
      case "arm2": return { step: 3, count: 2, piston: false, wheel: null };
      case "arm3": return { step: 2, count: 3, piston: false, wheel: null };
      case "arm6": return { step: 1, count: 6, piston: false, wheel: null };
      case "piston": return { step: 6, count: 1, piston: true, wheel: null };
      case "baron": return { step: 1, count: 6, piston: false, wheel: "van_berlo" };
      case "ravari": return { step: 1, count: 6, piston: false, wheel: "ravari" };
      default: return null;
    }
  }

  function wheelAtomTypes(kind) {
    if (kind === "van_berlo") {
      return ["salt", "water", "air", "salt", "fire", "earth"];
    }
    if (kind === "ravari") {
      return ["tin", "lead", "gold", "silver", "copper", "iron"];
    }
    return [];
  }

  // -------------------------------------------------------- track motions
  function addTrackMotions(trackMotions, cells) {
    if (!cells.length) return;
    const first = cells[0], last = cells[cells.length - 1];
    let endOverlapped = false;
    // Match decode.c's reverse traversal. At a crossing, the first occurrence
    // owns the outgoing step, including a zero-length step at a dead end.
    for (let i = cells.length - 1; i >= 0; --i) {
      const cell = cells[i], next = cells[i + 1] || cell;
      const key = cellKey(cell);
      if (!trackMotions.has(key)) trackMotions.set(key, {});
      trackMotions.get(key).plus = V.axialSub(next, cell);
      trackMotions.get(cellKey(next)).minus = V.axialSub(cell, next);
      if (i < cells.length - 1 && key === cellKey(last)) endOverlapped = true;
    }
    const loop = cells.length > 2 && V.axialDistance(first, last) === 1;
    trackMotions.get(cellKey(first)).minus = loop ? V.axialSub(last, first) : { u: 0, v: 0 };
    if (loop && !endOverlapped) trackMotions.get(cellKey(last)).plus = V.axialSub(first, last);
  }

  // ----------------------------------------------------- arm instruction tapes
  function decodeInstruction(ch) {
    switch (ch) {
      case "R": return "d";
      case "r": return "a";
      case "E": return "w";
      case "e": return "s";
      case "G": return "f";
      case "g": return "r";
      case "P": return "e";
      case "p": return "q";
      case "A": return "g";
      case "a": return "t";
      case "B": return "b";
      case "O": return " ";
      case " ": return " ";
      default: return " ";
    }
  }

  function buildArmTapes(armParts, trackMotions) {
    const infos = armParts.map((p) => ({
      tape: [],
      startCycle: 0,
      length: 0,
      haltIndex: 0,
    }));
    let tapePeriod = 0;

    armParts.forEach((part, armIndex) => {
      const raw = (part.instructions || []).slice().sort((a, b) => a.index - b.index);
      if (!raw.length) return;
      const info = infos[armIndex];
      info.haltIndex = Infinity;
      const minTape = raw[0].index;
      const maxTape = raw[raw.length - 1].index;
      let tapeLength = maxTape - minTape + 1;
      const tape = new Array(Math.max(tapeLength * 2, tapeLength)).fill("\0");
      info.startCycle = minTape;
      const setTape = (idx, ch) => {
        if (idx >= tape.length) {
          while (tape.length <= idx) tape.push("\0");
        }
        tape[idx] = ch;
      };
      let lastEnd = 0;
      let lastRepeat = 0;
      let resetFrom = 0;
      const basePos = { u: part.u, v: part.v };

      const decodeReset = (n) => {
        const position = { u: basePos.u, v: basePos.v };
        const track = { u: basePos.u, v: basePos.v };
        let trackSteps = 0;
        let trackLoopingSteps = 0;
        let rotation = 0;
        let piston = part.size;
        let grab = 0;
        for (let k = resetFrom; k < n; k++) {
          const ch = tape[k] || "\0";
          let motion = { u: 0, v: 0 };
          if (ch === "a") rotation++;
          else if (ch === "d") rotation--;
          else if (ch === "w") { if (piston < 3) piston++; }
          else if (ch === "s") { if (piston > 1) piston--; }
          else if (ch === "g") {
            const tbl = trackMotions.get(cellKey(track));
            if (tbl) {
              motion = tbl.plus;
              if (motion.u !== 0 || motion.v !== 0) trackSteps++;
            }
          } else if (ch === "t") {
            const tbl = trackMotions.get(cellKey(track));
            if (tbl) {
              motion = tbl.minus;
              if (motion.u !== 0 || motion.v !== 0) trackSteps--;
            }
          } else if (ch === "f") grab = 1;
          else if (ch === "r") grab = 0;
          track.u += motion.u;
          track.v += motion.v;
          if (track.u === position.u && track.v === position.v) {
            trackLoopingSteps += trackSteps;
            trackSteps = 0;
          }
        }
        if (grab > 0) setTape(n++, "r");
        while (piston > part.size) { setTape(n++, "s"); piston--; }
        while (rotation > 3) rotation -= 6;
        while (rotation < -3) rotation += 6;
        while (rotation > 0) { setTape(n++, "d"); rotation--; }
        while (rotation < 0) { setTape(n++, "a"); rotation++; }
        if (trackSteps !== 0) {
          let searchDepth = trackSteps;
          let direction = 1;
          let forwardKey = "plus";
          if (searchDepth < 0) {
            searchDepth = -searchDepth;
            direction = -1;
            forwardKey = "minus";
          }
          if (trackSteps * (trackSteps + trackLoopingSteps) < 0) searchDepth++;
          const p = { u: track.u, v: track.v };
          for (let i = 0; i < searchDepth; i++) {
            if (p.u === position.u && p.v === position.v) {
              trackSteps = -i * direction;
              break;
            }
            const tbl = trackMotions.get(cellKey(p));
            if (!tbl) break;
            const motion = tbl[forwardKey];
            p.u += motion.u;
            p.v += motion.v;
          }
        }
        while (trackSteps > 0) { setTape(n++, "t"); trackSteps--; }
        while (trackSteps < 0) { setTape(n++, "g"); trackSteps++; }
        while (piston < part.size) { setTape(n++, "w"); piston++; }
        return n;
      };

      for (let j = 0; j < raw.length; j++) {
        const inst = raw[j];
        const n0 = inst.index - minTape;
        let n = n0;
        if (inst.char === "B" && info.haltIndex === Infinity) info.haltIndex = n0;
        if (inst.char === "C") {
          if (lastRepeat < -minTape) lastRepeat = -minTape;
          while (j < raw.length && raw[j].char === "C") {
            const posRepeat = raw[j].index - minTape;
            if (lastEnd > posRepeat) {
              throw new Error("solution has overlapping repeat/reset instructions");
            }
            if (lastEnd > lastRepeat) {
              const chunkLen = lastEnd - lastRepeat;
              const chunk = [];
              for (let k = 0; k < chunkLen; k++) chunk.push(tape[lastRepeat + k] || "\0");
              for (let k = 0; k < chunkLen; k++) setTape(posRepeat + k, chunk[k]);
              const m = posRepeat + chunkLen;
              if (m > tapeLength) tapeLength = m;
            }
            j++;
          }
          if (j < raw.length) {
            lastRepeat = raw[j].index - minTape;
            resetFrom = lastRepeat;
          }
          j--;
        } else if (inst.char === "X") {
          n = decodeReset(n);
          if (n === n0) setTape(n++, " ");
          resetFrom = n;
          if (n > tapeLength) tapeLength = n;
          lastEnd = n;
        } else {
          setTape(n, decodeInstruction(inst.char));
          lastEnd = n + 1;
        }
      }

      info.tape = tape;
      info.length = tapeLength;
      if (info.haltIndex === Infinity && tapeLength > tapePeriod) tapePeriod = tapeLength;
    });

    let minStart = Infinity;
    for (const info of infos) {
      if (info.startCycle < minStart) minStart = info.startCycle;
    }
    if (!Number.isFinite(minStart)) minStart = 0;
    for (const info of infos) info.startCycle -= minStart;
    return { infos, tapePeriod };
  }

  function armInstructionAt(arm, cycle, tapePeriod) {
    if (!arm.tape || !arm.tape.length || !arm.tapeLength) return "";
    if (cycle < arm.tapeStart) return "";
    let idx = cycle - arm.tapeStart;
    if (arm.haltIndex === Infinity) {
      if (tapePeriod > 0) idx %= tapePeriod;
    } else if (idx >= arm.haltIndex) {
      return "";
    }
    if (idx >= arm.tapeLength) return "";
    const ch = arm.tape[idx] || "";
    if (!ch || ch === " " || ch === "b" || ch === "\0") return "";
    return ch;
  }

  function applyArmInstruction(arm, state, ch, trackMotions) {
    switch (ch) {
      case "a":
        state.rotation = mod6(state.rotation + 1);
        return true;
      case "d":
        state.rotation = mod6(state.rotation - 1);
        return true;
      case "f":
        if (!state.grabbing) { state.grabbing = true; return true; }
        return false;
      case "r":
        if (state.grabbing) { state.grabbing = false; return true; }
        return false;
      case "w":
        if (arm.isPiston && state.length < 3) { state.length++; return true; }
        return false;
      case "s":
        if (arm.isPiston && state.length > 1) { state.length--; return true; }
        return false;
      case "g":
      case "t": {
        const tbl = trackMotions.get(cellKey(state.base));
        if (!tbl) return false;
        const motion = ch === "g" ? tbl.plus : tbl.minus;
        if (!motion.u && !motion.v) return false;
        state.base = { u: state.base.u + motion.u, v: state.base.v + motion.v };
        return true;
      }
      default:
        return false;
    }
  }

  function cloneArmState(s) {
    return {
      base: { u: s.base.u, v: s.base.v },
      rotation: s.rotation,
      length: s.length,
      grabbing: s.grabbing,
    };
  }

  // ------------------------------------------------------------ buildScene
  function buildScene(solutionData, puzzleData, options) {
    if (!solutionData) throw new Error("Missing solution data");
    if (isProduction(solutionData, puzzleData)) {
      throw new Error("Production puzzle solutions (out-rep / pipe / cabinets) are not supported");
    }
    const hexSize = (options && options.hexSize) || HEX_SIZE;

    const tracks = [];
    const trackMotions = new Map();
    const trackCellKeys = new Set();
    for (const part of solutionData.parts) {
      if (part.name !== "track") continue;
      const cells = (part.trackHexes || []).map((h) => ({ u: part.u + h.u, v: part.v + h.v }));
      for (const c of cells) trackCellKeys.add(cellKey(c));
      tracks.push({ kind: "solution", label: "Track", points: cells, cells, part });
    }

    for (let i = tracks.length - 1; i >= 0; --i) addTrackMotions(trackMotions, tracks[i].cells);

    // ---- glyphs -> stations ---------------------------------------------
    const stations = [];
    const partList = [];
    for (let pi = 0; pi < solutionData.parts.length; pi++) {
      const part = solutionData.parts[pi];
      partList.push(part);
      if (!GLYPH_NAMES.has(part.name)) continue;
      const meta = V.glyphMeta(part.name);
      const op = V.normalizeGlyphOp(part.name);
      const anchor = { u: part.u, v: part.v };
      const rotation = mod6(part.rotation);
      const offsets = meta.footprint.map((o) => V.rotateOffset(o, rotation));
      const cells = offsets.map((o) => ({ u: anchor.u + o.u, v: anchor.v + o.v }));
      let cx = 0, cy = 0;
      for (const c of cells) {
        const p = V.cellToPixel(c, hexSize);
        cx += p.x; cy += p.y;
      }
      stations.push({
        id: stations.length,
        op,
        meta,
        part,
        anchor,
        rotation,
        offsets,
        cells,
        centroid: { x: cx / cells.length, y: cy / cells.length },
        displayLabel: op === "equilibrium" ? "Marker" : meta.label,
      });
    }

    // ---- input / output zones -------------------------------------------
    const inputZones = [];
    const outputZones = [];
    for (const part of solutionData.parts) {
      if (part.name !== "input" && part.name !== "out-std") continue;
      const isOutput = part.name === "out-std";
      const pool = isOutput
        ? ((puzzleData && puzzleData.outputs) || [])
        : ((puzzleData && puzzleData.inputs) || []);
      const pm = pool[part.which];
      if (!pm) continue;
      const template = V.templateFromPuzzleMolecule(pm);
      const anchor = { u: part.u, v: part.v };
      const rotation = mod6(part.rotation);
      const atoms = template.atoms.map((a) => {
        const local = V.rotateOffset({ u: a.u, v: a.v }, rotation);
        return { type: a.type, local, cell: { u: anchor.u + local.u, v: anchor.v + local.v } };
      });
      const bonds = template.bonds.map((b) => ({ a: b.a, b: b.b, types: b.types.slice() }));
      const zone = {
        kind: isOutput ? "output" : "input",
        index: part.which,
        label: (isOutput ? "Output " : "Input ") + (part.which + 1),
        subtitle: summarizeAtoms(atoms),
        fullSubtitle: (isOutput ? "output " : "input ") + part.which,
        molStrings: [],
        atoms,
        bonds,
        anchor,
        part,
      };
      if (isOutput) outputZones.push(zone);
      else inputZones.push(zone);
    }

    // ---- arms ------------------------------------------------------------
    const armParts = solutionData.parts.filter((p) => ARM_NAMES.has(p.name));
    const { infos: tapeInfos, tapePeriod } = buildArmTapes(armParts, trackMotions);
    const arms = armParts.map((part, idx) => {
      const info = armInfo(part.name) || { step: 6, count: 1, piston: false, wheel: null };
      const lengthInitial = Math.max(1, Math.min(3, part.size || 1));
      const rotationInitial = mod6(part.rotation);
      const tapeInfo = tapeInfos[idx];
      return {
        id: idx,
        partIndex: solutionData.parts.indexOf(part),
        part,
        name: part.name,
        color: ARM_COLORS[idx % ARM_COLORS.length],
        label: "A" + (idx + 1),
        shortLabel: part.name.replace("glyph-", "").toUpperCase(),
        armNumber: part.armNumber,
        angularStep: info.step,
        grabberCount: info.count,
        isPiston: info.piston,
        isWheel: !!info.wheel,
        wheelKind: info.wheel,
        wheelAtomTypes: wheelAtomTypes(info.wheel),
        baseInitial: { u: part.u, v: part.v },
        rotationInitial,
        lengthInitial,
        tape: tapeInfo.tape,
        tapeStart: tapeInfo.startCycle,
        tapeLength: tapeInfo.length,
        haltIndex: tapeInfo.haltIndex,
        tapePeriod,
        events: null,
      };
    });

    let totalCycles = solutionData.metrics && solutionData.metrics.cycles != null
      ? solutionData.metrics.cycles
      : 0;
    if (!solutionData.metrics) {
      let mx = 0;
      for (const arm of arms) mx = Math.max(mx, arm.tapeStart + arm.tapeLength);
      totalCycles = mx;
    }

    // Precompute per-arm state change events (frame = number of cycles done).
    for (const arm of arms) {
      const initial = {
        base: { u: arm.baseInitial.u, v: arm.baseInitial.v },
        rotation: arm.rotationInitial,
        length: arm.lengthInitial,
        grabbing: false,
      };
      const events = [{ frame: 0, state: cloneArmState(initial) }];
      const state = cloneArmState(initial);
      if (totalCycles > 0 && arm.tapeLength > 0) {
        for (let c = 0; c < totalCycles; c++) {
          const ch = armInstructionAt(arm, c, tapePeriod);
          if (!ch) continue;
          if (applyArmInstruction(arm, state, ch, trackMotions)) {
            events.push({ frame: c + 1, state: cloneArmState(state) });
          }
        }
      }
      arm.initialState = initial;
      arm.events = events;
    }

    // ---- bounds ----------------------------------------------------------
    const allCells = [];
    for (const st of stations) for (const c of st.cells) allCells.push(c);
    for (const z of inputZones.concat(outputZones)) {
      for (const a of z.atoms) allCells.push(a.cell);
    }
    for (const tr of tracks) for (const c of tr.cells) allCells.push(c);
    for (const arm of arms) {
      allCells.push(arm.baseInitial);
      for (let r = 0; r < 6; r++) {
        for (const dir of [0]) {
          allCells.push(armGrabberCell(arm.baseInitial, r, dir, arm.lengthInitial));
        }
      }
      if (arm.isWheel) {
        for (let k = 0; k < 6; k++) {
          const d = V.DIRECTIONS[mod6(arm.rotationInitial + k)];
          allCells.push({ u: arm.baseInitial.u + d.u * arm.lengthInitial, v: arm.baseInitial.v + d.v * arm.lengthInitial });
        }
      }
    }
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of allCells) {
      minU = Math.min(minU, c.u); maxU = Math.max(maxU, c.u);
      minV = Math.min(minV, c.v); maxV = Math.max(maxV, c.v);
      const p = V.cellToPixel(c, hexSize);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    if (!allCells.length) {
      minU = -2; maxU = 2; minV = -2; maxV = 2;
      minX = -100; maxX = 100; minY = -100; maxY = 100;
    }
    const padX = hexSize * 2.0;
    const padY = hexSize * 2.4;
    const axialBounds = { minU: minU - 3, maxU: maxU + 3, minV: minV - 3, maxV: maxV + 3 };
    const bounds = {
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
      width: (maxX - minX) + padX * 2,
      height: (maxY - minY) + padY * 2,
    };
    bounds.cx = (bounds.minX + bounds.maxX) / 2;
    bounds.cy = (bounds.minY + bounds.maxY) / 2;

    const scene = {
      kind: "solution",
      plan: null,
      output: null,
      solution: solutionData,
      puzzleData: puzzleData || null,
      target: "",
      steps: [],
      hexSize,
      layoutData: null,
      templates: [],
      inputZones,
      outputZones,
      outputZone: outputZones[0] || null,
      stations,
      stationByOp: new Map(),
      tracks,
      trackCellKeys,
      trackMotions,
      arms,
      records: [],
      frames: [],
      providedHistory: [],
      collisions: [],
      totalCycles,
      tapePeriod,
      partList,
      partCounts: solutionData.partCounts || {},
      axialBounds,
      bounds,
    };
    return scene;
  }

  // ------------------------------------------------------- kinematics queries
  function getArmStateAtFrame(arm, frame) {
    const target = Math.max(0, Math.floor(frame));
    const events = arm.events || [];
    if (!events.length) return arm.initialState || {
      base: { ...arm.baseInitial }, rotation: arm.rotationInitial,
      length: arm.lengthInitial, grabbing: false,
    };
    let lo = 0, hi = events.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].frame <= target) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return events[best].state;
  }

  // UI trace windows contain consecutive snapshots, including their start.
  function traceFrameAt(trace, cycle) {
    const frames = trace?.frames;
    if (!frames?.length) return null;
    const frame = frames[cycle - frames[0].cycle];
    return frame?.cycle === cycle ? frame : null;
  }

  function nextAtomMove(trace, after) {
    if (!trace?.frames.length) return null;
    const frames = trace.frames;
    for (let i = Math.max(1, after - frames[0].cycle + 1); i < frames.length; ++i) {
      const f = frames[i];
      // A pivot around a single atom does not displace that atom.
      if (f.moves?.some(m => m.delta || m.atoms.some(([u, v]) => u !== m.center[0] || v !== m.center[1]))) {
        return f.cycle;
      }
    }
    return trace.followingMove > after ? trace.followingMove : null;
  }

  function skipEmptyTravel(trace, cycle) {
    const start = traceFrameAt(trace, cycle);
    if (!start?.grips || start.grips.some(Boolean)) return cycle;
    // Leave time for the output highlight before skipping the return trip.
    if (trace.outputs?.some(ev => ev.cycle === cycle)) return cycle;
    // An empty arm passing over an atom is not a pickup. Retain every
    // successful grab, drop, reaction, delivery and change to a bond.
    for (let i = cycle - trace.frames[0].cycle + 1; i < trace.frames.length; ++i) {
      const f = trace.frames[i];
      if (f.cycle !== cycle + 1 || !f.grips || f.grips.some(Boolean) || f.moves?.length ||
          f.delivered !== start.delivered || f.atoms.length !== start.atoms.length ||
          f.atoms.some((a, j) => a.some((x, k) => x !== start.atoms[j][k])) ||
          JSON.stringify(f.disjoint) !== JSON.stringify(start.disjoint)) break;
      cycle = f.cycle;
    }
    return cycle;
  }

  function getArmRenderStates(scene, frameIndex, t) {
    const maxC = scene.totalCycles || 0;
    const fi = Math.max(0, Math.min(maxC, Math.floor(frameIndex)));
    const tt = fi < maxC ? clamp01(t || 0) : 0;
    const grips = traceFrameAt(scene.trace, fi + (tt > 0 ? 1 : 0))?.grips;
    const states = [];
    for (const arm of scene.arms || []) {
      const s0 = getArmStateAtFrame(arm, fi);
      const s1 = tt > 0 ? getArmStateAtFrame(arm, fi + 1) : s0;
      const base = lerpCell(s0.base, s1.base, tt);
      let diff = (s1.rotation - s0.rotation) % 6;
      if (diff > 3) diff -= 6;
      if (diff < -3) diff += 6;
      const rotation = s0.rotation + diff * tt;
      const length = s0.length + (s1.length - s0.length) * tt;
      // Grab and release take effect before motion. Animate the jaws during
      // this instruction without displacing anything at the gripper.
      const grip = Number(s0.grabbing) + (Number(s1.grabbing) - Number(s0.grabbing)) * clamp01(tt * 3);
      const basePx = V.cellToPixel(base, scene.hexSize);
      const grabbers = [];
      if (!arm.isWheel) {
        for (let direction = 0; direction < 6; direction += arm.angularStep) {
          grabbers.push(armGrabberPixel(base, rotation, direction, length, scene.hexSize));
        }
      }
      const wheelAtoms = [];
      if (arm.isWheel) {
        for (let k = 0; k < 6; k++) {
          wheelAtoms.push({
            ...armGrabberPixel(base, rotation, k, length, scene.hexSize),
            type: arm.wheelAtomTypes[k] || "salt",
          });
        }
      }
      const actionCycle = tt > 0 ? fi : (fi > 0 ? fi - 1 : -1);
      const action = actionCycle >= 0 && actionCycle < maxC
        ? armInstructionAt(arm, actionCycle, scene.tapePeriod)
        : "";
      states.push({
        arm,
        base,
        basePx,
        rotation,
        length,
        // The instruction tape only tells us whether the jaws are closed.
        // Each hand can independently hold an atom or have grabbed air.
        heldMask: grips?.[arm.id] ?? null,
        grabbing: grips ? !!grips[arm.id] : grip >= 0.5,
        grip,
        grabbers,
        wheelAtoms,
        action,
        actionBadge: ACTION_BADGE[action] || "",
        actionLabel: ACTION_TEXT[action] || "",
      });
    }
    return states;
  }

  function getArmInstructionAt(scene, arm, cycleIndex) {
    if (!scene || !arm || cycleIndex == null || cycleIndex < 0) return "";
    return armInstructionAt(arm, cycleIndex, scene.tapePeriod);
  }

  function getCycleActions(scene, cycleIndex) {
    const acts = [];
    if (!scene || cycleIndex == null || cycleIndex < 0 || cycleIndex >= (scene.totalCycles || 0)) return acts;
    const before = traceFrameAt(scene.trace, cycleIndex)?.grips;
    const after = traceFrameAt(scene.trace, cycleIndex + 1)?.grips;
    for (const arm of scene.arms || []) {
      const ch = armInstructionAt(arm, cycleIndex, scene.tapePeriod);
      if (!ch) continue;
      let label = ACTION_TEXT[ch] || ch;
      if (after && !arm.isWheel) {
        const held = after[arm.id];
        if (ch === "f") label = held ? "grabbed" : "empty grab";
        else if (ch === "r" && before) label = before[arm.id] ? "released" : "open empty jaws";
        else if (ch !== "r") label += held ? " · carrying" : " · empty";
      }
      acts.push({
        arm,
        internal: ch,
        label,
        badge: ACTION_BADGE[ch] || ch,
      });
    }
    return acts;
  }

  function getArmHistorySegments(scene, frameIndex, t, maxAge, currentStates) {
    const segs = [];
    const maxC = scene.totalCycles || 0;
    const fi = Math.max(0, Math.min(maxC, Math.floor(frameIndex)));
    const ageLimit = maxAge || 6;
    const tt = fi < maxC ? clamp01(t || 0) : 0;
    if (tt > 0 && !currentStates) currentStates = getArmRenderStates(scene, fi, tt);
    for (const arm of scene.arms || []) {
      let prev = null;
      for (let k = Math.max(0, fi - ageLimit); k <= fi; k++) {
        const st = getArmStateAtFrame(arm, k);
        const bp = V.cellToPixel(st.base, scene.hexSize);
        let tip = bp;
        if (!arm.isWheel) {
          tip = armGrabberPixel(st.base, st.rotation, 0, st.length, scene.hexSize);
        }
        const cur = { bp, tip };
        if (prev) {
          const age = fi - k;
          const op = Math.max(0.04, 0.22 - age * 0.03);
          if (Math.hypot(cur.bp.x - prev.bp.x, cur.bp.y - prev.bp.y) > 2) {
            segs.push({ x1: prev.bp.x, y1: prev.bp.y, x2: cur.bp.x, y2: cur.bp.y, opacity: op, color: arm.color });
          }
          if (!arm.isWheel && Math.hypot(cur.tip.x - prev.tip.x, cur.tip.y - prev.tip.y) > 2) {
            segs.push({ x1: prev.tip.x, y1: prev.tip.y, x2: cur.tip.x, y2: cur.tip.y, opacity: op * 0.8, color: arm.color });
          }
        }
        prev = cur;
      }
      if (tt > 0 && fi < maxC) {
        const st = currentStates[arm.id];
        if (st && prev) {
          if (Math.hypot(st.basePx.x - prev.bp.x, st.basePx.y - prev.bp.y) > 2) {
            segs.push({ x1: prev.bp.x, y1: prev.bp.y, x2: st.basePx.x, y2: st.basePx.y, opacity: 0.26, color: arm.color });
          }
          if (!arm.isWheel && st.grabbers[0]) {
            segs.push({ x1: prev.tip.x, y1: prev.tip.y, x2: st.grabbers[0].x, y2: st.grabbers[0].y, opacity: 0.22, color: arm.color });
          }
        }
      }
    }
    return segs;
  }

  function describeCell(scene, cell, frameIndex) {
    if (!scene) return "";
    const parts = [];
    for (const st of scene.stations || []) {
      if (st.cells.some((c) => c.u === cell.u && c.v === cell.v)) {
        parts.push("glyph: " + st.meta.label);
        break;
      }
    }
    for (const z of (scene.inputZones || []).concat(scene.outputZones || [])) {
      const atom = z.atoms.find((a) => a.cell.u === cell.u && a.cell.v === cell.v);
      if (atom) parts.push(z.label + ": " + atom.type);
    }
    if (scene.trackCellKeys && scene.trackCellKeys.has(cellKey(cell))) parts.push("track");
    const frame = Math.max(0, Math.min(scene.totalCycles || 0, Math.round(frameIndex || 0)));
    for (const arm of scene.arms || []) {
      const st = getArmStateAtFrame(arm, frame);
      if (Math.round(st.base.u) === cell.u && Math.round(st.base.v) === cell.v) {
        parts.push("arm " + arm.label + " (" + arm.name + ") base");
      }
      if (arm.isWheel) {
        for (let k = 0; k < 6; k++) {
          const d = V.DIRECTIONS[mod6(st.rotation + k)];
          const p = { u: st.base.u + d.u * st.length, v: st.base.v + d.v * st.length };
          if (Math.round(p.u) === cell.u && Math.round(p.v) === cell.v) {
            parts.push("wheel atom: " + (arm.wheelAtomTypes[k] || "?"));
          }
        }
      } else {
        const rot = mod6(st.rotation);
        for (let direction = 0; direction < 6; direction += arm.angularStep) {
          const g = armGrabberCell(st.base, rot, direction, st.length);
          if (g.u === cell.u && g.v === cell.v) parts.push("arm " + arm.label + " grabber");
        }
      }
    }
    return parts.join(" · ");
  }

  global.OMSolution = {
    HEX_SIZE,
    parseSolutionBytes,
    isProduction,
    buildScene,
    getArmStateAtFrame,
    traceFrameAt,
    nextAtomMove,
    skipEmptyTravel,
    getArmRenderStates,
    getArmInstructionAt,
    getCycleActions,
    getArmHistorySegments,
    describeCell,
    ACTION_TEXT,
    ACTION_BADGE,
    mechCell,
    armGrabberCell,
    armGrabberPixel,
  };
})(typeof window !== "undefined" ? window : globalThis);
