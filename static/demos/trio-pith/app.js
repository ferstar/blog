const { version } = document.documentElement.dataset;
const { node, preview } = await import("./preview.js" + version);

const $ = (id) => document.getElementById(id);
const source = $("source");
const fileInput = $("file");
const output = $("output");
const threshold = $("threshold");
const budget = $("budget");
const overlap = $("overlap");
let mode = 0;
let doc;
let engine;

for (const button of document.querySelectorAll("#cli button")) {
  button.onclick = async () => {
    const code = button.parentElement.nextElementSibling;
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = "Copied";
    } catch {
      window.getSelection().selectAllChildren(code);
      button.textContent = "Selected";
    }
    setTimeout(() => (button.textContent = "Copy"), 1600);
  };
}

function select(group, active) {
  $(group).querySelectorAll("button:not(#import)").forEach((button) =>
    button.setAttribute("aria-pressed", button === active),
  );
}

function showChunks() {
  overlap.max = budget.valueAsNumber - 1;
  for (const control of [budget, overlap])
    control.nextElementSibling.value = control.value;
  const result = JSON.parse(
    engine.chunk(
      doc.markdown,
      JSON.stringify({
        max_tokens: budget.valueAsNumber,
        overlap_tokens: overlap.valueAsNumber,
      }),
    ),
  );
  if (result.error) return output.append(result.error);
  output.append(
    node(
      "small",
      result.chunks.length +
        (result.chunks.length === 1 ? " chunk · " : " chunks · ") +
        result.tokens +
        " estimated tokens",
    ),
  );
  for (const chunk of result.chunks) {
    output.append(
      node(
        "h3",
        "#" +
          (chunk.index + 1) +
          " · " +
          chunk.tokens +
          " tokens · " +
          chunk.overlap +
          " overlap" +
          (chunk.oversized ? " · oversized" : ""),
      ),
      node("pre", chunk.text),
    );
  }
}

function render() {
  select("views", $("views").children[mode]);
  $("inspect").hidden = mode !== 2;
  $("chunk").hidden = mode !== 3;
  output.replaceChildren();
  if (!doc) return output.append($("stats").textContent || "Paste HTML to see the result.");
  if (doc.error) return output.append(doc.error);
  if (mode === 4)
    return output.append(node("pre", JSON.stringify(doc, null, 2)));
  if (mode === 2) {
    threshold.nextElementSibling.value = doc.threshold.toFixed(2);
    for (const block of doc.blocks || []) {
      const detail = node("details", null, block.kept ? "keep" : "drop");
      const label = [
        block.kept ? "KEEP" : "DROP",
        block.probability.toFixed(4),
        block.decision,
        block.text.slice(0, 90),
      ].join(" · ");
      detail.append(
        node("summary", label),
        node(
          "pre",
          doc.feature_names
            .map((name, i) => name + " = " + block.features[i])
            .join("\n"),
        ),
      );
      output.append(detail);
    }
    return;
  }
  if (doc.wall.blocked)
    return output.append(
      node("h2", "Access blocked · " + doc.wall.reason),
      node("pre", JSON.stringify(doc.wall, null, 2)),
    );
  if (!doc.markdown) return output.append("No readable content");
  if (mode === 3) return showChunks();
  output.append(mode === 0 ? preview(doc.markdown) : node("pre", doc.markdown));
}

function size(bytes) {
  return bytes < 1024 ? bytes + " B" : (bytes / 1024).toFixed(1) + " KiB";
}

let timer;
let loading = false;
let original;
function extract() {
  clearTimeout(timer);
  if (!engine || loading) return;
  if (!source.value) {
    doc = undefined;
    render();
    return;
  }
  const start = performance.now();
  doc = JSON.parse(
    engine.extract(
      // Textarea values normalize CRLF. Preserve the exact fixture until edited.
      original?.html ?? source.value,
      JSON.stringify({
        threshold: threshold.valueAsNumber,
        base_url: original?.url,
      }),
    ),
  );
  const elapsed = performance.now() - start || doc.elapsed_ms;
  const duration = elapsed < 0.1 ? "<0.1" : elapsed.toFixed(2);
  const stats = $("stats");
  stats.replaceChildren();
  if (!doc.error) {
    stats.append(
      node("b", size(doc.input_bytes) + " HTML → " + size(doc.output_bytes) + " Markdown"),
      node("span", duration + " ms · WASM"),
      node(
        "b",
        doc.wall.blocked
          ? doc.status + " · " + doc.wall.reason
          : doc.status === "ok"
            ? "Wall clear"
            : "No content",
      ),
    );
    if (doc.status === "ok" && doc.input_bytes) {
      const reduction = 100 * (1 - doc.output_bytes / doc.input_bytes);
      stats.children[0].after(
        node("span", reduction.toFixed(1) + "% byte reduction"),
        node("span", doc.compression_pct.toFixed(1) + "% token reduction"),
      );
    }
  }
  render();
}
let draft = "";
let revision = 0;

const cache = new Map();

function updateDraft() {
  revision++;
  loading = false;
  original = undefined;
  draft = source.value;
  $("stats").textContent = "";
  select("samples", $("paste"));
  clearTimeout(timer);
  timer = setTimeout(extract, 180);
}

function showDraft() {
  source.value = draft;
  updateDraft();
  doc = undefined;
  render();
  $("result").scrollTop = 0;
  source.focus();
}

async function fixture(page, button) {
  const current = ++revision;
  clearTimeout(timer);
  loading = true;
  select("samples", button);
  $("stats").textContent = "Loading " + page.label + "…";
  doc = undefined;
  render();
  original = undefined;
  source.value = "";
  try {
    if (!cache.has(page.id)) {
      // Serve snapshots as plain text so the CDN doesn't rewrite their HTML.
      const response = await fetch("./fixtures/" + page.id + ".txt?v=" + page.sha256);
      if (!response.ok) throw new Error("HTTP " + response.status);
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== page.bytes) throw new Error("Incomplete HTML");
      cache.set(page.id, new TextDecoder().decode(bytes));
    }
  } catch (error) {
    if (current === revision) {
      loading = false;
      $("stats").textContent = page.label + " · " + error.message + " · Click to retry";
      render();
    }
    return;
  }
  if (current !== revision) return;
  loading = false;
  original = { html: cache.get(page.id), url: page.url };
  source.value = original.html;
  $("result").scrollTop = 0;
  extract();
}

async function presets() {
  const response = await fetch("./fixtures/manifest.json" + version);
  if (!response.ok) throw new Error("HTTP " + response.status);
  const pages = await response.json();
  pages.forEach((page) => {
    const button = node("button", page.label);
    button.setAttribute("aria-description", new URL(page.url).hostname + " · " + size(page.bytes));
    button.onclick = () => fixture(page, button);
    $("custom").before(button);
  });
  if (!revision) await fixture(pages[0], $("samples").firstElementChild);
}

$("paste").onclick = showDraft;
Array.from($("views").children).forEach(
  (button, i) =>
    (button.onclick = () => {
      mode = i;
      $("result").scrollTop = 0;
      render();
    }),
);
$("inspect-link").onclick = () => $("views").children[2].click();
threshold.oninput = extract;
budget.oninput = overlap.oninput = render;
source.oninput = updateDraft;
$("clear").onclick = () => {
  draft = "";
  showDraft();
};
$("import").onclick = () => fileInput.click();
fileInput.onchange = async () => {
  const file = fileInput.files[0];
  if (!file) return;
  fileInput.value = "";
  const current = ++revision;
  clearTimeout(timer);
  loading = true;
  try {
    const html = await file.text();
    if (current !== revision) return;
    draft = html;
    showDraft();
  } catch {
    if (current === revision) {
      loading = false;
      $("stats").textContent = "Could not read the HTML file.";
    }
  }
};
presets().catch(() => {
  $("paste").title = "Samples unavailable. Reload to retry.";
  if (!revision) showDraft();
});
render();

async function load() {
  await import("./wasm_exec.js" + version);
  const go = new Go();
  const response = await fetch("./pith.wasm" + version);
  if (!response.ok) throw new Error("WASM HTTP " + response.status);
  $("status").textContent = "Starting Go runtime…";
  const { instance } = await WebAssembly.instantiate(
    await response.arrayBuffer(),
    go.importObject,
  );
  go.run(instance);
  engine = globalThis.TrioPith;
  const info = engine.info();
  threshold.value = info.threshold;
  $("status").textContent = "Local WASM Ready · Zero Uploads";
  extract();
}
load().catch((error) => {
  $("status").textContent = "WASM unavailable";
  $("stats").textContent = error.message;
});
