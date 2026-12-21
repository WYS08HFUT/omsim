/* SVG renderer for the Opus Magnum hex machine scene.
 *
 * Renders elements using simple geometry only (no game art assets):
 *   atom       -> colored circle with element symbol + type label
 *   bond       -> line(s) between atom centers
 *   arm        -> base joint + line segment + grabber
 *   glyph      -> hex footprint cells + text label
 *   track      -> polyline (base rail + dashed center)
 *   I/O zone   -> dashed convex hull around the molecule atoms
 *   collision  -> pulsing red hex highlight
 *   history    -> semi-transparent trail lines
 */
(function (global) {
  "use strict";

  const V = global.OMVisual;
  const SVG_NS = "http://www.w3.org/2000/svg";

  function browserElement(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) el.setAttribute(k, String(v));
      }
    }
    return el;
  }

  function hexToRgba(hex, alpha) {
    const h = String(hex || "#ffffff").replace("#", "");
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    const r = parseInt(full.slice(0, 2), 16) || 148;
    const g = parseInt(full.slice(2, 4), 16) || 163;
    const b = parseInt(full.slice(4, 6), 16) || 184;
    return "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
  }

  function clamp01(x) { return Math.max(0, Math.min(1, x)); }

  const TRACE_TYPE_NAMES = [
    null, "salt", "air", "earth", "fire", "water", "quicksilver", "gold",
    "silver", "copper", "iron", "tin", "lead", "vitae", "mors",
    "repeating-placeholder", "quintessence",
  ];

  function traceAtomMeta(typeCode) {
    const name = TRACE_TYPE_NAMES[typeCode] || "salt";
    return V.atomMeta(name);
  }

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function wrapLabel(label, maxChars) {
    const text = String(label || "").toUpperCase();
    if (text.length <= maxChars) return [text];
    const words = text.split(/[\s-]+/).filter(Boolean);
    if (words.length > 1) {
      const lines = [];
      let cur = "";
      for (const w of words) {
        if (!cur) cur = w;
        else if ((cur + " " + w).length <= maxChars) cur += " " + w;
        else { lines.push(cur); cur = w; }
      }
      if (cur) lines.push(cur);
      return lines;
    }
    const mid = Math.ceil(text.length / 2);
    return [text.slice(0, mid), text.slice(mid)];
  }

  function buildTraceEdges(atoms, disjoint) {
    const posMap = new Map();
    atoms.forEach((a, i) => posMap.set(a.u + "," + a.v, i));
    const edges = [];
    const seen = new Set();
    for (let i = 0; i < atoms.length; i++) {
      const a = atoms[i];
      for (let d = 0; d < 6; d++) {
        const types = [];
        if (a.bonds & (1 << d)) types.push("normal");
        if (a.bonds & (1 << (6 + d))) types.push("triplex_R");
        if (a.bonds & (1 << (12 + d))) types.push("triplex_Y");
        if (a.bonds & (1 << (18 + d))) types.push("triplex_K");
        if (!types.length) continue;
        const dir = V.DIRECTIONS[d];
        const j = posMap.get((a.u + dir.u) + "," + (a.v + dir.v));
        if (j == null) continue;
        const key = i < j ? i + ":" + j : j + ":" + i;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ a: i, b: j, types });
      }
    }
    for (const d of disjoint || []) {
      if (!Array.isArray(d) || d.length < 4) continue;
      const i = posMap.get(d[0] + "," + d[1]);
      const j = posMap.get(d[2] + "," + d[3]);
      if (i == null || j == null || i === j) continue;
      const key = i < j ? i + ":" + j : j + ":" + i;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ a: i, b: j, types: ["disjoint"] });
    }
    return edges;
  }

  function traceAtom([u, v, typeCode, bonds]) {
    return { u, v, typeCode, bonds };
  }

  // Use exact cells only. Multiple entries can occupy one cell in overlap
  // solutions, so prefer the original element and consume each index once.
  function cellLookup(atoms) {
    const cells = new Map();
    atoms.forEach((atom, i) => {
      const key = V.cellKey(atom);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(i);
    });
    return (cell, typeCode) => {
      const list = cells.get(V.cellKey(cell));
      if (!list || !list.length) return -1;
      const j = list.findIndex((i) => atoms[i].typeCode === typeCode);
      return list.splice(Math.max(0, j), 1)[0];
    };
  }

  function motionPosition(move, end, t) {
    // Like collision.c, work backwards from the pre-glyph destination.
    // Rotation centers are the base for a swing and the held atom for a pivot.
    if (move.rotation) {
      const center = { u: move.center[0], v: move.center[1] };
      const offset = V.rotateOffset(V.axialSub(end, center), (t - 1) * move.rotation);
      return V.axialAdd(center, offset);
    }
    return { u: end.u + (t - 1) * move.delta[0], v: end.v + (t - 1) * move.delta[1] };
  }

  function buildTraceTransition(prev, next) {
    const before = prev.atoms.map(traceAtom);
    const paths = before.map((from) => ({ from }));
    const edges = new Map();
    function addEdges(atoms, disjoint, ids, field) {
      for (const e of buildTraceEdges(atoms, disjoint)) {
        const a = ids ? ids[e.a] : e.a, b = ids ? ids[e.b] : e.b;
        const idA = Math.min(a, b), idB = Math.max(a, b);
        const key = idA + "|" + idB;
        if (!edges.has(key)) edges.set(key, { idA, idB });
        edges.get(key)[field] = e.types;
      }
    }
    addEdges(before, prev.disjoint, null, "prevTypes");
    if (!next || next.cycle !== prev.cycle + 1 || !Array.isArray(next.moves)) {
      return { prev, next, paths, edges: [...edges.values()], canAnimate: false };
    }

    const after = next.atoms.map(traceAtom);
    const takeSource = cellLookup(before);
    const takeTarget = cellLookup(after);
    const ids = new Array(after.length);
    function pair(i, target) {
      const j = takeTarget(target, target.typeCode);
      if (j < 0) return;
      ids[j] = i;
      paths[i].to = after[j];
    }

    // Reserve all moving atoms first, including a moving input that gets
    // replaced with an identical atom in the very same cycle.
    for (const move of next.moves) {
      const moving = move.atoms.map(traceAtom);
      const movingIds = [];
      for (const end of moving) {
        const origin = motionPosition(move, end, 0);
        let i = takeSource(origin, end.typeCode);
        if (i < 0) i = paths.push({}) - 1; // created before the motion phase
        Object.assign(paths[i], { move, origin, end });
        movingIds.push(i);
        pair(i, end);
      }
      if (moving.length > 1) addEdges(moving, null, movingIds, "movingTypes");
    }
    before.forEach((atom, i) => {
      if (!paths[i].move) pair(i, atom);
    });
    after.forEach((to, j) => {
      if (ids[j] == null) ids[j] = paths.push({ to }) - 1;
    });
    addEdges(after, next.disjoint, ids, "nextTypes");
    return { prev, next, paths, edges: [...edges.values()], canAnimate: true };
  }

  // Refill the input only once the carried atom is clear of it.
  function arrivalFade(t) { return clamp01(5 * t - 4); }

  function sampleTraceAtoms(transition, t) {
    if (!transition.canAnimate) t = 0;
    return transition.paths.map(({ from, to, move, origin, end }) => {
      if (t === 0) return { ...(from || origin || to), opacity: from ? 1 : 0 };
      const pos = move ? motionPosition(move, end, t) : (from || to);
      const movingType = (end || from || to).typeCode;
      const converted = to && movingType !== to.typeCode && t >= (move ? 0.8 : 0.5);
      let status = converted ? "converted" : null;
      let opacity = 1;
      if (!from && !move) {
        status = "generated";
        opacity = arrivalFade(t);
      } else if (!to) {
        status = "consumed";
        opacity = move ? 1 - arrivalFade(t) : 1 - clamp01(t * 5);
      }
      return {
        u: pos.u, v: pos.v, origin, opacity, status,
        typeCode: converted ? to.typeCode : movingType,
      };
    });
  }

  // The video exporter supplies a lightweight SVG writer instead of a browser DOM.
  function createRenderer(container, svgEl = browserElement) {
    function makeLayer(parent, cls) {
      const g = svgEl("g", { class: cls });
      parent.appendChild(g);
      return g;
    }

    const svg = svgEl("svg", {
      class: "board-svg",
      role: "img",
      preserveAspectRatio: "xMidYMid meet",
    });
    container.innerHTML = "";
    container.appendChild(svg);

    const sceneRoot = makeLayer(svg, "scene-root");
    const gridLayer = makeLayer(sceneRoot, "layer-grid");
    const coordLayer = makeLayer(gridLayer, "layer-coords hidden");
    const trackLayer = makeLayer(sceneRoot, "layer-tracks");
    const ioLayer = makeLayer(sceneRoot, "layer-io");
    const glyphLayer = makeLayer(sceneRoot, "layer-glyphs");
    const providedHistoryLayer = makeLayer(sceneRoot, "layer-provided-history");
    const historyLayer = makeLayer(sceneRoot, "layer-history");
    const bondLayer = makeLayer(sceneRoot, "layer-bonds");
    const atomLayer = makeLayer(sceneRoot, "layer-atoms");
    const collisionLayer = makeLayer(sceneRoot, "layer-collision");
    const armLayer = makeLayer(sceneRoot, "layer-arms");
    const overlayLayer = makeLayer(sceneRoot, "layer-overlay");

    let scene = null;
    let view = { x: 0, y: 0, w: 100, h: 100 };
    let userView = null;
    let options = {
      showHistory: true,
      showCoords: false,
      showTracks: true,
      showLabels: true,
      showGrid: true,
    };
    let stationGroups = new Map();

    function applyView() {
      svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    }

    function fitView() {
      if (!scene) return;
      const b = scene.bounds;
      const pad = scene.hexSize * 0.6;
      view = {
        x: b.minX - pad,
        y: b.minY - pad,
        w: b.width + pad * 2,
        h: b.height + pad * 2,
      };
      userView = Object.assign({}, view);
      applyView();
    }

    function setView(v) {
      view = Object.assign({}, v);
      userView = Object.assign({}, v);
      applyView();
    }
    function getView() { return Object.assign({}, view); }
    function getFitView() {
      if (!scene) return { x: 0, y: 0, w: 100, h: 100 };
      const b = scene.bounds;
      const pad = scene.hexSize * 0.6;
      return { x: b.minX - pad, y: b.minY - pad, w: b.width + pad * 2, h: b.height + pad * 2 };
    }
    function resetView() { fitView(); }

    function screenToWorld(clientX, clientY) {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return { x: 0, y: 0 };
      const out = pt.matrixTransform(ctm.inverse());
      return { x: out.x, y: out.y };
    }

    // ---------------------------------------------------------- static build
    function buildStatic() {
      clearEl(gridLayer);
      clearEl(coordLayer);
      clearEl(trackLayer);
      clearEl(ioLayer);
      clearEl(glyphLayer);
      clearEl(providedHistoryLayer);
      stationGroups = new Map();
      if (!scene) return;
      const H = scene.hexSize;
      const cellPx = (c) => V.cellToPixel(c, H);

      // Hex grid background.
      const gridBg = makeLayer(gridLayer, "grid-bg");
      const ab = scene.axialBounds;
      for (let u = ab.minU; u <= ab.maxU; u++) {
        for (let v = ab.minV; v <= ab.maxV; v++) {
          const p = V.axialToPixel(u, v, H);
          gridBg.appendChild(svgEl("path", {
            d: V.hexPathD(p.x, p.y, H * 0.985),
            fill: ((u * 3 + v * 5) % 4 === 0) ? "rgba(120,145,205,0.04)" : "rgba(120,145,205,0.015)",
            stroke: "rgba(125,150,205,0.16)",
            "stroke-width": 1,
          }));
          const t = svgEl("text", {
            x: p.x, y: p.y,
            "text-anchor": "middle",
            "dominant-baseline": "central",
            fill: "rgba(170,190,230,0.35)",
            "font-size": Math.max(6, H * 0.18),
            "font-family": "ui-monospace, monospace",
            "pointer-events": "none",
          });
          t.textContent = u + "," + v;
          coordLayer.appendChild(t);
        }
      }
      gridLayer.appendChild(coordLayer);
      coordLayer.classList.toggle("hidden", !options.showCoords);
      gridLayer.classList.toggle("hidden", !options.showGrid);

      // Tracks.
      const kindColors = { input: "#38bdf8", glyph: "#f5b942", output: "#34d399", provided: "#b388ff", solution: "#9db7ff" };
      for (const tr of scene.tracks || []) {
        const pts = tr.points.map((c) => cellPx(c));
        const g = svgEl("g", { class: "track-group" });
        if (Array.isArray(tr.cells)) {
          for (const cell of tr.cells) {
            const cp = cellPx(cell);
            g.appendChild(svgEl("path", {
              d: V.hexPathD(cp.x, cp.y, H * 0.86),
              fill: "rgba(148,163,184,0.12)",
              stroke: "rgba(160,180,220,0.55)",
              "stroke-width": 1.4,
            }));
          }
        }
        if (pts.length < 2) {
          if (Array.isArray(tr.cells) && tr.cells.length) trackLayer.appendChild(g);
          continue;
        }
        const d = V.pointsToPath(pts, false);
        g.appendChild(svgEl("path", {
          d, fill: "none", stroke: "#0b1324", "stroke-width": 13,
          "stroke-linecap": "round", "stroke-linejoin": "round", opacity: 0.9,
        }));
        g.appendChild(svgEl("path", {
          d, fill: "none", stroke: "#263656", "stroke-width": 8.5,
          "stroke-linecap": "round", "stroke-linejoin": "round", opacity: 0.95,
        }));
        g.appendChild(svgEl("path", {
          d, fill: "none",
          stroke: kindColors[tr.kind] || kindColors.glyph,
          "stroke-width": 2.2,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "stroke-dasharray": "5 7",
          opacity: 0.7,
        }));
        const title = svgEl("title");
        title.textContent = "Track · " + (tr.label || tr.kind);
        g.appendChild(title);
        trackLayer.appendChild(g);
      }
      trackLayer.classList.toggle("hidden", !options.showTracks);

      // Input/output zones (dashed convex hulls + ghost molecules).
      const ioZones = (scene.inputZones || []).concat(
        scene.outputZones || (scene.outputZone ? [scene.outputZone] : [])
      );
      for (const zone of ioZones) {
        const isOutput = zone.kind === "output";
        const color = isOutput ? "#f5b942" : "#38bdf8";
        const g = svgEl("g", { class: "io-zone " + zone.kind });
        const cornerPts = [];
        for (const atom of zone.atoms) {
          const p = cellPx(atom.cell);
          for (const corner of V.hexCorners(p.x, p.y, H * 1.08)) cornerPts.push(corner);
        }
        const hull = V.convexHull(cornerPts);
        const poly = svgEl("polygon", {
          points: hull.map((p) => p.x.toFixed(1) + "," + p.y.toFixed(1)).join(" "),
          fill: hexToRgba(color, isOutput ? 0.06 : 0.07),
          stroke: color,
          "stroke-opacity": 0.85,
          "stroke-width": 2.5,
          "stroke-dasharray": "9 7",
          "stroke-linejoin": "round",
        });
        g.appendChild(poly);
        const title = svgEl("title");
        title.textContent = zone.label + " · " + (zone.fullSubtitle || zone.subtitle);
        poly.appendChild(title);

        // Ghost atoms/bonds inside the zone.
        const ghost = svgEl("g", { class: "ghost-mol", opacity: isOutput ? 0.48 : 0.62 });
        drawMoleculeGeometry(ghost, {
          shape: {
            mol: {
              atoms: zone.atoms.map((a) => ({ type: a.type })),
              edges: zone.bonds,
            },
            coords: zone.atoms.map((a) => ({ u: a.cell.u - zone.anchor.u, v: a.cell.v - zone.anchor.v })),
          },
          anchor: zone.anchor,
        }, H, { ghost: true });
        g.appendChild(ghost);

        // Label above the region.
        let minX = Infinity, maxX = -Infinity, minY = Infinity;
        for (const p of hull) {
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y);
        }
        const labelX = (minX + maxX) / 2;
        const labelY = minY - 14;
        const text = svgEl("text", {
          x: labelX, y: labelY,
          "text-anchor": "middle",
          fill: color,
          "font-size": 11.5,
          "font-weight": 700,
          "letter-spacing": "0.06em",
          "font-family": "ui-sans-serif, system-ui, sans-serif",
          "paint-order": "stroke",
          stroke: "#0a1020",
          "stroke-width": 4,
          "stroke-linejoin": "round",
        });
        const shortSub = zone.subtitle.length > 30 ? zone.subtitle.slice(0, 28) + "…" : zone.subtitle;
        text.textContent = zone.label.toUpperCase() + " · " + shortSub;
        g.appendChild(text);
        ioLayer.appendChild(g);
      }

      // Glyph stations.
      for (const st of scene.stations || []) {
        const g = svgEl("g", { class: "glyph-station", "data-op": st.op });
        const color = st.meta.color;
        for (const c of st.cells) {
          const p = cellPx(c);
          const isOrigin = c.u === st.anchor.u && c.v === st.anchor.v;
          g.appendChild(svgEl("path", {
            d: V.hexPathD(p.x, p.y, H * 0.93),
            fill: color,
            "fill-opacity": isOrigin ? 0.22 : 0.11,
            stroke: color,
            "stroke-opacity": isOrigin ? 0.95 : 0.62,
            "stroke-width": isOrigin ? 2.6 : 1.6,
            class: isOrigin ? "glyph-origin" : "glyph-cell",
          }));
        }
        // Glyph symbol faintly in the origin hex.
        const originPx = cellPx(st.anchor);
        const sym = svgEl("text", {
          x: originPx.x, y: originPx.y + H * 0.22,
          "text-anchor": "middle",
          fill: color,
          "fill-opacity": 0.28,
          "font-size": H * 0.85,
          "font-weight": 700,
          "pointer-events": "none",
        });
        sym.textContent = st.meta.glyph || "◆";
        g.appendChild(sym);

        // Label across station centroid.
        let minX = Infinity, maxX = -Infinity;
        for (const c of st.cells) {
          const p = cellPx(c);
          minX = Math.min(minX, p.x - H * 0.86);
          maxX = Math.max(maxX, p.x + H * 0.86);
        }
        const availableW = Math.max(maxX - minX, H * 1.65);
        const singleCell = st.cells.length === 1;
        const lines = wrapLabel(st.displayLabel || st.meta.label, singleCell ? 9 : 13);
        const maxLineLen = Math.max(...lines.map((l) => l.length), 1);
        const fontSize = Math.max(7.5, Math.min(12.5, availableW / (maxLineLen * 0.62)));
        const text = svgEl("text", {
          x: st.centroid.x,
          y: st.centroid.y - (lines.length - 1) * fontSize * 0.56 + fontSize * 0.34,
          "text-anchor": "middle",
          fill: "#f5f8ff",
          "font-size": fontSize,
          "font-weight": 800,
          "letter-spacing": "0.04em",
          "font-family": "ui-sans-serif, system-ui, sans-serif",
          "paint-order": "stroke",
          stroke: "#070c18",
          "stroke-width": 3.2,
          "stroke-linejoin": "round",
          "pointer-events": "none",
          class: "glyph-label",
        });
        lines.forEach((line, idx) => {
          const ts = svgEl("tspan", {
            x: st.centroid.x,
            dy: idx === 0 ? 0 : fontSize * 1.12,
          });
          ts.textContent = line;
          text.appendChild(ts);
        });
        g.appendChild(text);
        const title = svgEl("title");
        title.textContent = (st.displayLabel || st.meta.label) + " (" + st.op + ") · " + st.meta.description;
        g.appendChild(title);
        glyphLayer.appendChild(g);
        stationGroups.set(st.id, g);
      }
      glyphLayer.classList.toggle("hidden", !options.showLabels);

      // Provided history lines from result["layout"]["history"].
      for (const pts of scene.providedHistory || []) {
        const px = pts.map((c) => cellPx(c));
        providedHistoryLayer.appendChild(svgEl("polyline", {
          points: px.map((p) => p.x.toFixed(1) + "," + p.y.toFixed(1)).join(" "),
          fill: "none",
          stroke: "#9db7ff",
          "stroke-width": 3,
          "stroke-opacity": 0.22,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }));
      }
    }

    // ----------------------------------------------------- molecule geometry
    function drawMoleculeGeometry(parent, model, H, opts) {
      const o = opts || {};
      const shape = model.shape;
      const anchor = model.anchor;
      const coords = shape.coords || [];
      const mol = shape.mol || { atoms: [], edges: [] };
      const positions = coords.map((c) => {
        const p = V.axialToPixel(anchor.u + c.u, anchor.v + c.v, H);
        return p;
      });
      const atomR = H * 0.50;

      // Bonds.
      for (const edge of mol.edges || []) {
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
          const style = V.BOND_STYLE[type] || V.BOND_STYLE.normal;
          const offset = (idx - (types.length - 1) / 2) * 4.0;
          const line = svgEl("line", {
            x1: p1.x + nx * offset,
            y1: p1.y + ny * offset,
            x2: p2.x + nx * offset,
            y2: p2.y + ny * offset,
            stroke: style.color,
            "stroke-width": o.ghost ? 2.0 : style.width,
            "stroke-linecap": "round",
            opacity: 0.95,
          });
          parent.appendChild(line);
        });
      }

      // Atoms.
      for (let i = 0; i < coords.length; i++) {
        const atom = (mol.atoms || [])[i];
        const meta = V.atomMeta(atom ? atom.type : "?");
        const p = positions[i];
        const g = svgEl("g", { class: "atom-unit" });
        if (!o.ghost) {
          const title = svgEl("title");
          title.textContent = (atom ? atom.name : "atom") + " @ (" + Math.round(anchor.u + coords[i].u) + "," + Math.round(anchor.v + coords[i].v) + ")";
          g.appendChild(title);
        }
        const ringColor = model.status === "produced"
          ? "#34d399"
          : model.status === "consumed"
          ? "#fb7185"
          : "rgba(255,255,255,0.78)";
        g.appendChild(svgEl("circle", {
          cx: p.x, cy: p.y, r: atomR + (o.ghost ? 0 : 1.8),
          fill: "none",
          stroke: ringColor,
          "stroke-width": model.status && model.status !== "normal" ? 2.4 : 1.6,
          "stroke-opacity": model.status && model.status !== "normal" ? 0.95 : (o.ghost ? 0.5 : 0.55),
        }));
        g.appendChild(svgEl("circle", {
          cx: p.x, cy: p.y, r: atomR,
          fill: meta.color,
          stroke: "rgba(255,255,255,0.75)",
          "stroke-width": o.ghost ? 1.2 : 1.7,
        }));
        const sym = svgEl("text", {
          x: p.x, y: p.y + atomR * 0.34,
          "text-anchor": "middle",
          fill: meta.text,
          "font-size": atomR * 0.88,
          "font-weight": 800,
          "font-family": "ui-sans-serif, system-ui, sans-serif",
          "pointer-events": "none",
        });
        sym.textContent = meta.symbol;
        g.appendChild(sym);
        if (!o.ghost && options.showLabels && coords.length <= 9) {
          const nameEl = svgEl("text", {
            x: p.x, y: p.y + atomR + H * 0.27,
            "text-anchor": "middle",
            fill: "#c4d2ec",
            "font-size": Math.max(7, H * 0.21),
            "font-weight": 600,
            "font-family": "ui-sans-serif, system-ui, sans-serif",
            "paint-order": "stroke",
            stroke: "#070c18",
            "stroke-width": 2.6,
            "pointer-events": "none",
          });
          nameEl.textContent = meta.name;
          g.appendChild(nameEl);
        }
        parent.appendChild(g);
      }
    }

    // --------------------------------------------------------- frame render
    function render(frameIndex, t, opt) {
      if (opt) Object.assign(options, opt);
      if (!scene) return;
      renderSolution(frameIndex, t);
    }

    function findTraceFrameIndex(frames, cycle) {
      let lo = 0, hi = frames.length - 1, best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid].cycle <= cycle) { best = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      return best;
    }

    function traceSceneCellSets(scene) {
      if (scene._traceCellSets) return scene._traceCellSets;
      const inputCells = new Set();
      const outputCells = new Set();
      const glyphCells = new Set();
      for (const z of scene.inputZones || []) {
        for (const a of z.atoms) inputCells.add(a.cell.u + "," + a.cell.v);
      }
      for (const z of scene.outputZones || []) {
        for (const a of z.atoms) outputCells.add(a.cell.u + "," + a.cell.v);
      }
      for (const st of scene.stations || []) {
        for (const c of st.cells) glyphCells.add(c.u + "," + c.v);
      }
      scene._traceCellSets = { inputCells, outputCells, glyphCells };
      return scene._traceCellSets;
    }

    function drawTraceAtom(svgParent, a, H, options, status) {
      const meta = traceAtomMeta(a.typeCode);
      const p = V.axialToPixel(a.u, a.v, H);
      const r = H * 0.42;
      const g = svgEl("g", { class: "trace-atom" + (status ? " trace-" + status : ""), opacity: a.opacity });
      const ringColor = status === "generated" ? "#5eead4"
        : status === "converted" ? "#f5b942"
        : status === "delivered" ? "#fbbf24"
        : status === "consumed" ? "#fb7185"
        : "rgba(255,255,255,0.78)";
      if (status) {
        g.appendChild(svgEl("circle", {
          cx: p.x, cy: p.y, r: r + 3.5,
          fill: "none", stroke: ringColor, "stroke-width": 2.4,
          "stroke-opacity": 0.9,
        }));
        g.appendChild(svgEl("circle", {
          cx: p.x, cy: p.y, r: r + 6.5,
          fill: "none", stroke: ringColor, "stroke-width": 1.4,
          "stroke-opacity": 0.45, "stroke-dasharray": "3 4",
        }));
      }
      g.appendChild(svgEl("circle", {
        cx: p.x, cy: p.y, r,
        fill: meta.color,
        stroke: status ? ringColor : "rgba(255,255,255,0.75)",
        "stroke-width": status ? 2.2 : 1.6,
      }));
      const sym = svgEl("text", {
        x: p.x, y: p.y + r * 0.34,
        "text-anchor": "middle",
        fill: meta.text,
        "font-size": r * 0.86,
        "font-weight": 800,
        "font-family": "ui-sans-serif, system-ui, sans-serif",
        "pointer-events": "none",
      });
      sym.textContent = meta.symbol;
      g.appendChild(sym);
      if (options.showLabels) {
        const name = svgEl("text", {
          x: p.x, y: p.y + r + H * 0.24,
          "text-anchor": "middle",
          fill: "#d1def5",
          "font-size": Math.max(7, H * 0.19),
          "font-weight": 600,
          "font-family": "ui-sans-serif, system-ui, sans-serif",
          "paint-order": "stroke",
          stroke: "#070c18",
          "stroke-width": 2.6,
          "pointer-events": "none",
        });
        name.textContent = meta.name;
        g.appendChild(name);
      }
      const title = svgEl("title");
      title.textContent = `${meta.name} @ (${a.u.toFixed(2)}, ${a.v.toFixed(2)})` +
        (status ? ` · ${status}` : "");
      g.appendChild(title);
      svgParent.appendChild(g);
    }

    // The topology and motion groups are constant throughout one instruction.
    let transition = null;
    function renderTrace(cycleIndex, t) {
      const trace = scene.trace;
      if (!trace || !trace.frames.length) return;
      const H = scene.hexSize;
      const frames = trace.frames;
      const i = findTraceFrameIndex(frames, cycleIndex);
      const prev = frames[i];
      const next = frames[i + 1];
      if (!transition || transition.prev !== prev || transition.next !== next) {
        transition = buildTraceTransition(prev, next);
      }
      // Never blend across missing instructions, even for a sampled trace.
      const progress = transition.canAnimate && prev.cycle === cycleIndex ? clamp01(t || 0) : 0;
      const cells = traceSceneCellSets(scene);
      const atomStates = sampleTraceAtoms(transition, progress);
      for (const a of atomStates) {
        if (a.status === "generated" && !cells.inputCells.has(V.cellKey(a)) && cells.glyphCells.has(V.cellKey(a))) {
          a.status = "produced";
        } else if (a.status === "consumed" && cells.outputCells.has(V.cellKey(a))) {
          a.status = "delivered";
        }
        if (options.showHistory && a.origin && V.axialDistance(a.origin, a) > 0.01) {
          const p1 = V.cellToPixel(a.origin, H);
          const p2 = V.cellToPixel(a, H);
          historyLayer.appendChild(svgEl("line", {
            x1: p1.x.toFixed(1), y1: p1.y.toFixed(1),
            x2: p2.x.toFixed(1), y2: p2.y.toFixed(1),
            stroke: traceAtomMeta(a.typeCode).color,
            "stroke-width": 2, "stroke-opacity": 0.20, "stroke-linecap": "round",
          }));
        }
      }

      // Keep persistent bonds solid. A new bond must not stretch between
      // molecules that are still travelling towards one another.
      for (const e of transition.edges) {
        const a = atomStates[e.idA], b = atomStates[e.idB];
        const movingTypes = progress > 0 && progress < 1 && e.movingTypes;
        const types = movingTypes || (progress >= 0.8 && e.nextTypes) || e.prevTypes || e.nextTypes;
        if (!types) continue;
        let opacity = Math.min(a.opacity, b.opacity);
        if (!movingTypes && !e.prevTypes) opacity *= arrivalFade(progress);
        if (!movingTypes && !e.nextTypes) opacity *= 1 - clamp01(progress * 5);
        if (opacity <= 0.02) continue;
        const p1 = V.axialToPixel(a.u, a.v, H);
        const p2 = V.axialToPixel(b.u, b.v, H);
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dist = Math.max(Math.hypot(dx, dy), 0.001);
        const nx = -dy / dist;
        const ny = dx / dist;
        types.forEach((type, idx) => {
          const isDisjoint = type === "disjoint";
          const style = isDisjoint
            ? { color: "#9fb3d4", width: 1.5, dash: "4 4" }
            : (V.BOND_STYLE[type] || V.BOND_STYLE.normal);
          const offset = isDisjoint ? 0 : (idx - (types.length - 1) / 2) * 4.0;
          const line = svgEl("line", {
            x1: (p1.x + nx * offset).toFixed(2),
            y1: (p1.y + ny * offset).toFixed(2),
            x2: (p2.x + nx * offset).toFixed(2),
            y2: (p2.y + ny * offset).toFixed(2),
            stroke: style.color,
            "stroke-width": style.width,
            "stroke-linecap": "round",
            "stroke-dasharray": style.dash || "",
            opacity: Math.max(0.02, Math.min(1, opacity)) * (isDisjoint ? 0.55 : 0.95),
          });
          bondLayer.appendChild(line);
        });
      }

      // Atoms.
      for (const a of atomStates) {
        if (a.opacity <= 0.02) continue;
        drawTraceAtom(atomLayer, a, H, options, a.status);
      }

      // Converted atoms on glyph cells briefly activate the glyph station.
      const convertedCells = new Set();
      for (const a of atomStates) {
        if (a.status === "converted") convertedCells.add(Math.round(a.u) + "," + Math.round(a.v));
      }
      if (convertedCells.size) {
        for (const st of scene.stations || []) {
          if (st.cells.some((c) => convertedCells.has(c.u + "," + c.v))) {
            const g = stationGroups.get(st.id);
            if (g) g.classList.add("active");
          }
        }
      }

      // Delivery highlight on output zone when an output event just happened.
      const outputs = trace.outputs || [];
      if (outputs.length) {
        const curCycle = cycleIndex + progress;
        const delivered = outputs.filter((ev) => ev.cycle <= curCycle && curCycle - ev.cycle < 0.75);
        if (delivered.length) {
          for (const z of scene.outputZones || []) {
            if (!delivered.some((ev) => ev.index === z.index)) continue;
            let cx = 0, cy = 0;
            for (const atom of z.atoms) {
              const p = V.axialToPixel(atom.cell.u, atom.cell.v, H);
              cx += p.x; cy += p.y;
              atomLayer.appendChild(svgEl("path", {
                d: V.hexPathD(p.x, p.y, H * 0.90),
                fill: "rgba(245,185,66,0.13)",
                stroke: "#fbbf24",
                "stroke-width": 2.4,
                "stroke-dasharray": "6 4",
                opacity: 0.9,
              }));
            }
            const n = z.atoms.length || 1;
            const label = svgEl("text", {
              x: cx / n, y: cy / n - H * 1.05,
              "text-anchor": "middle",
              fill: "#fde68a",
              "font-size": 12,
              "font-weight": 800,
              "paint-order": "stroke",
              stroke: "#3a2400",
              "stroke-width": 4,
              "font-family": "ui-sans-serif, system-ui, sans-serif",
            });
            label.textContent = "DELIVERED";
            atomLayer.appendChild(label);
          }
        }
      }
    }

    function renderSolution(cycleIndex, t) {
      const OMSol = global.OMSolution;
      coordLayer.classList.toggle("hidden", !options.showCoords);
      gridLayer.classList.toggle("hidden", !options.showGrid);
      trackLayer.classList.toggle("hidden", !options.showTracks);
      glyphLayer.classList.toggle("hidden", !options.showLabels);
      historyLayer.style.display = options.showHistory ? "" : "none";
      providedHistoryLayer.style.display = options.showHistory ? "" : "none";
      for (const g of stationGroups.values()) g.classList.remove("active");
      clearEl(historyLayer);
      clearEl(bondLayer);
      clearEl(atomLayer);
      clearEl(collisionLayer);
      clearEl(armLayer);
      if (!OMSol) return;
      const H = scene.hexSize;

      const states = OMSol.getArmRenderStates(scene, cycleIndex, t);
      if (options.showHistory) {
        const segs = OMSol.getArmHistorySegments(scene, cycleIndex, t, 6, states);
        for (const seg of segs) {
          historyLayer.appendChild(svgEl("line", {
            x1: seg.x1.toFixed(1), y1: seg.y1.toFixed(1),
            x2: seg.x2.toFixed(1), y2: seg.y2.toFixed(1),
            stroke: seg.color || "#9db7ff",
            "stroke-width": 2.2,
            "stroke-opacity": Math.max(0.04, Math.min(0.32, seg.opacity)),
            "stroke-linecap": "round",
            "pointer-events": "none",
          }));
        }
      }

      renderTrace(cycleIndex, t);

      const hasTrace = !!scene.trace?.frames.length;
      sceneRoot.classList.toggle("trace-on", hasTrace);
      for (const st of states) {
        const arm = st.arm;
        const basePx = st.basePx;
        const g = svgEl("g", {
          class: "arm-unit solution-arm" + (st.action ? " active" : ""),
        });
        g.appendChild(svgEl("path", {
          d: V.hexPathD(basePx.x, basePx.y, H * 0.68),
          fill: hexToRgba(arm.color, 0.12),
          stroke: hexToRgba(arm.color, 0.78),
          "stroke-width": 1.7,
        }));

        if (arm.isWheel) {
          for (const w of st.wheelAtoms) {
            g.appendChild(svgEl("line", {
              x1: basePx.x, y1: basePx.y,
              x2: basePx.x + 0.72 * (w.x - basePx.x), y2: basePx.y + 0.72 * (w.y - basePx.y),
              stroke: arm.color, "stroke-width": 2, "stroke-opacity": 0.35,
            }));
          }
          for (const w of hasTrace ? [] : st.wheelAtoms) {
            const meta = V.atomMeta(w.type);
            const r = H * 0.34;
            g.appendChild(svgEl("circle", {
              cx: w.x, cy: w.y, r,
              fill: meta.color,
              stroke: "rgba(255,255,255,0.7)",
              "stroke-width": 1.4,
            }));
            const sym = svgEl("text", {
              x: w.x, y: w.y + r * 0.34,
              "text-anchor": "middle",
              fill: meta.text,
              "font-size": r * 0.85,
              "font-weight": 800,
              "font-family": "ui-sans-serif, system-ui, sans-serif",
              "pointer-events": "none",
            });
            sym.textContent = meta.symbol;
            g.appendChild(sym);
          }
        } else {
          for (const [index, hand] of st.grabbers.entries()) {
            // Stop the shaft at the rim. Closing the jaws around the atom keeps
            // its center and element symbol visible even while it is carried.
            const angle = Math.atan2(hand.y - basePx.y, hand.x - basePx.x);
            const occupied = st.heldMask == null || (st.heldMask & (1 << (index * arm.angularStep)));
            const closure = occupied ? st.grip : 0.3 * st.grip;
            const radius = H * (0.58 - 0.09 * closure);
            const shaft = {
              x1: basePx.x, y1: basePx.y,
              x2: hand.x - radius * Math.cos(angle), y2: hand.y - radius * Math.sin(angle),
              "stroke-linecap": "round",
            };
            g.appendChild(svgEl("line", {
              ...shaft, stroke: "#050912", "stroke-width": 8, opacity: 0.65,
            }));
            g.appendChild(svgEl("line", {
              ...shaft, stroke: arm.color, "stroke-width": 4.2,
            }));
            const gap = 200 - 130 * closure;
            g.appendChild(svgEl("circle", {
              class: "gripper", cx: hand.x, cy: hand.y, r: radius, fill: "none",
              stroke: arm.color, "stroke-width": occupied ? 3 : 2.2,
              "stroke-opacity": occupied ? 1 : 0.65, "stroke-linecap": "round",
              pathLength: 360, "stroke-dasharray": (360 - gap) + " " + gap,
              transform: `rotate(${angle * 180 / Math.PI + gap / 2} ${hand.x} ${hand.y})`,
            }));
            if (st.action === "q" || st.action === "e") {
              const turn = (st.action === "q" ? 60 : -60) * t;
              g.appendChild(svgEl("circle", {
                cx: hand.x, cy: hand.y, r: radius + 4, fill: "none",
                stroke: arm.color, "stroke-width": 2.5, "stroke-linecap": "round",
                pathLength: 360, "stroke-dasharray": "12 48",
                transform: `rotate(${turn} ${hand.x} ${hand.y})`,
              }));
            }
          }
        }

        g.appendChild(svgEl("circle", {
          cx: basePx.x, cy: basePx.y, r: H * 0.22,
          fill: "#0b1424", stroke: arm.color, "stroke-width": 2.8,
        }));
        g.appendChild(svgEl("circle", {
          cx: basePx.x, cy: basePx.y, r: H * 0.08,
          fill: arm.color,
        }));

        if (options.showLabels) {
          const label = svgEl("text", {
            x: basePx.x,
            y: basePx.y - H * 0.78,
            "text-anchor": "middle",
            fill: arm.color,
            "font-size": 9,
            "font-weight": 800,
            "font-family": "ui-sans-serif, system-ui, sans-serif",
            "paint-order": "stroke",
            stroke: "#070c18",
            "stroke-width": 3,
            "pointer-events": "none",
          });
          label.textContent = arm.label + (st.actionBadge ? " " + st.actionBadge : "") +
            (st.heldMask === 0 && st.grip > 0.5 ? " empty" : "");
          g.appendChild(label);
        }
        const title = svgEl("title");
        title.textContent =
          arm.label + " " + arm.name +
          " @ (" + st.base.u.toFixed(1) + "," + st.base.v.toFixed(1) + ")" +
          " rot=" + st.rotation.toFixed(2) +
          " len=" + st.length.toFixed(2) +
          (st.actionLabel ? " · " + st.actionLabel : "") +
          (st.heldMask === 0 ? " · empty" : st.grabbing ? " · holding" : "");
        g.appendChild(title);
        armLayer.appendChild(g);
      }
    }

    function setScene(nextScene) {
      transition = null;
      scene = nextScene;
      buildStatic();
      fitView();
      render(0, 0);
    }

    function setOptions(opt) {
      Object.assign(options, opt || {});
      if (scene) {
        coordLayer.classList.toggle("hidden", !options.showCoords);
        gridLayer.classList.toggle("hidden", !options.showGrid);
        trackLayer.classList.toggle("hidden", !options.showTracks);
        glyphLayer.classList.toggle("hidden", !options.showLabels);
        historyLayer.style.display = options.showHistory ? "" : "none";
        providedHistoryLayer.style.display = options.showHistory ? "" : "none";
      }
    }

    function getOptions() { return Object.assign({}, options); }

    return {
      svg,
      setScene,
      render,
      setOptions,
      getOptions,
      setView,
      getView,
      getFitView,
      resetView,
      fitView,
      screenToWorld,
    };
  }

  global.OMRenderer = { createRenderer, hexToRgba, buildTraceTransition, sampleTraceAtoms };
})(typeof window !== "undefined" ? window : globalThis);
