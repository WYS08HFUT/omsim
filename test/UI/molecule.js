/* Opus Magnum data model, hex geometry, molecule parser, and SVG molecule renderer.
 *
 * Coordinate system (matches omsim/sim.h + sim.c::u_offset_for_direction):
 *   axial (u, v) with 6 neighbours:
 *     (1,0) (0,1) (-1,1) (-1,0) (0,-1) (1,-1)
 *   flat-top hex layout, hex circumradius = size:
 *     x = size * 3/2 * u
 *     y = size * sqrt(3) * (v + u/2)
 *
 * Shared by the browser and by server.mjs (which imports it to parse
 * .puzzle files when building the visualizer payload).
 */
(function (global) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  // ------------------------------------------------------------------ atoms
  const ATOM_META = {
    salt: { symbol: "Sa", color: "#d6dde8", text: "#0f172a", name: "salt" },
    air: { symbol: "Ai", color: "#7dd3fc", text: "#082f49", name: "air" },
    earth: { symbol: "Ea", color: "#b0834a", text: "#fff7ed", name: "earth" },
    fire: { symbol: "Fi", color: "#ef4444", text: "#fff7ed", name: "fire" },
    water: { symbol: "Wa", color: "#3b82f6", text: "#eff6ff", name: "water" },
    quicksilver: { symbol: "Hg", color: "#a8b3c8", text: "#0f172a", name: "quicksilver" },
    gold: { symbol: "Au", color: "#fbbf24", text: "#422006", name: "gold" },
    silver: { symbol: "Ag", color: "#e2e8f0", text: "#0f172a", name: "silver" },
    copper: { symbol: "Cu", color: "#f97316", text: "#431407", name: "copper" },
    iron: { symbol: "Fe", color: "#7b879c", text: "#f8fafc", name: "iron" },
    tin: { symbol: "Sn", color: "#a8a29e", text: "#1c1917", name: "tin" },
    lead: { symbol: "Pb", color: "#52607a", text: "#f1f5f9", name: "lead" },
    vitae: { symbol: "Vi", color: "#34d399", text: "#022c22", name: "vitae" },
    mors: { symbol: "Mo", color: "#a855f7", text: "#faf5ff", name: "mors" },
    quintessence: { symbol: "Qn", color: "#f472b6", text: "#500724", name: "quintessence" },
    "repeating-placeholder": { symbol: "Rp", color: "#fb7185", text: "#4c0519", name: "repeating-placeholder" },
  };

  const ATOM_CODE_NAMES = {
    1: "salt", 2: "air", 3: "earth", 4: "fire", 5: "water", 6: "quicksilver",
    7: "gold", 8: "silver", 9: "copper", 10: "iron", 11: "tin", 12: "lead",
    13: "vitae", 14: "mors", 15: "repeating-placeholder", 16: "quintessence",
  };

  const BOND_BITS = { normal: 1, triplex_R: 2, triplex_K: 4, triplex_Y: 8 };
  const BOND_STYLE = {
    normal: { color: "#aebbd4", width: 3.0, dash: "" },
    triplex_R: { color: "#ef4444", width: 2.6, dash: "" },
    triplex_K: { color: "#facc15", width: 2.6, dash: "" },
    triplex_Y: { color: "#22c55e", width: 2.6, dash: "" },
  };

  function atomMeta(name) {
    const key = String(name || "?").toLowerCase();
    if (ATOM_META[key]) return ATOM_META[key];
    const cleaned = String(name || "?");
    return { symbol: cleaned.slice(0, 2), color: "#64748b", text: "#f8fafc", name: cleaned };
  }

  function bondTypesFromMask(mask) {
    const out = [];
    for (const [name, bit] of Object.entries(BOND_BITS)) {
      if (mask & bit) out.push(name);
    }
    return out.length ? out : ["normal"];
  }

  // ------------------------------------------------------------------ glyphs
  // Footprints mirror omsim/sim.c::footprints (anchor/origin is (0,0)).
  const GLYPH_META = {
    calcification: {
      label: "Calcification", short: "Calc", color: "#2dd4bf", glyph: "✦",
      footprint: [{ u: 0, v: 0 }],
      description: "Transforms an elemental atom into salt.",
    },
    animismus: {
      label: "Animismus", short: "Anim", color: "#c084fc", glyph: "☯",
      footprint: [{ u: 0, v: 1 }, { u: 1, v: 0 }, { u: 1, v: -1 }, { u: 0, v: 0 }],
      description: "Life and death: converts salt into vitae / mors.",
    },
    projection: {
      label: "Projection", short: "Proj", color: "#f5b942", glyph: "⇄",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 0 }],
      description: "Transmutes a metal to the previous metal using quicksilver.",
    },
    dispersion: {
      label: "Dispersion", short: "Disp", color: "#fb7185", glyph: "⁂",
      footprint: [{ u: 1, v: 0 }, { u: 1, v: -1 }, { u: 0, v: -1 }, { u: -1, v: 0 }, { u: 0, v: 0 }],
      description: "Breaks quintessence into the four elements.",
    },
    purification: {
      label: "Purification", short: "Purif", color: "#38bdf8", glyph: "◈",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 1 }, { u: 0, v: 0 }],
      description: "Two equal metals become one of the previous metal.",
    },
    duplication: {
      label: "Duplication", short: "Dup", color: "#f472b6", glyph: "⧉",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 0 }],
      description: "Copies a salt atom into an elemental.",
    },
    unification: {
      label: "Unification", short: "Unify", color: "#a78bfa", glyph: "⬡",
      footprint: [{ u: 0, v: 1 }, { u: -1, v: 1 }, { u: 0, v: -1 }, { u: 1, v: -1 }, { u: 0, v: 0 }],
      description: "Combines four elementals into quintessence.",
    },
    bonding: {
      label: "Bonding", short: "Bond", color: "#34d399", glyph: "∞",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 0 }],
      description: "Adds a normal bond between adjacent atoms.",
    },
    unbonding: {
      label: "Unbonding", short: "Unbond", color: "#fb923c", glyph: "✂",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 0 }],
      description: "Removes a normal bond between adjacent atoms.",
    },
    "triplex-bonding": {
      label: "Triplex Bonding", short: "Triplex", color: "#facc15", glyph: "▲",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 1 }, { u: 0, v: 0 }],
      description: "Adds triplex bonds between three fire atoms.",
    },
    "multi-bonding": {
      label: "Multi Bonding", short: "Multi", color: "#2dd4bf", glyph: "⁂",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: -1 }, { u: -1, v: 1 }, { u: 0, v: 0 }],
      description: "Adds bonds in all directions around the anchor.",
    },
    disposal: {
      label: "Disposal", short: "Dispose", color: "#94a3b8", glyph: "✖",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 1 }, { u: -1, v: 1 }, { u: -1, v: 0 }, { u: 0, v: -1 }, { u: 1, v: -1 }, { u: 0, v: 0 }],
      description: "Destroys a free single atom.",
    },
    equilibrium: {
      label: "Equilibrium", short: "Equil", color: "#e879f9", glyph: "○",
      footprint: [{ u: 0, v: 0 }],
      description: "Marker / equilibrium glyph.",
    },
    rejection: {
      label: "Rejection", short: "Reject", color: "#f87171", glyph: "↯",
      footprint: [{ u: 1, v: 0 }, { u: 0, v: 0 }],
      description: "Transmutes a metal upward and produces quicksilver.",
    },
    division: {
      label: "Division", short: "Divide", color: "#60a5fa", glyph: "÷",
      footprint: [{ u: 1, v: 0 }, { u: -1, v: 0 }, { u: 0, v: 0 }],
      description: "Splits a metal atom into two atoms.",
    },
    proliferation: {
      label: "Proliferation", short: "Prolif", color: "#4ade80", glyph: "✚",
      footprint: [{ u: 1, v: 0 }, { u: 1, v: -1 }, { u: 0, v: 1 }, { u: -1, v: 1 }, { u: 1, v: 1 }, { u: 0, v: 0 }],
      description: "Consumes quicksilver to duplicate a metal atom.",
    },
  };

  const GLYPH_ALIASES = {
    "life-and-death": "animismus",
    "glyph-life-and-death": "animismus",
    bonder: "bonding",
    unbonder: "unbonding",
    "bonder-speed": "multi-bonding",
    "bonder-prisma": "triplex-bonding",
    "glyph-marker": "equilibrium",
  };

  function normalizeGlyphOp(op) {
    let key = String(op || "").trim().toLowerCase();
    if (GLYPH_ALIASES[key]) return GLYPH_ALIASES[key];
    if (key.startsWith("glyph-")) {
      const stripped = key.slice(6);
      if (GLYPH_ALIASES[stripped]) return GLYPH_ALIASES[stripped];
      key = stripped;
    }
    return key;
  }

  function glyphMeta(op) {
    const key = normalizeGlyphOp(op);
    if (GLYPH_META[key]) {
      return Object.assign({ key }, GLYPH_META[key], {
        footprint: GLYPH_META[key].footprint.map((p) => ({ u: p.u, v: p.v })),
      });
    }
    const pretty = key ? key.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "Glyph";
    return {
      key, label: pretty, short: pretty.slice(0, 7), color: "#94a3b8", glyph: "◆",
      footprint: [{ u: 0, v: 0 }],
      description: "Processing glyph.",
    };
  }

  // ------------------------------------------------------------- hex geometry
  const DIRECTIONS = [
    { u: 1, v: 0 }, { u: 0, v: 1 }, { u: -1, v: 1 },
    { u: -1, v: 0 }, { u: 0, v: -1 }, { u: 1, v: -1 },
  ];
  const HEX_SQRT3 = Math.sqrt(3);

  function axialKey(u, v) { return u + "," + v; }
  function cellKey(p) { return p.u + "," + p.v; }
  function axialAdd(a, b) { return { u: a.u + b.u, v: a.v + b.v }; }
  function axialSub(a, b) { return { u: a.u - b.u, v: a.v - b.v }; }
  function axialNeighbors(p) {
    return DIRECTIONS.map((d) => ({ u: p.u + d.u, v: p.v + d.v }));
  }
  function axialDistance(a, b) {
    const du = a.u - b.u;
    const dv = a.v - b.v;
    return (Math.abs(du) + Math.abs(dv) + Math.abs(du + dv)) / 2;
  }
  function axialToPixel(u, v, size) {
    return { x: size * 1.5 * u, y: size * HEX_SQRT3 * (v + u / 2) };
  }
  function cellToPixel(p, size) { return axialToPixel(p.u, p.v, size); }
  function roundAxial(fu, fv) {
    let x = fu;
    let z = fv;
    let y = -x - z;
    let rx = Math.round(x);
    let ry = Math.round(y);
    let rz = Math.round(z);
    const dx = Math.abs(rx - x);
    const dy = Math.abs(ry - y);
    const dz = Math.abs(rz - z);
    if (dx > dy && dx > dz) rx = -ry - rz;
    else if (dy > dz) ry = -rx - rz;
    else rz = -rx - ry;
    return { u: rx, v: rz };
  }
  function pixelToAxial(x, y, size) {
    const q = (2 / 3) * x / size;
    const r = y / (size * HEX_SQRT3) - q / 2;
    const rounded = roundAxial(q, r);
    return { u: rounded.u, v: rounded.v };
  }
  function hexCorners(cx, cy, size) {
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const ang = Math.PI / 3 * i;
      pts.push({ x: cx + size * Math.cos(ang), y: cy + size * Math.sin(ang) });
    }
    return pts;
  }
  function pointsToPath(pts, close) {
    if (!pts.length) return "";
    let d = "M" + pts[0].x.toFixed(2) + "," + pts[0].y.toFixed(2);
    for (let i = 1; i < pts.length; i++) {
      d += "L" + pts[i].x.toFixed(2) + "," + pts[i].y.toFixed(2);
    }
    return close ? d + "Z" : d;
  }
  function hexPathD(cx, cy, size) {
    return pointsToPath(hexCorners(cx, cy, size), true);
  }
  function rotateOffset(offset, rotation) {
    // Interpolate in the same 60-degree basis as the integer grid. A unit
    // vector at angle a has axial coordinates (cos(a)-sin(a)/√3, 2sin(a)/√3).
    if (Number.isFinite(rotation) && !Number.isInteger(rotation)) {
      const angle = rotation * Math.PI / 3;
      const c = Math.cos(angle), s = Math.sin(angle) / HEX_SQRT3;
      return {
        u: (c - s) * offset.u - 2 * s * offset.v,
        v: 2 * s * offset.u + (c + s) * offset.v,
      };
    }
    const r = ((Number(rotation) || 0) % 6 + 6) % 6;
    const du = DIRECTIONS[r];
    const dv = DIRECTIONS[(r + 1) % 6];
    return {
      u: du.u * offset.u + dv.u * offset.v,
      v: du.v * offset.u + dv.v * offset.v,
    };
  }
  function convexHull(points) {
    if (points.length <= 2) return points.slice();
    const pts = points.slice().sort((a, b) => (a.x - b.x) || (a.y - b.y));
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  // ------------------------------------------------------------- molecule parse
  function parseMolecule(str) {
    const original = String(str == null ? "" : str).trim();
    if (!original) return { original, atoms: [], edges: [] };
    if (!original.startsWith("[")) {
      const meta = atomMeta(original);
      return {
        original,
        atoms: [{ index: 0, pos: 0, type: original, name: meta.name }],
        edges: [],
      };
    }
    const match = original.match(/^\[(.*?)\](?:\{(.*)\})?$/);
    if (!match) {
      const meta = atomMeta(original);
      return {
        original,
        atoms: [{ index: 0, pos: 0, type: original, name: meta.name }],
        edges: [],
        parseError: true,
      };
    }
    const atoms = [];
    const indexToPos = new Map();
    const atomsPart = match[1].trim();
    if (atomsPart) {
      for (const item of atomsPart.split(",")) {
        const part = item.trim();
        if (!part) continue;
        const colon = part.indexOf(":");
        let idx = atoms.length;
        let type = part;
        if (colon >= 0) {
          idx = Number(part.slice(0, colon));
          type = part.slice(colon + 1).trim();
        }
        const meta = atomMeta(type);
        const pos = atoms.length;
        const atomIndex = Number.isFinite(idx) ? idx : pos;
        atoms.push({ index: atomIndex, pos, type, name: meta.name });
        indexToPos.set(atomIndex, pos);
      }
    }
    const edges = [];
    const edgesPart = (match[2] || "").trim();
    if (edgesPart) {
      for (const item of edgesPart.split(",")) {
        const part = item.trim();
        if (!part) continue;
        const m = part.match(/^(\d+)-(\d+):(.+)$/);
        if (!m) continue;
        const fromIndex = Number(m[1]);
        const toIndex = Number(m[2]);
        if (!indexToPos.has(fromIndex) || !indexToPos.has(toIndex)) continue;
        const types = m[3].split("+").map((s) => s.trim()).filter(Boolean);
        edges.push({
          a: indexToPos.get(fromIndex),
          b: indexToPos.get(toIndex),
          fromIndex,
          toIndex,
          types: types.length ? types : ["normal"],
        });
      }
    }
    return { original, atoms, edges };
  }

  function typeSetKey(types) {
    const arr = Array.isArray(types) && types.length ? types.slice() : ["normal"];
    return arr.slice().sort().join("+");
  }

  function templateFromPuzzleMolecule(pm, extra) {
    const atoms = (pm.atoms || []).map((a, i) => ({
      type: String(a.type).toLowerCase(),
      u: Number(a.u) || 0,
      v: Number(a.v) || 0,
      pos: i,
    }));
    const coordToPos = new Map();
    atoms.forEach((a, i) => coordToPos.set(a.u + "," + a.v, i));
    const bonds = [];
    for (const b of pm.bonds || []) {
      const from = Array.isArray(b.from) ? b.from : [b.from && b.from.u, b.from && b.from.v];
      const to = Array.isArray(b.to) ? b.to : [b.to && b.to.u, b.to && b.to.v];
      const a = coordToPos.get(Number(from[0]) + "," + Number(from[1]));
      const c = coordToPos.get(Number(to[0]) + "," + Number(to[1]));
      if (a == null || c == null) continue;
      const names = b.type_names || (typeof b.type === "number" ? bondTypesFromMask(b.type) : b.types) || ["normal"];
      bonds.push({ a, b: c, types: names.slice() });
    }
    return Object.assign({ atoms, bonds }, extra || {});
  }

  // -------------------------------------------------------- graph isomorphism
  function refineColors(atomsA, adjA, atomsB, adjB) {
    let colA = atomsA.map((a) => a.type);
    let colB = atomsB.map((a) => a.type);
    for (let iter = 0; iter < 4; iter++) {
      const map = new Map();
      const colorFor = (sig) => {
        if (!map.has(sig)) map.set(sig, map.size);
        return map.get(sig);
      };
      // Rebuild signatures explicitly (kept simple and deterministic).
      const sigVal = (col, adj, i) => {
        const parts = [String(col[i])];
        for (const [j, key] of adj[i]) parts.push(key + "->" + col[j]);
        parts.sort();
        return parts.join("|");
      };
      const sigsA = atomsA.map((_, i) => sigVal(colA, adjA, i));
      const sigsB = atomsB.map((_, i) => sigVal(colB, adjB, i));
      const all = Array.from(new Set(sigsA.concat(sigsB))).sort();
      const idMap = new Map(all.map((s, i) => [s, i]));
      colA = sigsA.map((s) => idMap.get(s));
      colB = sigsB.map((s) => idMap.get(s));
    }
    return { colA, colB };
  }

  function matchMoleculeToTemplate(mol, template, options) {
    if (!template || !mol) return null;
    const ignoreTypes = !!(options && options.ignoreTypes);
    const n = mol.atoms.length;
    if (n !== template.atoms.length || n === 0) return null;
    if (mol.edges.length !== template.bonds.length) return null;

    const adjA = Array.from({ length: n }, () => new Map());
    for (const e of mol.edges) {
      if (e.a === e.b) return null;
      const key = typeSetKey(e.types);
      adjA[e.a].set(e.b, key);
      adjA[e.b].set(e.a, key);
    }
    const adjB = Array.from({ length: n }, () => new Map());
    for (const e of template.bonds) {
      if (e.a === e.b) return null;
      const key = typeSetKey(e.types);
      adjB[e.a].set(e.b, key);
      adjB[e.b].set(e.a, key);
    }

    // When ignoreTypes is true only topology + bond types are compared. Useful
    // for mapping an intermediate molecule (e.g. lead at the final metal slot)
    // onto the target skeleton.
    const { colA, colB } = refineColors(
      mol.atoms.map((a) => ({ type: ignoreTypes ? "*" : String(a.type || "").toLowerCase() })),
      adjA,
      template.atoms.map((a) => ({ type: ignoreTypes ? "*" : String(a.type || "").toLowerCase() })),
      adjB
    );

    const candidates = [];
    for (let i = 0; i < n; i++) {
      const cands = [];
      for (let j = 0; j < n; j++) {
        if (colB[j] === colA[i]) cands.push(j);
      }
      if (!cands.length) return null;
      candidates.push(cands);
    }

    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
      if (candidates[a].length !== candidates[b].length) return candidates[a].length - candidates[b].length;
      return adjA[b].size - adjA[a].size;
    });

    const map = new Array(n).fill(-1);
    const used = new Set();
    let steps = 0;
    const maxSteps = 200000;

    function compatible(i, j) {
      for (let k = 0; k < n; k++) {
        const kj = map[k];
        if (kj < 0) continue;
        const ea = adjA[i].get(k);
        const eb = adjB[j].get(kj);
        if ((ea == null) !== (eb == null)) return false;
        if (ea != null && ea !== eb) return false;
      }
      if (adjA[i].has(i) || adjB[j].has(j)) return false;
      return true;
    }

    function rec(idx) {
      if (++steps > maxSteps) return false;
      if (idx >= order.length) return true;
      const i = order[idx];
      for (const j of candidates[i]) {
        if (used.has(j)) continue;
        if (!compatible(i, j)) continue;
        map[i] = j;
        used.add(j);
        if (rec(idx + 1)) return true;
        used.delete(j);
        map[i] = -1;
      }
      return false;
    }

    if (!rec(0)) return null;
    const coords = map.map((j) => ({ u: template.atoms[j].u, v: template.atoms[j].v }));
    return { coords, mapping: map };
  }

  // --------------------------------------------------------- graph embedding
  function placeComponent(nodes, adj) {
    const nodeSet = new Set(nodes);
    if (nodes.length === 1) {
      const result = new Map();
      result.set(nodes[0], { u: 0, v: 0 });
      return result;
    }
    let root = nodes[0];
    for (const n of nodes) {
      if (adj[n].size > adj[root].size) root = n;
    }
    const order = [];
    const seen = new Set([root]);
    const queue = [root];
    while (queue.length) {
      const cur = queue.shift();
      order.push(cur);
      const neigh = Array.from(adj[cur]).filter((x) => nodeSet.has(x)).sort((a, b) => a - b);
      for (const nb of neigh) {
        if (!seen.has(nb)) { seen.add(nb); queue.push(nb); }
      }
    }
    for (const n of nodes) if (!seen.has(n)) order.push(n);

    const placed = new Map();
    const used = new Set();
    let stepCount = 0;
    const maxSteps = 30000;

    function candidatesFor(node) {
      const placedNeighbors = Array.from(adj[node]).filter((j) => placed.has(j));
      if (!placedNeighbors.length) return [{ u: 0, v: 0 }];
      const first = placed.get(placedNeighbors[0]);
      let cands = axialNeighbors(first);
      for (let k = 1; k < placedNeighbors.length; k++) {
        const other = placed.get(placedNeighbors[k]);
        cands = cands.filter((c) => axialDistance(c, other) === 1);
      }
      return cands;
    }

    function rec(idx) {
      if (++stepCount > maxSteps) return false;
      if (idx >= order.length) return true;
      const node = order[idx];
      const cands = candidatesFor(node);
      for (const cand of cands) {
        const key = cellKey(cand);
        if (used.has(key)) continue;
        placed.set(node, cand);
        used.add(key);
        if (rec(idx + 1)) return true;
        used.delete(key);
        placed.delete(node);
      }
      return false;
    }

    if (!rec(0)) {
      // Greedy BFS fallback.
      placed.clear();
      used.clear();
      placed.set(root, { u: 0, v: 0 });
      used.add("0,0");
      for (const node of order) {
        if (placed.has(node)) continue;
        const placeParents = Array.from(adj[node]).filter((j) => placed.has(j));
        const base = placeParents.length
          ? placed.get(placeParents[0])
          : { u: 0, v: 0 };
        const cands = axialNeighbors(base).filter((c) => !used.has(cellKey(c)));
        const chosen = cands[0] || { u: node * 2, v: 0 };
        placed.set(node, chosen);
        used.add(cellKey(chosen));
      }
    }
    return placed;
  }

  function embedMoleculeCoords(mol) {
    const n = mol.atoms.length;
    if (!n) return [];
    const adj = Array.from({ length: n }, () => new Set());
    for (const e of mol.edges) {
      if (e.a == null || e.b == null) continue;
      if (e.a === e.b) continue;
      adj[e.a].add(e.b);
      adj[e.b].add(e.a);
    }
    const visited = new Set();
    const components = [];
    for (let i = 0; i < n; i++) {
      if (visited.has(i)) continue;
      const comp = [];
      const queue = [i];
      visited.add(i);
      while (queue.length) {
        const cur = queue.shift();
        comp.push(cur);
        for (const nb of adj[cur]) {
          if (!visited.has(nb)) { visited.add(nb); queue.push(nb); }
        }
      }
      components.push(comp);
    }

    const coords = new Array(n);
    let cursorU = 0;
    for (const comp of components) {
      const placed = placeComponent(comp, adj);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const [node, p] of placed) {
        minU = Math.min(minU, p.u); maxU = Math.max(maxU, p.u);
        minV = Math.min(minV, p.v); maxV = Math.max(maxV, p.v);
      }
      const centerV = Math.round((minV + maxV) / 2);
      const shiftU = cursorU - minU;
      for (const [node, p] of placed) {
        coords[node] = { u: p.u + shiftU, v: p.v - centerV };
      }
      cursorU += (maxU - minU) + 2;
    }

    let sumU = 0, sumV = 0;
    for (const c of coords) { sumU += c.u; sumV += c.v; }
    const offU = Math.round(sumU / n);
    const offV = Math.round(sumV / n);
    for (let i = 0; i < n; i++) coords[i] = { u: coords[i].u - offU, v: coords[i].v - offV };
    return coords;
  }

  // ---------------------------------------------------------- shape cache API
  let globalTemplates = [];
  const shapeCache = new Map();

  function setTemplates(templates) {
    globalTemplates = Array.isArray(templates) ? templates : [];
    shapeCache.clear();
  }

  function getMoleculeShape(molString, templates) {
    const pool = templates || globalTemplates;
    const cacheKey = String(molString);
    if (pool === globalTemplates && shapeCache.has(cacheKey)) return shapeCache.get(cacheKey);
    const mol = parseMolecule(molString);
    let coords = null;
    let source = "embed";
    let templateLabel = null;
    for (const t of pool) {
      const m = matchMoleculeToTemplate(mol, t);
      if (m) {
        coords = m.coords;
        source = "template";
        templateLabel = t.label || null;
        break;
      }
    }
    if (!coords) {
      for (const t of pool) {
        const m = matchMoleculeToTemplate(mol, t, { ignoreTypes: true });
        if (m) {
          coords = m.coords;
          source = "template-relaxed";
          templateLabel = t.label || null;
          break;
        }
      }
    }
    if (!coords) coords = embedMoleculeCoords(mol);
    let cx = 0, cy = 0;
    for (const c of coords) {
      const p = axialToPixel(c.u, c.v, 1);
      cx += p.x; cy += p.y;
    }
    const n = coords.length || 1;
    const shape = {
      mol,
      molString: String(molString),
      coords,
      source,
      templateLabel,
      centerOffset: { x: cx / n, y: cy / n },
    };
    if (pool === globalTemplates) shapeCache.set(cacheKey, shape);
    return shape;
  }

  function shapeAtomsAndBondsFromStrings(molStrings) {
    // Fallback builder when no .puzzle geometry is available.
    const atoms = [];
    const bonds = [];
    const coords = [];
    let cursorU = 0;
    for (const str of molStrings || []) {
      const shape = getMoleculeShape(str);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const c of shape.coords) {
        minU = Math.min(minU, c.u); maxU = Math.max(maxU, c.u);
        minV = Math.min(minV, c.v); maxV = Math.max(maxV, c.v);
      }
      const centerV = Math.round((minV + maxV) / 2);
      const shiftU = cursorU - minU;
      const offset = atoms.length;
      shape.coords.forEach((c, i) => {
        const atom = shape.mol.atoms[i];
        atoms.push({ type: atom ? atom.type : "unknown", u: c.u + shiftU, v: c.v - centerV });
        coords.push({ u: c.u + shiftU, v: c.v - centerV });
      });
      for (const e of shape.mol.edges) {
        bonds.push({ a: e.a + offset, b: e.b + offset, types: e.types.slice() });
      }
      cursorU += (maxU - minU) + 2;
    }
    return { atoms, bonds, coords };
  }

  // ------------------------------------------------------- .puzzle parser v3
  function parsePuzzleBytes(input) {
    let bytes = input;
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    else if (ArrayBuffer.isView(bytes)) {
      bytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 0;
    const need = (n) => {
      if (pos + n > bytes.length) throw new Error("unexpected end of puzzle file");
    };
    const u8 = () => { need(1); return dv.getUint8(pos++); };
    const i8 = () => { const v = u8(); return v > 127 ? v - 256 : v; };
    const u32 = () => { need(4); const v = dv.getUint32(pos, true); pos += 4; return v; };
    const u64 = () => { need(8); const v = dv.getBigUint64(pos, true); pos += 8; return Number(v); };
    const string = () => {
      let len = 0, shift = 0;
      while (true) {
        const b = u8();
        len |= (b & 0x7f) << shift;
        shift += 7;
        if (!(b & 0x80)) break;
      }
      need(len);
      const raw = bytes.slice(pos, pos + len);
      pos += len;
      return new TextDecoder("utf-8").decode(raw);
    };
    const molecule = () => {
      const nAtoms = u32();
      const atoms = [];
      for (let i = 0; i < nAtoms; i++) {
        const code = u8();
        const u = i8();
        const v = i8();
        atoms.push({ code, type: ATOM_CODE_NAMES[code] || ("atom-" + code), u, v });
      }
      const nBonds = u32();
      const bonds = [];
      for (let i = 0; i < nBonds; i++) {
        const type = u8();
        const fu = i8(), fv = i8(), tu = i8(), tv = i8();
        bonds.push({ type, type_names: bondTypesFromMask(type), from: [fu, fv], to: [tu, tv] });
      }
      return { atoms, bonds };
    };

    const version = u32();
    if (version !== 3) throw new Error("unsupported puzzle format version " + version);
    const name = string();
    const creator = u64();
    const partsAvailable = u64();
    const nInputs = u32();
    const inputs = [];
    for (let i = 0; i < nInputs; i++) inputs.push(molecule());
    const nOutputs = u32();
    const outputs = [];
    for (let i = 0; i < nOutputs; i++) outputs.push(molecule());
    const outputScale = u32();
    let production = null;
    try {
      if (u8()) {
        const shrinkLeft = !!u8();
        const shrinkRight = !!u8();
        const isolate = !!u8();
        const nCabinets = u32();
        const cabinets = [];
        for (let i = 0; i < nCabinets; i++) {
          const cu = i8(), cv = i8();
          const ctype = string();
          cabinets.push({ u: cu, v: cv, type: ctype });
        }
        const nConduits = u32();
        const conduits = [];
        for (let i = 0; i < nConduits; i++) {
          i8(); i8(); i8(); i8();
          const nHex = u32();
          const hexes = [];
          for (let j = 0; j < nHex; j++) hexes.push({ u: i8(), v: i8() });
          conduits.push(hexes);
        }
        const nVials = u32();
        const vials = [];
        for (let i = 0; i < nVials; i++) {
          const vu = i8(), vv = i8();
          const style = u8();
          const count = u32();
          vials.push({ u: vu, v: vv, style, count });
        }
        production = { shrink_left: shrinkLeft, shrink_right: shrinkRight, isolate, cabinets, conduits, vials };
      }
    } catch (err) {
      production = null;
    }
    return {
      name, creator, parts_available: partsAvailable,
      inputs, outputs, output_scale: outputScale, production,
    };
  }

  // -------------------------------------------------------- molecule SVG preview
  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) el.setAttribute(k, String(v));
      }
    }
    return el;
  }

  function renderMoleculeSVG(molString, options) {
    const opts = Object.assign(
      { width: 190, height: 140, showNames: true, small: false, shape: null },
      options || {}
    );
    const width = opts.width;
    const height = opts.height;
    const shape = opts.shape || getMoleculeShape(molString, opts.templates);
    const mol = shape.mol;
    const coords = shape.coords;
    const n = coords.length;

    const svg = svgEl("svg", {
      class: "molecule-svg" + (opts.small ? " small" : ""),
      viewBox: `0 0 ${width} ${height}`,
      width: "100%",
      height: "100%",
      role: "img",
      "aria-label": molString,
    });
    const titleEl = svgEl("title");
    titleEl.textContent = molString;
    svg.appendChild(titleEl);
    if (!n) return svg;

    const unitPts = coords.map((c) => axialToPixel(c.u, c.v, 1));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of unitPts) {
      minX = Math.min(minX, c.x - 1.0);
      maxX = Math.max(maxX, c.x + 1.0);
      minY = Math.min(minY, c.y - 0.9);
      maxY = Math.max(maxY, c.y + 0.9);
    }
    const pad = opts.small ? 5 : 12;
    const spanX = Math.max(maxX - minX, 0.001);
    const spanY = Math.max(maxY - minY, 0.001);
    const size = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const px = (p) => ({
      x: width / 2 + (p.x - cx) * size,
      y: height / 2 + (p.y - cy) * size,
    });
    const positions = unitPts.map(px);

    // Faint hex background tiles.
    for (const p of positions) {
      svg.appendChild(svgEl("path", {
        d: hexPathD(p.x, p.y, size * 0.94),
        fill: "rgba(120,145,200,0.07)",
        stroke: "rgba(140,165,220,0.22)",
        "stroke-width": opts.small ? 0.6 : 1,
      }));
    }

    const atomR = Math.min(size * 0.50, opts.small ? 10 : 28);

    // Bonds.
    for (const edge of mol.edges) {
      const p1 = positions[edge.a];
      const p2 = positions[edge.b];
      if (!p1 || !p2) continue;
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dist = Math.max(Math.hypot(dx, dy), 0.001);
      const nx = -dy / dist;
      const ny = dx / dist;
      const types = edge.types && edge.types.length ? edge.types : ["normal"];
      types.forEach((type, idx) => {
        const style = BOND_STYLE[type] || BOND_STYLE.normal;
        const offset = (idx - (types.length - 1) / 2) * Math.max(1.4, atomR * 0.16);
        const line = svgEl("line", {
          x1: p1.x + nx * offset,
          y1: p1.y + ny * offset,
          x2: p2.x + nx * offset,
          y2: p2.y + ny * offset,
          stroke: style.color,
          "stroke-width": Math.max(1.2, Math.min(style.width * (size / 42), 4)),
          "stroke-linecap": "round",
          opacity: 0.95,
        });
        const tt = svgEl("title");
        const a0 = mol.atoms[edge.a];
        const b0 = mol.atoms[edge.b];
        tt.textContent = `${a0 ? a0.type : "?"} - ${b0 ? b0.type : "?"}: ${types.join("+")}`;
        line.appendChild(tt);
        svg.appendChild(line);
      });
    }

    // Atoms.
    for (let i = 0; i < n; i++) {
      const atom = mol.atoms[i];
      const p = positions[i];
      const meta = atomMeta(atom ? atom.type : "?");
      const g = svgEl("g");
      const title = svgEl("title");
      title.textContent = atom ? atom.name : "atom";
      g.appendChild(title);
      g.appendChild(svgEl("circle", {
        cx: p.x, cy: p.y, r: atomR,
        fill: meta.color,
        stroke: "rgba(255,255,255,0.75)",
        "stroke-width": opts.small ? 1.2 : 1.8,
      }));
      const sym = svgEl("text", {
        x: p.x, y: p.y + atomR * 0.34,
        "text-anchor": "middle",
        fill: meta.text,
        "font-size": atomR * 0.88,
        "font-weight": 800,
        "font-family": "ui-sans-serif, system-ui, sans-serif",
      });
      sym.textContent = meta.symbol;
      g.appendChild(sym);
      if (opts.showNames && !opts.small && n <= 8) {
        const nameEl = svgEl("text", {
          x: p.x, y: p.y + atomR + Math.max(7, size * 0.16),
          "text-anchor": "middle",
          fill: "#a9bad8",
          "font-size": Math.max(7, Math.min(10, size * 0.20)),
          "font-family": "ui-sans-serif, system-ui, sans-serif",
        });
        nameEl.textContent = meta.name;
        g.appendChild(nameEl);
      }
      svg.appendChild(g);
    }
    return svg;
  }

  global.OMVisual = {
    SVG_NS,
    ATOM_META,
    ATOM_CODE_NAMES,
    BOND_BITS,
    BOND_STYLE,
    GLYPH_META,
    DIRECTIONS,
    atomMeta,
    bondTypesFromMask,
    normalizeGlyphOp,
    glyphMeta,
    axialKey,
    cellKey,
    axialAdd,
    axialSub,
    axialNeighbors,
    axialDistance,
    axialToPixel,
    cellToPixel,
    roundAxial,
    pixelToAxial,
    hexCorners,
    pointsToPath,
    hexPathD,
    rotateOffset,
    convexHull,
    parseMolecule,
    templateFromPuzzleMolecule,
    matchMoleculeToTemplate,
    embedMoleculeCoords,
    setTemplates,
    getMoleculeShape,
    shapeAtomsAndBondsFromStrings,
    parsePuzzleBytes,
    svgEl,
    renderMoleculeSVG,
  };
})(typeof window !== "undefined" ? window : globalThis);
