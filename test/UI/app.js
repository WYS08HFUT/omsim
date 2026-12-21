(function () {
  "use strict";

  const V = window.OMVisual;
  const OMSol = window.OMSolution;
  const R = window.OMRenderer;
  const ARM_NAMES = new Set(["arm1", "arm2", "arm3", "arm6", "piston", "baron", "ravari"]);

  function $(id) { return document.getElementById(id); }
  const refs = {
    "meta-line": $("meta-line"),
    "solution-input": $("solution-input"),
    "puzzle-input": $("puzzle-input"),
    "message-banner": $("message-banner"),
    "puzzle-name": $("puzzle-name"),
    "method-badge": $("method-badge"),
    "target-text": $("target-text"),
    "glyph-steps": $("glyph-steps"),
    "total-actions": $("total-actions"),
    "optimizer-summary": $("optimizer-summary"),
    "glyph-chips": $("glyph-chips"),
    "step-index": $("step-index"),
    "step-title": $("step-title"),
    "step-detail": $("step-detail"),
    "step-badges": $("step-badges"),
    "board": $("board"),
    "zoom-out": $("zoom-out"),
    "zoom-in": $("zoom-in"),
    "fit-view": $("fit-view"),
    "toggle-history": $("toggle-history"),
    "toggle-coords": $("toggle-coords"),
    "toggle-tracks": $("toggle-tracks"),
    "toggle-labels": $("toggle-labels"),
    "coord-readout": $("coord-readout"),
    "prev-btn": $("prev-btn"),
    "play-btn": $("play-btn"),
    "next-btn": $("next-btn"),
    "reset-btn": $("reset-btn"),
    "motion-controls": $("motion-controls"),
    "delivery-count": $("delivery-count"),
    "skip-empty": $("skip-empty"),
    "next-move": $("next-move"),
    "timeline": $("timeline"),
    "step-label": $("step-label"),
    "speed": $("speed"),
    "speed-label": $("speed-label"),
    "solution-library": $("solution-library"),
    "solution-search": $("solution-search"),
    "folder-up": $("folder-up"),
    "folder-breadcrumb": $("folder-breadcrumb"),
    "file-list": $("file-list"),
    "solution-selected": $("solution-selected"),
    "solution-load-btn": $("solution-load-btn"),
    "solution-count": $("solution-count"),
    "solution-note": $("solution-note"),
    "solution-details": $("solution-details"),
    "transition-count": $("transition-count"),
    "transition-strip": $("transition-strip"),
    "step-count-label": $("step-count-label"),
    "step-list": $("step-list"),
    "reaction-count": $("reaction-count"),
    "optimizer-panels": $("optimizer-panels"),
    "gantt-scroll": $("gantt-scroll"),
    "gantt-stage": $("gantt-stage"),
    "gantt-canvas": $("gantt-canvas"),
    "gantt-playhead": $("gantt-playhead"),
    "gantt-hover": $("gantt-hover"),
    "gantt-readout": $("gantt-readout"),
  };

  const GANTT_COLORS = {
    a: "#38bdf8", d: "#38bdf8", // rotate
    f: "#f5b942", r: "#34d399", // grab / release
    e: "#b388ff", q: "#b388ff", // pivot
    w: "#fb923c", s: "#fb923c", // piston extend / retract
    g: "#2dd4bf", t: "#2dd4bf", // track + / -
  };

  const renderer = R.createRenderer(refs.board);

  let payload = null;
  let scene = null;
  let frame = 0;
  let t = 0;
  let playing = false;
  let stopAfter = null;
  let speed = 2;
  let lastTick = null;
  let rafId = 0;
  let lastUiActive = -2;
  let lastUiFrame = -1;
  let loadedFileName = "";
  let currentPuzzleStem = null;
  let pendingSolution = null;
  let solutionLibrary = [];
  let solutionTree = null;
  let currentDirPath = "";
  let selectedSolution = null;
  let dragging = null;
  let ganttData = null;
  let ganttLayout = null;
  let ganttDragging = false;
  let traceStatus = "—";
  const TRACE_WINDOW = 1200;
  let tracePages = null;
  let tracePending = false;
  let pendingSolutionBytes = null;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function showBanner(message, info) {
    const banner = refs["message-banner"];
    banner.textContent = message;
    banner.classList.remove("hidden", "info");
    if (info) banner.classList.add("info");
  }
  function hideBanner() {
    refs["message-banner"].classList.add("hidden");
  }

  function kvRow(key, value) {
    const k = document.createElement("div");
    k.className = "k";
    k.textContent = key;
    const v = document.createElement("div");
    v.className = "v";
    if (value instanceof Node) v.appendChild(value);
    else v.textContent = String(value);
    return [k, v];
  }
  function renderKV(container, rows) {
    container.innerHTML = "";
    for (const [key, value] of rows) {
      const [k, v] = kvRow(key, value);
      container.appendChild(k);
      container.appendChild(v);
    }
  }
  function makeBadge(text, kind) {
    const span = document.createElement("span");
    span.className = "badge small" + (kind ? " " + kind : "");
    span.textContent = text;
    return span;
  }

  // --------------------------------------------------------- solution panels
  function renderSolutionStatic() {
    const sol = payload.solution_data;
    const puz = payload.puzzle_data;
    const m = sol.metrics || {};
    refs["puzzle-name"].textContent = (puz && puz.name) || sol.puzzle || "Unknown puzzle";
    refs["method-badge"].textContent = "solution";
    refs["target-text"].textContent = scene.outputZones && scene.outputZones.length
      ? scene.outputZones.map((z) => z.subtitle).join(" | ")
      : "—";
    refs["target-text"].title = sol.name || "";
    refs["glyph-steps"].textContent = String(scene.partList.length);
    refs["total-actions"].textContent = m.instructions != null ? String(m.instructions) : "—";
    refs["optimizer-summary"].textContent = m.cycles != null
      ? `C=${m.cycles} · cost=${m.cost} · area=${m.area}`
      : (sol.solved ? "solved" : "unsolved");

    const chips = refs["glyph-chips"];
    chips.innerHTML = "";
    const entries = Object.entries(scene.partCounts || {})
      .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
    for (const [name, count] of entries) {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = `${name} ×${count}`;
      chips.appendChild(chip);
    }

    const bits = ["Solution view", loadedFileName || ""];
    bits.push(`puzzle ${sol.puzzle}`);
    if (payload.puzzle_path) bits.push(payload.puzzle_path);
    refs["meta-line"].textContent = bits.filter(Boolean).join(" · ");
  }

  function renderSolutionDetails() {
    const sol = payload.solution_data;
    const m = sol.metrics || {};
    const trackCells = scene.tracks.reduce((n, tr) => n + ((tr.cells && tr.cells.length) || 0), 0);
    const rows = [
      ["Solution", sol.name || "(unnamed)"],
      ["Puzzle file", `${sol.puzzle}.puzzle`],
      ["Status", sol.solved ? "SOLVED" : "UNSOLVED"],
      ["Cycles", m.cycles ?? "—"],
      ["Cost", m.cost ?? "—"],
      ["Area", m.area ?? "—"],
      ["Instructions", m.instructions ?? "—"],
      ["Parts", scene.partList.length],
      ["Arms", scene.arms.length],
      ["Glyphs", scene.stations.length],
      ["Track cells", trackCells],
      ["Tape period", scene.tapePeriod || "—"],
      ["Object trace", traceStatus],
    ];
    renderKV(refs["solution-details"], rows);
  }

  function renderSolutionPartsList() {
    const list = refs["step-list"];
    list.innerHTML = "";
    scene.partList.forEach((part, idx) => {
      const item = document.createElement("div");
      item.className = "step-item";
      const line1 = document.createElement("div");
      line1.className = "step-line1";
      const num = document.createElement("span");
      num.className = "step-num";
      num.textContent = String(idx + 1).padStart(2, "0");
      const op = document.createElement("span");
      op.className = "step-op" + (part.name === "input" ? " fetch" : "");
      op.textContent = part.name;
      line1.append(num, op);
      const line2 = document.createElement("div");
      line2.className = "step-line2";
      const extras = [`pos (${part.u}, ${part.v})`];
      if (!part.name.startsWith("input") && part.name !== "out-std") {
        extras.push(`rot ${part.rotation}`);
      }
      if (ARM_NAMES.has(part.name)) {
        extras.push(`len ${part.size}`);
        extras.push(`tape ${part.instructions.length}`);
      } else if (part.name === "track") {
        extras.push(`${(part.trackHexes || []).length} cells`);
      } else if (part.name === "input" || part.name === "out-std") {
        extras.push(`#${part.which + 1}`);
      }
      line2.textContent = extras.join(" · ");
      line2.title = line2.textContent;
      item.append(line1, line2);
      list.appendChild(item);
    });
    refs["step-count-label"].textContent = `${scene.partList.length} parts`;
  }

  function renderSolutionMetricsPanel() {
    const sol = payload.solution_data;
    const m = sol.metrics || {};
    const container = refs["optimizer-panels"];
    container.innerHTML = "";
    const panel = document.createElement("div");
    panel.className = "optimizer-panel";
    const h3 = document.createElement("h3");
    h3.textContent = "Solution metrics · omsim";
    panel.appendChild(h3);
    const badges = document.createElement("div");
    badges.className = "optimizer-badges";
    badges.appendChild(makeBadge(sol.solved ? "solved" : "unsolved", sol.solved ? "good" : "bad"));
    badges.appendChild(makeBadge("non-production", "good"));
    if (m.cycles != null) badges.appendChild(makeBadge(`cycles ${m.cycles}`, "accent"));
    panel.appendChild(badges);

    const kv = document.createElement("div");
    kv.className = "kv";
    renderKV(kv, [
      ["Cycles", m.cycles ?? "—"],
      ["Cost", m.cost ?? "—"],
      ["Area", m.area ?? "—"],
      ["Instructions", m.instructions ?? "—"],
      ["Arms / tapes", `${scene.arms.length} / period ${scene.tapePeriod || "—"}`],
    ]);
    panel.appendChild(kv);

    const list = document.createElement("div");
    list.className = "reaction-list";
    const entries = Object.entries(scene.partCounts || {})
      .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
    for (const [name, count] of entries) {
      const row = document.createElement("div");
      row.className = "reaction-row";
      const c = document.createElement("span");
      c.className = "count";
      c.textContent = `${count}×`;
      const o = document.createElement("span");
      o.className = "op";
      o.textContent = name;
      row.append(c, o);
      list.appendChild(row);
    }
    panel.appendChild(list);
    container.appendChild(panel);
    refs["reaction-count"].textContent = `${sol.parts.length} parts · ${scene.arms.length} arms`;
  }

  function computeSolutionActiveCycle() {
    const total = (scene && scene.totalCycles) || 0;
    if (!total) return -1;
    if (frame <= 0 && t <= 0) return -1;
    if (t > 0) return Math.min(frame, total - 1);
    return Math.max(0, frame - 1);
  }

  function renderSolutionCyclePanel(activeCycle) {
    const strip = refs["transition-strip"];
    strip.innerHTML = "";
    const total = scene.totalCycles || 0;
    refs["transition-count"].textContent = activeCycle >= 0 ? `${activeCycle + 1} / ${total}` : `${total} cycles`;
    if (activeCycle < 0) {
      const empty = document.createElement("div");
      empty.className = "transition-empty";
      empty.textContent =
        "Initial machine layout. Press Play or Next to advance one cycle at a time; " +
        "arms follow the instruction tapes decoded from the .solution file " +
        "(rotate / pivot / grab / piston / track).";
      strip.appendChild(empty);
    } else {
      const acts = OMSol.getCycleActions(scene, activeCycle);
      if (!acts.length) {
        const empty = document.createElement("div");
        empty.className = "transition-empty";
        empty.textContent = "No arm instructions on this cycle (blank tape cells).";
        strip.appendChild(empty);
      } else {
        const states = OMSol.getArmRenderStates(scene, activeCycle + 1, 0);
        for (const act of acts) {
          const row = document.createElement("div");
          row.className = "transition-head";
          const badge = document.createElement("span");
          badge.className = "op-badge";
          badge.textContent = `${act.arm.label} · ${act.arm.name}`;
          badge.style.borderColor = act.arm.color;
          badge.style.color = act.arm.color;
          const txt = document.createElement("span");
          txt.className = "transition-detail";
          const st = states.find((x) => x.arm.id === act.arm.id);
          txt.textContent = `${act.label}` + (st
            ? ` · @ (${st.base.u.toFixed(0)}, ${st.base.v.toFixed(0)}) len ${st.length.toFixed(0)}` +
              (st.grabbing && st.heldMask == null ? " · jaws closed" : "")
            : "");
          row.append(badge, txt);
          strip.appendChild(row);
        }
      }
    }
    const legend = document.createElement("div");
    legend.className = "transition-detail";
    legend.textContent = "Decoded ops: R/r rotate · P/p pivot · G/g grab/drop · E/e piston · A/a track · B halt · C repeat · X reset";
    strip.appendChild(legend);
  }

  function syncStepUI(force) {
    if (!scene) return;
    const active = computeSolutionActiveCycle();
    if (!force && active === lastUiActive && lastUiFrame === frame) return;
    lastUiActive = active;
    lastUiFrame = frame;
    const snapshot = OMSol.traceFrameAt(scene.trace, frame);
    refs["motion-controls"].classList.toggle("hidden", !snapshot?.grips);
    if (snapshot?.grips) {
      refs["delivery-count"].textContent = `${snapshot.delivered} delivered`;
      const nextMove = OMSol.nextAtomMove(scene.trace, active + 1);
      const button = refs["next-move"];
      button.disabled = !nextMove || stopAfter != null;
      button.textContent = nextMove ? `Next atom move · ${nextMove} ▶` : "No more atom moves";
    }
    const sol = payload.solution_data;
    const total = scene.totalCycles || 0;
    const title = `${(payload.puzzle_data && payload.puzzle_data.name) || sol.puzzle} · solution`;
    refs["step-badges"].innerHTML = "";
    if (active < 0) {
      refs["step-index"].textContent = "Initial state";
      refs["step-title"].textContent = title;
      refs["step-detail"].textContent =
        `Cycle 0 of ${total} · ${sol.parts.length} parts · ${scene.arms.length} arms · press ▶ Play or Next ▶.`;
    } else {
      refs["step-index"].textContent = `Cycle ${active + 1} of ${total}`;
      refs["step-title"].textContent = title;
      const acts = OMSol.getCycleActions(scene, active);
      refs["step-detail"].textContent = acts.length
        ? acts.map((a) => `${a.arm.label} (${a.arm.name}): ${a.label}`).join(" · ")
        : "No arm instructions on this cycle.";
      refs["step-badges"].appendChild(makeBadge(`cycle ${active + 1}`, "accent"));
      for (const act of acts.slice(0, 5)) {
        refs["step-badges"].appendChild(makeBadge(`${act.arm.label} ${act.label}`, ""));
      }
      if (acts.length > 5) {
        refs["step-badges"].appendChild(makeBadge(`+${acts.length - 5} more`, ""));
      }
    }
    if (sol.solved) refs["step-badges"].appendChild(makeBadge("SOLVED", "good"));
    else refs["step-badges"].appendChild(makeBadge("UNSOLVED", "bad"));
    renderSolutionCyclePanel(active);
  }

  // --------------------------------------------------------------- playback
  function renderBoard(force = false) {
    if (!scene) return;
    const previousPage = scene.trace;
    selectTraceWindow();
    syncStepUI(force || scene.trace !== previousPage);
    renderer.render(frame, t);
    const maxF = scene.totalCycles || 0;
    refs["timeline"].max = String(maxF);
    refs["timeline"].value = String(frame);
    const position = t > 0 ? `${frame} → ${frame + 1}` : String(frame);
    refs["step-label"].textContent = `${position} / ${maxF} cycles`;
    refs["prev-btn"].disabled = frame <= 0 && t <= 0;
    refs["next-btn"].disabled = frame >= maxF;
    refs["reset-btn"].disabled = frame <= 0 && t <= 0;
    updateGanttPlayhead();
  }

  function updatePlayButton() {
    refs["play-btn"].textContent = playing ? "⏸ Pause" : "▶ Play";
  }

  function stopPlayback() {
    playing = false;
    stopAfter = null;
    lastTick = null;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    updatePlayButton();
  }

  function setFrame(f) {
    if (!scene) return;
    stopPlayback();
    frame = clamp(f, 0, scene.totalCycles || 0);
    t = 0;
    renderBoard(true);
  }

  function playNextMove() {
    const target = OMSol.nextAtomMove(scene.trace, computeSolutionActiveCycle() + 1);
    if (!target) return;
    stopPlayback();
    const hasAction = (cycle, action) => scene.arms.some(arm =>
      OMSol.getArmInstructionAt(scene, arm, cycle - 1) === action);
    const start = target - (target > 1 && hasAction(target - 1, "f") ? 2 : 1);
    if (start > frame) {
      frame = start;
      t = 0;
    }
    stopAfter = target;
    if (target < scene.totalCycles && hasAction(target + 1, "r") &&
        OMSol.nextAtomMove(scene.trace, target) !== target + 1) stopAfter++;
    togglePlay();
  }

  function togglePlay() {
    if (!scene || !(scene.totalCycles > 0)) return;
    if (playing) {
      stopPlayback();
      renderBoard(true);
      return;
    }
    const maxF = scene.totalCycles;
    if (frame >= maxF) {
      frame = 0;
      t = 0;
      lastUiActive = -2;
    }
    playing = true;
    lastTick = null;
    updatePlayButton();
    renderBoard(true);
    rafId = requestAnimationFrame(tick);
  }

  function tick(now) {
    if (!playing) return;
    const maxF = scene.totalCycles;
    // Never advance just the arms while waiting for a requested trace window.
    if (tracePages && !scene.trace) {
      lastTick = null;
      rafId = requestAnimationFrame(tick);
      return;
    }
    // One clock for arms, atoms and the playhead. Pausing keeps the exact pose.
    const elapsed = lastTick == null ? 0 : now - lastTick;
    lastTick = now;
    t += Math.min(1, elapsed * speed / 1000);
    const boundary = t >= 1;
    if (boundary) {
      frame++;
      t = frame >= maxF ? 0 : t - 1;
    }
    if (stopAfter == null && refs["skip-empty"].checked && (boundary || t === 0)) {
      frame = OMSol.skipEmptyTravel(scene.trace, frame);
    }
    if (frame >= (stopAfter ?? maxF)) {
      t = 0;
      stopPlayback();
      renderBoard(true);
      return;
    }
    renderBoard();
    rafId = requestAnimationFrame(tick);
  }

  // --------------------------------------------------------------- Gantt
  function buildGanttData() {
    if (!scene) return { total: 0, rows: [] };
    const total = scene.totalCycles || 0;
    const rows = (scene.arms || []).map((arm) => {
      let runs = null;
      if (total > 0 && total <= 5000 && arm.tapeLength > 0) {
        runs = [];
        let cur = null;
        for (let c = 0; c < total; c++) {
          const ch = OMSol.getArmInstructionAt(scene, arm, c);
          if (!ch) { cur = null; continue; }
          if (cur && cur.action === ch && cur.end === c) cur.end = c + 1;
          else { cur = { start: c, end: c + 1, action: ch }; runs.push(cur); }
        }
      }
      return { arm, runs };
    });
    return { total, rows };
  }

  function niceTickStep(total, maxTicks) {
    if (!total || total <= 0) return 1;
    const raw = total / Math.max(1, maxTicks);
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / pow;
    const mult = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    return Math.max(1, Math.round(mult * pow));
  }

  function hideGanttHover() {
    if (refs["gantt-hover"]) refs["gantt-hover"].style.display = "none";
  }

  function drawGantt() {
    const canvas = refs["gantt-canvas"];
    const scroll = refs["gantt-scroll"];
    if (!canvas || !scroll) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(360, scroll.clientWidth || 720);

    if (!scene || !ganttData || !(ganttData.total > 0) || !ganttData.rows.length) {
      const h = 74;
      canvas.style.width = width + "px";
      canvas.style.height = h + "px";
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, h);
      ctx.fillStyle = "#8fa3c6";
      ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Load a solution to view the arm schedule.", width / 2, h / 2);
      ganttLayout = null;
      refs["gantt-playhead"].style.display = "none";
      return;
    }

    const total = ganttData.total;
    const rows = ganttData.rows;
    const left = 96;
    const right = 14;
    const top = 24;
    const bottom = 10;
    const rowH = rows.length > 48 ? 8 : rows.length > 28 ? 10 : rows.length > 18 ? 12 : rows.length > 8 ? 14 : 16;
    const height = top + bottom + rows.length * rowH;
    const plotW = Math.max(40, width - left - right);

    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ganttLayout = { left, right, top, bottom, rowH, plotW, width, height, total, rows };

    // Row backgrounds + labels.
    const labelFont = Math.max(7, Math.min(10, rowH - 1));
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.font = labelFont + "px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    for (let i = 0; i < rows.length; i++) {
      const arm = rows[i].arm;
      const y = top + i * rowH;
      if (i % 2 === 1) {
        ctx.fillStyle = "rgba(140,165,220,0.035)";
        ctx.fillRect(left, y, plotW, rowH);
      }
      ctx.fillStyle = arm.color;
      ctx.fillRect(5, y + Math.max(1, rowH / 2 - 3), 4, Math.max(2, rowH - 4));
      ctx.fillStyle = "#c3d1e8";
      ctx.fillText(`${arm.label} ${arm.name}`, 14, y + rowH / 2 + 0.5);
      ctx.strokeStyle = "rgba(120,145,200,0.08)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, y + rowH - 0.5);
      ctx.lineTo(left + plotW, y + rowH - 0.5);
      ctx.stroke();
    }

    // Time axis + gridlines.
    const step = niceTickStep(total, 10);
    const ticks = [];
    for (let c = 0; c <= total; c += step) ticks.push(c);
    if (ticks[ticks.length - 1] !== total) ticks.push(total);
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    let lastLabelX = -Infinity;
    for (const c of ticks) {
      const x = left + (c / total) * plotW;
      ctx.strokeStyle = "rgba(130,155,210,0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, top - 4);
      ctx.lineTo(x + 0.5, height - bottom);
      ctx.stroke();
      if (x - lastLabelX >= 24 || c === total) {
        ctx.fillStyle = "#8fa3c6";
        ctx.fillText(String(c), x, 14);
        lastLabelX = x;
      }
    }

    // Instruction runs / sampled bars.
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const y = top + i * rowH + 2;
      const h = Math.max(2, rowH - 4);
      ctx.globalAlpha = 0.9;
      if (row.runs) {
        for (const run of row.runs) {
          const color = GANTT_COLORS[run.action];
          if (!color) continue;
          const x1 = left + (run.start / total) * plotW;
          const x2 = left + (run.end / total) * plotW;
          ctx.fillStyle = color;
          ctx.fillRect(x1, y, Math.max(1, x2 - x1), h);
        }
      } else {
        // Large cycle counts: sample at pixel resolution to avoid building huge DOM/canvas ops.
        let prevColor = null;
        let segStart = 0;
        for (let px = 0; px < plotW; px++) {
          const c = Math.min(total - 1, Math.floor(((px + 0.5) / plotW) * total));
          const ch = OMSol.getArmInstructionAt(scene, row.arm, c);
          const color = ch ? (GANTT_COLORS[ch] || null) : null;
          if (color !== prevColor) {
            if (prevColor && px > segStart) {
              ctx.fillStyle = prevColor;
              ctx.fillRect(left + segStart, y, Math.max(1, px - segStart), h);
            }
            prevColor = color;
            segStart = px;
          }
        }
        if (prevColor && plotW > segStart) {
          ctx.fillStyle = prevColor;
          ctx.fillRect(left + segStart, y, Math.max(1, plotW - segStart), h);
        }
      }
    }
    ctx.globalAlpha = 1;
    updateGanttPlayhead();
  }

  function updateGanttPlayhead() {
    const el = refs["gantt-playhead"];
    if (!el) return;
    if (!scene || !ganttLayout || !(ganttLayout.total > 0)) {
      el.style.display = "none";
      return;
    }
    const frac = clamp((frame + (t > 0 ? t : 0)) / ganttLayout.total, 0, 1);
    const x = ganttLayout.left + frac * ganttLayout.plotW;
    el.style.display = "block";
    el.style.left = x + "px";
    el.style.top = (ganttLayout.top - 2) + "px";
    el.style.height = Math.max(0, ganttLayout.height - ganttLayout.top - 4) + "px";
  }

  function ganttEventPos(event) {
    const canvas = refs["gantt-canvas"];
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function ganttHitTest(event) {
    if (!ganttLayout || !ganttData || !(ganttLayout.total > 0)) return null;
    const { x, y } = ganttEventPos(event);
    const L = ganttLayout;
    if (x < L.left || x > L.left + L.plotW) return null;
    const frac = clamp((x - L.left) / L.plotW, 0, 1);
    const rowIndex = Math.floor((y - L.top) / L.rowH);
    const row = (rowIndex >= 0 && rowIndex < L.rows.length) ? L.rows[rowIndex] : null;
    const cycleIndex = Math.min(L.total - 1, Math.floor(frac * L.total));
    return { x, y, frac, row, cycleIndex, inRows: !!row };
  }

  function setupGantt() {
    ganttData = buildGanttData();
    ganttLayout = null;
    refs["gantt-readout"].textContent = "Click or drag to seek";
    hideGanttHover();
    drawGantt();
    updateGanttPlayhead();
  }

  // --------------------------------------------------------- object trace
  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function selectTraceWindow() {
    if (!tracePages) return;
    const cycle = Math.min(frame, Math.max(0, scene.totalCycles - 1));
    const start = Math.floor(cycle / TRACE_WINDOW) * TRACE_WINDOW;
    const page = tracePages.get(start) || null;
    if (scene.trace !== page) {
      scene.trace = page;
      traceStatus = page ? `loaded (${page.frames.length} frames)` : "loading…";
      renderSolutionDetails();
    }
    if (tracePending) return;
    const next = start + TRACE_WINDOW;
    if (!page) loadTraceForCurrentSolution(payload, start);
    else if (playing && next < scene.totalCycles && next - frame <= 12 && !tracePages.has(next)) {
      loadTraceForCurrentSolution(payload, next);
    }
  }

  function simulationInput(data) {
    const input = {};
    if (data._solutionBytes) input.solution_bytes_base64 = bytesToBase64(data._solutionBytes);
    else input.path = data.solution_path || data.source || data.input_path;
    if (data._puzzleBytes) input.puzzle_bytes_base64 = bytesToBase64(data._puzzleBytes);
    else if (data._solutionBytes) input.puzzle_path = data._puzzlePath || data.puzzle_path;
    return input;
  }

  async function loadTraceForCurrentSolution(data, start) {
    const targetScene = scene;
    tracePending = true;
    const count = Math.max(2, Math.min(TRACE_WINDOW, scene.totalCycles - start));
    try {
      let res;
      if (data._solutionBytes || data._puzzleBytes) {
        const body = { ...simulationInput(data), start_cycle: start, max_frames: count };
        res = await fetch("/api/trace", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } else {
        const rawPath = data.solution_path || data.source || data.input_path || "";
        if (!rawPath) throw new Error("solution path not available");
        const params = new URLSearchParams({ path: rawPath, start_cycle: start, max_frames: count });
        res = await fetch("/api/trace?" + params, { cache: "no-store" });
      }
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch (err) { /* ignore */ }
        throw new Error(msg);
      }
      const trace = await res.json();
      if (scene !== targetScene) return;
      if (trace.frames.some((f, i) => f.cycle !== start + i || (i && !Array.isArray(f.moves)))) {
        throw new Error("rebuild omsim-trace with make omsim-trace");
      }
      // Keep the current page plus one neighbour, including during long seeks.
      tracePages.set(start, trace);
      for (const [key, value] of tracePages) {
        if (tracePages.size > 2 && key !== start && value !== scene.trace) tracePages.delete(key);
      }
    } catch (err) {
      if (scene !== targetScene) return;
      tracePages = null;
      targetScene.trace = null;
      traceStatus = `unavailable (${String(err.message || err).slice(0, 60)})`;
      renderSolutionDetails();
    }
    tracePending = false;
    renderBoard();
  }

  // ----------------------------------------------------------- video export
  const exportButton = $("export-mp4");
  const exportStatus = $("export-status");
  const exportNote = $("export-note");
  const exportProgress = $("export-progress");
  const cancelButton = $("export-cancel");
  const download = $("export-download");
  const served = location.protocol !== "file:" && !window.__SOLUTION_DATA__;
  let exportController = null;
  let downloadExpiry;

  function updateExportButton() {
    exportButton.disabled = !served || !scene?.totalCycles || !!exportController;
    if (!served) exportButton.title = "Start the local UI server to export MP4.";
  }

  async function requestVideo(data, speed, signal) {
    const response = await fetch("/api/export", {
      method: "POST", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...simulationInput(data), speed }),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || "Restart the local UI server to enable MP4 export.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error("The MP4 export stopped before the download was ready.");
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.url) return event.url;
        exportProgress.value = event.progress;
        exportNote.textContent = `Exporting ${data.solution_data.name || data.puzzle_stem} · ${event.progress}% · ${speed} cycles/s`;
      }
    }
  }

  cancelButton.addEventListener("click", () => exportController?.abort());
  exportButton.addEventListener("click", async () => {
    if (exportButton.disabled) return;
    exportController = new AbortController();
    updateExportButton();
    clearTimeout(downloadExpiry);
    exportStatus.classList.remove("hidden", "error");
    exportProgress.classList.remove("hidden");
    cancelButton.classList.remove("hidden");
    download.classList.add("hidden");
    exportNote.textContent = "Preparing board animation…";
    exportProgress.value = 0;
    // Capture the loaded solution and speed now. Playback and library browsing
    // can continue independently without changing the export in progress.
    const name = [payload.puzzle_stem, payload.solution_data.name].filter(Boolean).join(" - ");
    try {
      download.href = await requestVideo(payload, speed, exportController.signal);
      download.download = name.replace(/[^a-z0-9_. -]+/gi, "_").slice(0, 155) + ".mp4";
      exportNote.textContent = `${name} · 1080p · 60 fps · Link available for 15 minutes`;
      download.classList.remove("hidden");
      download.click();
      downloadExpiry = setTimeout(() => exportStatus.classList.add("hidden"), 15 * 60 * 1000);
    } catch (err) {
      if (exportController.signal.aborted) exportStatus.classList.add("hidden");
      else {
        exportStatus.classList.add("error");
        exportNote.textContent = "MP4 export failed. " + err.message;
      }
    } finally {
      exportController = null;
      exportProgress.classList.add("hidden");
      cancelButton.classList.add("hidden");
      updateExportButton();
    }
  });
  updateExportButton();

  // ----------------------------------------------------------- payload load
  function loadSolutionPayload(data, sourceName) {
    if (!data || !data.solution_data) throw new Error("Missing solution_data in payload");
    if (OMSol.isProduction(data.solution_data, data.puzzle_data || null)) {
      throw new Error("Production puzzle solutions (out-rep / pipe / cabinets) are not supported");
    }
    stopPlayback();
    pendingSolution = null;
    payload = data;
    frame = 0;
    t = 0;
    lastUiActive = -2;
    loadedFileName = sourceName || data.source || data.solution_path || "";
    currentPuzzleStem = data.puzzle_stem || data.solution_data.puzzle || null;

    ganttData = null;
    ganttLayout = null;
    traceStatus = "loading…";
    tracePages = new Map();
    tracePending = false;
    scene = OMSol.buildScene(data.solution_data, data.puzzle_data || null);
    scene.trace = null;
    updateExportButton();
    renderer.setScene(scene);
    renderer.setOptions({
      showHistory: refs["toggle-history"].checked,
      showCoords: refs["toggle-coords"].checked,
      showTracks: refs["toggle-tracks"].checked,
      showLabels: refs["toggle-labels"].checked,
    });
    hideBanner();
    renderSolutionStatic();
    renderSolutionDetails();
    renderSolutionPartsList();
    renderSolutionMetricsPanel();
    renderBoard(true);
    setupGantt();
  }

  async function loadInitialSolution() {
    if (window.__SOLUTION_DATA__ && typeof window.__SOLUTION_DATA__ === "object") {
      try {
        loadSolutionPayload(window.__SOLUTION_DATA__, "embedded solution");
      } catch (err) {
        showBanner(`Failed to load embedded solution: ${err.message}`);
      }
      return;
    }
    try {
      const response = await fetch("payload.json", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      loadSolutionPayload(data, data.input_path || data.solution_path || "payload.json");
    } catch (err) {
      showBanner(
        "No initial solution loaded. Choose one from the Solution library, click Load .solution, " +
          "or start the server with --input/--solution file.solution.",
        true
      );
    }
  }

  // -------------------------------------------------------------- view nav
  function zoomBy(factor, anchorClient) {
    if (!scene) return;
    const fit = renderer.getFitView();
    const v = renderer.getView();
    const newW = clamp(v.w * factor, fit.w * 0.22, fit.w * 5);
    const scale = newW / v.w;
    const newH = v.h * scale;
    let ax, ay;
    if (anchorClient) {
      const w = renderer.screenToWorld(anchorClient.x, anchorClient.y);
      ax = w.x; ay = w.y;
    } else {
      ax = v.x + v.w / 2; ay = v.y + v.h / 2;
    }
    renderer.setView({
      x: ax - (ax - v.x) * scale,
      y: ay - (ay - v.y) * scale,
      w: newW,
      h: newH,
    });
  }

  // --------------------------------------------------------------- library
  function buildSolutionTree(entries) {
    const root = { name: "", path: "", dirs: new Map(), files: [] };
    for (const entry of entries) {
      const parts = entry.path.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const dirName = parts[i];
        if (!node.dirs.has(dirName)) {
          node.dirs.set(dirName, {
            name: dirName,
            path: parts.slice(0, i + 1).join("/"),
            dirs: new Map(),
            files: [],
          });
        }
        node = node.dirs.get(dirName);
      }
      node.files.push(entry);
    }
    function countNode(n) {
      n.total = n.files.length;
      for (const child of n.dirs.values()) n.total += countNode(child);
      return n.total;
    }
    countNode(root);
    return root;
  }

  function getDirNode(dirPath) {
    if (!solutionTree) return null;
    if (!dirPath) return solutionTree;
    let node = solutionTree;
    for (const part of dirPath.split("/")) {
      if (!node.dirs.has(part)) return null;
      node = node.dirs.get(part);
    }
    return node;
  }

  function formatFileMeta(entry) {
    const bits = [entry.puzzle];
    if (entry.cycles != null) bits.push(`${entry.cycles}c`);
    if (entry.cost != null) bits.push(`${entry.cost}g`);
    if (entry.area != null) bits.push(`${entry.area}a`);
    if (entry.instructions != null) bits.push(`${entry.instructions}i`);
    return bits.join(" · ");
  }

  function selectSolutionEntry(entry) {
    selectedSolution = entry;
    refs["solution-selected"].textContent = entry
      ? `${entry.path} · ${formatFileMeta(entry)} · ${entry.parts} parts, ${entry.arms} arms`
      : "Select a solution file";
    refs["solution-load-btn"].disabled = !entry;
    refs["file-list"].querySelectorAll(".file-row").forEach((row) => {
      row.classList.toggle("selected", row.dataset.path === (entry && entry.path));
    });
  }

  function makeFolderRow(dirNode) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "folder-row";
    const icon = document.createElement("span");
    icon.className = "folder-icon";
    icon.textContent = "📁";
    const name = document.createElement("span");
    name.className = "entry-name";
    name.textContent = dirNode.name;
    const meta = document.createElement("span");
    meta.className = "entry-meta";
    meta.textContent = `${dirNode.total} file${dirNode.total === 1 ? "" : "s"}`;
    btn.append(icon, name, meta);
    btn.addEventListener("click", () => {
      currentDirPath = dirNode.path;
      selectedSolution = null;
      renderSolutionLibrary();
    });
    return btn;
  }

  function makeFileRow(entry) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "file-row" + (selectedSolution && selectedSolution.path === entry.path ? " selected" : "");
    btn.dataset.path = entry.path;
    const icon = document.createElement("span");
    icon.className = "folder-icon";
    icon.textContent = "📄";
    const name = document.createElement("span");
    name.className = "entry-name";
    name.textContent = entry.path.split("/").pop();
    name.title = entry.path;
    const meta = document.createElement("span");
    meta.className = "entry-meta";
    meta.textContent = formatFileMeta(entry);
    btn.append(icon, name, meta);
    btn.addEventListener("click", () => selectSolutionEntry(entry));
    btn.addEventListener("dblclick", () => {
      selectSolutionEntry(entry);
      loadSelectedLibrarySolution();
    });
    return btn;
  }

  function renderBreadcrumb(dirPath) {
    const bc = refs["folder-breadcrumb"];
    bc.innerHTML = "";
    const rootBtn = document.createElement("button");
    rootBtn.type = "button";
    rootBtn.textContent = "test/solution";
    rootBtn.addEventListener("click", () => {
      currentDirPath = "";
      selectedSolution = null;
      renderSolutionLibrary();
    });
    bc.appendChild(rootBtn);
    if (dirPath) {
      const parts = dirPath.split("/");
      parts.forEach((part, idx) => {
        const sep = document.createElement("span");
        sep.className = "sep";
        sep.textContent = "/";
        bc.appendChild(sep);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = part;
        const targetPath = parts.slice(0, idx + 1).join("/");
        btn.addEventListener("click", () => {
          currentDirPath = targetPath;
          selectedSolution = null;
          renderSolutionLibrary();
        });
        bc.appendChild(btn);
      });
    }
  }

  function renderSolutionLibrary() {
    const listEl = refs["file-list"];
    listEl.innerHTML = "";
    const query = (refs["solution-search"].value || "").trim().toLowerCase();
    const total = solutionLibrary.length;

    if (query) {
      refs["folder-up"].disabled = true;
      refs["folder-breadcrumb"].innerHTML = '<span class="muted">Search results (grouped by folder)</span>';
      const matched = solutionLibrary.filter((s) =>
        (s.path + " " + s.puzzle + " " + (s.name || "")).toLowerCase().includes(query)
      );
      refs["solution-count"].textContent = `${matched.length} / ${total}`;
      const shown = matched.slice(0, 600);
      refs["solution-note"].textContent = matched.length > shown.length
        ? `Showing first ${shown.length} of ${matched.length} matches — refine the search. Click a folder heading to open it.`
        : "Search results grouped by folder — click a folder heading to open that folder.";
      if (!shown.length) {
        const empty = document.createElement("div");
        empty.className = "file-list-empty";
        empty.textContent = "No solutions match this search.";
        listEl.appendChild(empty);
        return;
      }
      const groups = new Map();
      for (const entry of shown) {
        const slash = entry.path.lastIndexOf("/");
        const dir = slash >= 0 ? entry.path.slice(0, slash) : "";
        if (!groups.has(dir)) groups.set(dir, []);
        groups.get(dir).push(entry);
      }
      for (const dir of Array.from(groups.keys()).sort((a, b) => a.localeCompare(b))) {
        const header = document.createElement("div");
        header.className = "folder-group-title";
        header.textContent = `📁 ${dir || "(root)"}  (${groups.get(dir).length})`;
        header.title = "Click to open this folder";
        header.addEventListener("click", () => {
          refs["solution-search"].value = "";
          currentDirPath = dir;
          selectedSolution = null;
          renderSolutionLibrary();
        });
        listEl.appendChild(header);
        const files = groups.get(dir).slice().sort((a, b) => a.path.localeCompare(b.path));
        for (const entry of files) listEl.appendChild(makeFileRow(entry));
      }
      return;
    }

    let node = getDirNode(currentDirPath);
    if (!node) {
      currentDirPath = "";
      node = solutionTree;
    }
    if (!node) {
      refs["solution-count"].textContent = "";
      return;
    }
    refs["folder-up"].disabled = !node.path;
    renderBreadcrumb(node.path);
    refs["solution-count"].textContent = `${node.total} in folder · ${total} total`;
    refs["solution-note"].textContent =
      "Click folders to navigate; click a file to select, double-click or press Load selected solution.";

    const dirs = Array.from(node.dirs.values()).sort((a, b) => a.name.localeCompare(b.name));
    const files = node.files.slice().sort((a, b) => a.path.localeCompare(b.path));
    if (!dirs.length && !files.length) {
      const empty = document.createElement("div");
      empty.className = "file-list-empty";
      empty.textContent = "This folder is empty.";
      listEl.appendChild(empty);
      return;
    }
    for (const dirNode of dirs) listEl.appendChild(makeFolderRow(dirNode));
    for (const entry of files) listEl.appendChild(makeFileRow(entry));
  }

  async function loadSolutionLibrary() {
    try {
      const res = await fetch("/api/solutions", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      if (!Array.isArray(list) || !list.length) throw new Error("empty list");
      solutionLibrary = list;
      solutionTree = buildSolutionTree(list);
      refs["solution-library"].classList.remove("hidden");
      renderSolutionLibrary();
    } catch (err) {
      refs["solution-library"].classList.add("hidden");
    }
  }

  async function loadSelectedLibrarySolution() {
    if (!selectedSolution) return;
    const relPath = selectedSolution.path;
    try {
      showBanner(`Loading ${relPath}…`, true);
      const res = await fetch("/api/solution?path=" + encodeURIComponent(relPath), { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      loadSolutionPayload(data, relPath);
      showBanner(
        `Loaded solution “${data.solution_data.name || data.puzzle_stem}” ` +
          `(puzzle ${data.puzzle_stem}, ${relPath}).`,
        true
      );
    } catch (err) {
      showBanner(`Failed to load solution: ${err.message}`);
    }
  }

  // ---------------------------------------------------------------- events
  refs["solution-input"].addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const sol = OMSol.parseSolutionBytes(buf);
      if (OMSol.isProduction(sol, null)) {
        throw new Error("Production solutions (out-rep / pipe) are not supported");
      }
      const bytes = new Uint8Array(buf);
      pendingSolution = sol;
      pendingSolutionBytes = bytes;
      if (payload && payload.puzzle_data && currentPuzzleStem === sol.puzzle) {
        loadSolutionPayload({
          kind: "solution",
          source: file.name,
          solution_path: file.name,
          puzzle_path: payload.puzzle_path || null,
          puzzle_stem: sol.puzzle,
          solution_data: sol,
          puzzle_data: payload.puzzle_data,
          _solutionBytes: bytes,
          _puzzleBytes: payload._puzzleBytes || null,
        }, file.name);
        showBanner(`Loaded solution “${sol.name || sol.puzzle}” (${sol.puzzle}.puzzle).`, true);
      } else {
        showBanner(
          `Parsed solution “${sol.name || sol.puzzle}” for puzzle ${sol.puzzle}. ` +
            `Click “Load .puzzle” and choose ${sol.puzzle}.puzzle (or use the solution library).`,
          true
        );
      }
    } catch (err) {
      showBanner(`Failed to load solution ${file.name}: ${err.message}`);
    } finally {
      event.target.value = "";
    }
  });

  refs["puzzle-input"].addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const puzzleData = V.parsePuzzleBytes(buf);
      const stem = file.name.replace(/\.puzzle$/i, "");
      currentPuzzleStem = stem;
      if (pendingSolution) {
        const sol = pendingSolution;
        const solBytes = pendingSolutionBytes;
        pendingSolution = null;
        pendingSolutionBytes = null;
        loadSolutionPayload({
          kind: "solution",
          source: file.name,
          puzzle_path: file.name,
          puzzle_stem: stem,
          solution_data: sol,
          puzzle_data: puzzleData,
          _solutionBytes: solBytes,
          _puzzleBytes: new Uint8Array(buf),
        }, file.name);
        showBanner(`Loaded solution “${sol.name || sol.puzzle}” with puzzle ${puzzleData.name}.`, true);
        return;
      }
      if (payload && payload.solution_data) {
        loadSolutionPayload({
          ...payload,
          puzzle_data: puzzleData,
          puzzle_path: file.name,
          puzzle_stem: stem,
          _puzzleBytes: new Uint8Array(buf),
        }, loadedFileName);
        showBanner(`Updated puzzle geometry “${puzzleData.name}” from ${file.name}.`, true);
        return;
      }
      throw new Error("Load a .solution first");
    } catch (err) {
      showBanner(`Failed to load puzzle ${file.name}: ${err.message}`);
    } finally {
      event.target.value = "";
    }
  });

  refs["gantt-canvas"].addEventListener("pointermove", (event) => {
    if (!scene || !ganttLayout) return;
    const hit = ganttHitTest(event);
    const hover = refs["gantt-hover"];
    if (!hit || !hit.inRows) {
      hideGanttHover();
      if (!ganttDragging) refs["gantt-readout"].textContent = "Click or drag to seek";
      return;
    }
    const L = ganttLayout;
    hover.style.display = "block";
    hover.style.left = (L.left + hit.frac * L.plotW) + "px";
    hover.style.top = (L.top - 2) + "px";
    hover.style.height = Math.max(0, L.height - L.top - 4) + "px";
    const arm = hit.row.arm;
    const ch = OMSol.getArmInstructionAt(scene, arm, hit.cycleIndex);
    const label = ch ? (OMSol.ACTION_TEXT[ch] || ch) : "idle";
    refs["gantt-readout"].textContent = `${arm.label} ${arm.name} · cycle ${hit.cycleIndex + 1} · ${label}`;
    if (ganttDragging) {
      setFrame(Math.round(hit.frac * L.total));
    }
  });
  refs["gantt-canvas"].addEventListener("pointerdown", (event) => {
    if (!scene || !ganttLayout || event.button !== 0) return;
    const hit = ganttHitTest(event);
    if (!hit || !hit.inRows) return;
    ganttDragging = true;
    try { refs["gantt-canvas"].setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
    setFrame(Math.round(hit.frac * ganttLayout.total));
    event.preventDefault();
  });
  const endGanttDrag = (event) => {
    if (!ganttDragging) return;
    ganttDragging = false;
    try { refs["gantt-canvas"].releasePointerCapture(event.pointerId); } catch (err) { /* ignore */ }
  };
  refs["gantt-canvas"].addEventListener("pointerup", endGanttDrag);
  refs["gantt-canvas"].addEventListener("pointercancel", endGanttDrag);
  refs["gantt-canvas"].addEventListener("pointerleave", () => {
    if (!ganttDragging) {
      hideGanttHover();
      refs["gantt-readout"].textContent = "Click or drag to seek";
    }
  });
  window.addEventListener("resize", () => {
    if (scene) drawGantt();
  });

  refs["solution-search"].addEventListener("input", () => {
    selectedSolution = null;
    refs["solution-load-btn"].disabled = true;
    refs["solution-selected"].textContent = "Select a solution file";
    renderSolutionLibrary();
  });
  refs["folder-up"].addEventListener("click", () => {
    if (!currentDirPath) return;
    const parts = currentDirPath.split("/");
    parts.pop();
    currentDirPath = parts.join("/");
    selectedSolution = null;
    renderSolutionLibrary();
  });
  refs["solution-load-btn"].addEventListener("click", loadSelectedLibrarySolution);

  refs["play-btn"].addEventListener("click", togglePlay);
  refs["next-move"].addEventListener("click", playNextMove);
  refs["prev-btn"].addEventListener("click", () => setFrame(t > 0 ? frame : frame - 1));
  refs["next-btn"].addEventListener("click", () => setFrame(frame + 1));
  refs["reset-btn"].addEventListener("click", () => setFrame(0));
  refs["timeline"].addEventListener("input", (event) => {
    setFrame(Number(event.target.value));
  });
  refs["speed"].addEventListener("input", (event) => {
    speed = Number(event.target.value);
    refs["speed-label"].textContent = `${speed} cycles/s`;
  });

  for (const [id, key] of [
    ["toggle-history", "showHistory"],
    ["toggle-coords", "showCoords"],
    ["toggle-tracks", "showTracks"],
    ["toggle-labels", "showLabels"],
  ]) {
    refs[id].addEventListener("change", (event) => {
      renderer.setOptions({ [key]: event.target.checked });
      renderBoard();
    });
  }

  refs["zoom-in"].addEventListener("click", () => zoomBy(1 / 1.18));
  refs["zoom-out"].addEventListener("click", () => zoomBy(1.18));
  refs["fit-view"].addEventListener("click", () => renderer.resetView());

  renderer.svg.addEventListener("wheel", (event) => {
    event.preventDefault();
    const factor = event.deltaY > 0 ? 1.12 : 1 / 1.12;
    zoomBy(factor, { x: event.clientX, y: event.clientY });
  }, { passive: false });

  renderer.svg.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !scene) return;
    const ctm = renderer.svg.getScreenCTM();
    if (!ctm) return;
    dragging = {
      startX: event.clientX,
      startY: event.clientY,
      view: renderer.getView(),
      scaleX: 1 / ctm.a,
      scaleY: 1 / ctm.d,
    };
    try { renderer.svg.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
  });
  renderer.svg.addEventListener("pointermove", (event) => {
    if (dragging) {
      const dx = (event.clientX - dragging.startX) * dragging.scaleX;
      const dy = (event.clientY - dragging.startY) * dragging.scaleY;
      renderer.setView({
        x: dragging.view.x - dx,
        y: dragging.view.y - dy,
        w: dragging.view.w,
        h: dragging.view.h,
      });
      return;
    }
    if (!scene) return;
    const w = renderer.screenToWorld(event.clientX, event.clientY);
    const cell = V.pixelToAxial(w.x, w.y, scene.hexSize);
    const desc = OMSol.describeCell(scene, cell, frame);
    refs["coord-readout"].textContent =
      `axial (u,v) = (${cell.u}, ${cell.v})` + (desc ? ` · ${desc}` : "");
  });
  const endDrag = (event) => {
    if (!dragging) return;
    dragging = null;
    try { renderer.svg.releasePointerCapture(event.pointerId); } catch (err) { /* ignore */ }
  };
  renderer.svg.addEventListener("pointerup", endDrag);
  renderer.svg.addEventListener("pointercancel", endDrag);
  renderer.svg.addEventListener("pointerleave", () => {
    if (!dragging) refs["coord-readout"].textContent = "Hover the grid to read axial coordinates";
  });

  window.addEventListener("keydown", (event) => {
    if (event.code === "Space" && event.target?.closest(".export-status, #export-mp4")) return;
    if (event.target && ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)) {
      if (event.code !== "Space") return;
    }
    if (event.code === "Space") {
      event.preventDefault();
      togglePlay();
    } else if (event.code === "ArrowLeft") {
      event.preventDefault();
      setFrame(t > 0 ? frame : frame - 1);
    } else if (event.code === "ArrowRight") {
      event.preventDefault();
      setFrame(frame + 1);
    } else if (event.code === "Home") {
      event.preventDefault();
      setFrame(0);
    } else if (event.code === "End") {
      event.preventDefault();
      if (scene) setFrame(scene.totalCycles || 0);
    }
  });

  speed = Number(refs["speed"].value) || 2;
  refs["speed-label"].textContent = `${speed} cycles/s`;
  drawGantt();
  loadInitialSolution();
  loadSolutionLibrary();
})();
