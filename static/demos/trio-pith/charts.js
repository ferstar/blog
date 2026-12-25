const { version } = document.documentElement.dataset;
const { node, table } = await import("./preview.js" + version);

async function loadBenchmarks() {
  const response = await fetch("./benchmarks/balanced.json" + version);
  if (!response.ok) throw new Error("Benchmark data unavailable");
  drawDashboard(await response.json());
}

loadBenchmarks().catch((error) => {
  document.getElementById("charts").textContent = error.message;
});

const colors = ["var(--accent)", "var(--violet)", "var(--blue)", "var(--orange)", "var(--rose)"];
const axis = document.getElementById("axis");
const tip = document.getElementById("plot-tip");

function svg(tag, attrs, text) {
  const item = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value);
  if (text != null) item.textContent = text;
  return item;
}

function tooltip(target, text) {
  target.setAttribute("tabindex", "0");
  target.setAttribute("aria-label", text);
  function show() {
    tip.textContent = text;
    tip.hidden = false;
    const box = target.getBoundingClientRect();
    const left = box.left + (box.width - tip.offsetWidth) / 2;
    tip.style.left = Math.max(8, Math.min(left, innerWidth - tip.offsetWidth - 8)) + "px";
    tip.style.top = (box.top > tip.offsetHeight + 12
      ? box.top - tip.offsetHeight - 8 : box.bottom + 8) + "px";
  }
  const hide = () => { tip.hidden = true; };
  target.onpointerenter = target.onfocus = show;
  target.onpointerleave = target.onblur = hide;
  target.onkeydown = (event) => { if (event.key === "Escape") hide(); };
}

// Find the nearest free label slot, including when three structure scores tie at zero.
function placeLabel(plot, point, obstacles, width) {
  const { x, y, radius, name, color, score } = point;
  const label = svg("text", { class: "bubble-label", fill: color },
    name + " · " + score.toFixed(1) + "%");
  plot.append(label);
  const size = label.getComputedTextLength();
  const left = Math.max(35, Math.min(width - size - 4, x - size / 2));
  for (let step = 0; step < 18; step++) {
    for (const direction of [-1, 1]) {
      const middle = y + direction * (radius + 15 + step * 18);
      if (middle < 31 || middle > 284) continue;
      const box = { left, right: left + size, top: middle - 9, bottom: middle + 9 };
      if (obstacles.some((other) =>
        box.left < other.right + 3 && box.right + 3 > other.left &&
        box.top < other.bottom && box.bottom > other.top)) continue;
      obstacles.push(box);
      label.setAttribute("x", left);
      label.setAttribute("y", middle + 4);
      plot.insertBefore(svg("line", {
        x1: x, x2: x, y1: y + direction * radius, y2: middle - direction * 9,
        stroke: color, opacity: 0.6,
      }), plot.firstChild);
      return;
    }
  }
}

function scatterPlot(engines) {
  const plot = document.getElementById("scatter");
  const width = Math.max(320, plot.clientWidth);
  if (!plot.clientWidth) return;
  plot.setAttribute("aria-label", axis.selectedOptions[0].text + " versus P95 latency");
  plot.setAttribute("viewBox", "0 0 " + width + " 340");
  plot.replaceChildren();
  const right = width - (width < 440 ? 32 : 46);
  const latencyX = (ms) => 36 + Math.log10(ms / 10) * (right - 36) / Math.log10(320 / 10);
  const floor = { quality: 40, recall: 80, structure: 0 }[axis.value];
  const scoreY = (value) => 49 + (100 - value) * 206 / (100 - floor);
  for (const ms of [10, 30, 100, 300]) {
    const x = latencyX(ms);
    plot.append(svg("line", { x1: x, x2: x, y1: 40, y2: 290 }),
      svg("text", { x, y: 306, "text-anchor": "middle" }, ms + " ms"));
  }
  for (let value = floor; value <= 100; value += (100 - floor) / 4) {
    const y = scoreY(value);
    plot.append(svg("line", { x1: 36, x2: width - 5, y1: y, y2: y }),
      svg("text", { x: 30, y: y + 4, "text-anchor": "end" }, value + "%"));
  }
  plot.append(svg("text", { x: 35, y: 14, class: "guide" }, "← Faster & Higher Quality"),
    svg("text", { x: width / 2, y: 333, "text-anchor": "middle" }, "P95 latency (ms) · log scale"));

  const points = engines.map((e) => ({
    ...e, x: latencyX(e.p95), y: scoreY(e[axis.value]), score: e[axis.value],
    radius: Math.sqrt(e.rss) * (width < 440 ? 0.81 : 1.1),
  })).sort((a, b) => a.x - b.x);
  // Trace the boundary of the region dominated by the visible engines.
  let best = Infinity;
  let path = "M" + points[0].x + " 290";
  for (const point of points) {
    if (point.y >= best) continue;
    best = point.y;
    path += " H" + point.x + " V" + best;
  }
  plot.append(svg("path", { d: path + " H" + (width - 4), class: "frontier" }));
  const obstacles = points.map(({ x, y, radius }) => ({
    left: x - radius, right: x + radius, top: y - radius - 3, bottom: y + radius + 3,
  }));
  for (const point of points) {
    const { x, y, radius, color, name, p95, rss, score } = point;
    const dot = svg("circle", { cx: x, cy: y, r: radius, stroke: color, fill: color,
      class: point.primary ? "bubble primary" : "bubble" });
    tooltip(dot, name + "\n" + axis.selectedOptions[0].text + " " + score.toFixed(1) +
      "%\nP95 " + p95.toFixed(2) + " ms · RSS " + rss.toFixed(1) + " MiB");
    plot.append(dot);
    placeLabel(plot, point, obstacles, width);
  }
}

const dimensions = ["Recall", "Code", "Table", "Heading", "Speed", "Memory"];
function radarPlot(engines) {
  const plot = document.getElementById("radar");
  plot.replaceChildren();
  function vertex(index, radius) {
    const angle = index * Math.PI / 3;
    return [190 + Math.sin(angle) * radius, 160 - Math.cos(angle) * radius];
  }
  for (const radius of [28, 56, 84, 112]) {
    plot.append(svg("polygon", { points: dimensions.map((_, i) => vertex(i, radius)).join(" ") }));
  }
  dimensions.forEach((name, i) => {
    const [x, y] = vertex(i, 138);
    const [x2, y2] = vertex(i, 112);
    plot.append(svg("line", { x1: 190, y1: 160, x2, y2 }),
      svg("text", { x, y: y + 4, "text-anchor": "middle" }, name));
  });
  for (const e of engines) {
    const points = e.profile.map((value, i) => vertex(i, 112 * value / 100)).join(" ");
    const shape = svg("polygon", { points, stroke: e.color, fill: e.color,
      class: e.primary ? "profile primary" : "profile", "data-engine": e.name });
    tooltip(shape, e.name + "\n" + dimensions.map((label, i) =>
      label + " " + e.profile[i].toFixed(1) + "%").join("\n"));
    plot.append(shape);
  }
}

function scorecard(engines) {
  const columns = [
    ["recall", "Recall"], ["code", "Code"], ["table", "Table"], ["heading", "Heading"],
    ["noise", "Noise ↓"], ["p50", "P50 ↓", "ms"], ["p95", "P95 ↓", "ms"], ["rss", "RSS ↓", "MiB"],
  ];
  const lowerIsBetter = new Set(["noise", "p50", "p95", "rss"]);
  const best = columns.map(([key]) =>
    (lowerIsBetter.has(key) ? Math.min : Math.max)(...engines.map((e) => e[key])));
  const grid = table(["Engine", ...columns.map(([, title]) => title)], []);
  grid.setAttribute("aria-label", "All 70 pages, best results highlighted");
  for (const engine of engines) {
    const row = grid.insertRow();
    const heading = node("th", engine.name);
    heading.scope = "row";
    heading.style.setProperty("--series", engine.color);
    row.append(heading);
    columns.forEach(([key, title, unit = "%"], i) => {
      const cell = row.insertCell();
      cell.dataset.metric = title;
      const value = engine[key].toFixed(unit === "ms" ? 2 : 1);
      cell.append(node("span", value + (unit === "%" ? unit : " " + unit),
        engine[key] === best[i] ? "best" : ""));
    });
  }
  document.getElementById("scorecard").replaceChildren(grid);
}

function drawDashboard(data) {
  const fastest = Math.min(...data.all.map((r) => r.p95));
  const lightest = Math.min(...data.all.map((r) => r.rss));
  const engines = data.all.map((r, i) => {
    const structure = (r.code + r.table + r.heading) / 3;
    return {
      ...r, name: data.engines[i].name, color: colors[i], primary: i === 0,
      structure, quality: (r.recall + structure) / 2,
      profile: [r.recall, r.code, r.table, r.heading, 100 * fastest / r.p95, 100 * lightest / r.rss],
    };
  });
  const visible = new Set(engines);
  function draw() {
    tip.hidden = true;
    const selected = engines.filter((e) => visible.has(e));
    scatterPlot(selected);
    radarPlot(selected);
  }
  for (const engine of engines) {
    const button = node("button", engine.name);
    button.style.setProperty("--series", engine.color);
    button.setAttribute("aria-pressed", true);
    button.onpointerenter = () => {
      if (!visible.has(engine)) return;
      for (const shape of document.querySelectorAll("#radar .profile")) {
        shape.classList.toggle("muted", shape.dataset.engine !== engine.name);
      }
    };
    button.onpointerleave = () => {
      for (const shape of document.querySelectorAll("#radar .muted")) {
        shape.classList.remove("muted");
      }
    };
    button.onclick = () => {
      if (visible.has(engine) && visible.size === 1) return;
      if (visible.has(engine)) visible.delete(engine);
      else visible.add(engine);
      button.setAttribute("aria-pressed", visible.has(engine));
      draw();
    };
    document.getElementById("legend").append(button);
  }
  axis.onchange = draw;
  window.addEventListener("scroll", () => { tip.hidden = true; }, { passive: true });
  new ResizeObserver(draw).observe(document.getElementById("scatter"));
  scorecard(engines);
  draw();
}
