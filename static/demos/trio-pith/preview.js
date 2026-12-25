export function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
export function table(headers, rows) {
  const grid = node("table");
  for (const [i, values] of [headers, ...rows].entries()) {
    const row = node("tr");
    for (const value of values) row.append(node(i ? "td" : "th", value));
    grid.append(row);
  }
  return grid;
}
function cells(line) {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((s) => s.trim().replaceAll("\\|", "|").replaceAll("<br>", "\n"));
}
function richText(el, text) {
  for (const [i, part] of text.split(/(\x60+[^\x60]+\x60+)/).entries()) {
    if (i % 2) el.append(node("code", part.replace(/^\x60+|\x60+$/g, "")));
    else el.append(part);
  }
  return el;
}
export function preview(markdown) {
  const fragment = document.createDocumentFragment();
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,6}) (.*)/);
    const code = line.match(/^(\x60{3,}|~{3,})(.*)/);
    if (heading) {
      fragment.append(node("h" + heading[1].length, heading[2]));
    } else if (code) {
      const body = [];
      while (i < lines.length && lines[i].trim() !== code[1])
        body.push(lines[i++]);
      i++;
      const pre = node("pre", body.join("\n"));
      pre.title = code[2];
      fragment.append(pre);
    } else if (line.startsWith("|") && lines[i]?.startsWith("| ---")) {
      i++;
      const rows = [];
      while (lines[i]?.startsWith("|")) rows.push(cells(lines[i++]));
      fragment.append(table(cells(line), rows));
    } else if (/^(- |\d+\. )/.test(line)) {
      const ordered = /^\d/.test(line);
      const list = node(ordered ? "ol" : "ul");
      if (ordered) list.start = parseInt(line);
      i--;
      while (i < lines.length && /^(- |\d+\. )/.test(lines[i])) {
        list.append(
          richText(node("li"), lines[i++].replace(/^(- |\d+\. )/, "")),
        );
      }
      fragment.append(list);
    } else {
      fragment.append(
        richText(
          node(line.startsWith(">") ? "blockquote" : "p"),
          line.replace(/^> ?/, ""),
        ),
      );
    }
  }
  return fragment;
}
