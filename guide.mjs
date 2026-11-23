// A small Markdown to HTML converter for docs/GUIDE.md: headings, rules, paragraphs, lists (with indented
// paragraphs and images inside items), tables, images, links, bold, italic and code. Everything is escaped first.
export function guideHtml(md) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  // a relative path (guide/compare.jpg), or a web or mail address; never javascript: or data:
  const okUrl = (u) => /^(https?:|mailto:)/i.test(u) || !/^[^/?#]*:/.test(u);
  const inline = (t) => esc(t)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, u) => (okUrl(u) ? `<img alt="${alt}" src="${u}">` : alt))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, txt, u) => (okUrl(u) ? `<a href="${u}" target="_blank" rel="noopener">${txt}</a>` : txt))
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n"), out = []; // Windows line ends too
  let i = 0;
  const cells = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)$/))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (/^---+\s*$/.test(l)) { out.push("<hr>"); i++; continue; }
    if (l.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++]);
      const head = cells(rows[0]), body = rows.slice(2).map(cells);
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>` +
        body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("") + "</tbody></table>");
      continue;
    }
    const item = /^(-|\d+\.)\s+/;
    if (item.test(l)) {
      const ordered = /^\d/.test(l), items = [];
      while (i < lines.length) {
        if (item.test(lines[i])) { items.push([[lines[i].replace(item, "")]]); i++; continue; }
        if (/^\s{2,}\S/.test(lines[i])) { items.at(-1).at(-1).push(lines[i].trim()); i++; continue; }
        if (!lines[i].trim() && /^\s{2,}\S/.test(lines[i + 1] || "")) { items.at(-1).push([]); i++; continue; }
        break;
      }
      const li = (paras) => paras.filter((p) => p.length).map((p, k) => (k ? `<p>${inline(p.join(" "))}</p>` : inline(p.join(" ")))).join("");
      out.push(`<${ordered ? "ol" : "ul"}>${items.map((p) => `<li>${li(p)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    const para = [];
    // the first line always belongs to the paragraph (nothing above took it), so every round moves on: a line such as
    // "--- end of part 1" that only looks like a rule used to stop the paragraph before it started, for ever
    do para.push(lines[i++].trim());
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|---+\s*$|\||-\s|\d+\.\s)/.test(lines[i]));
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>How to use Cloak</title><style>
:root { color-scheme: light dark; --bg: #f7f7f4; --card: #fff; --ink: #1b2233; --muted: #5d6576; --line: #e2e4e9; --link: #3b5bdb; }
@media (prefers-color-scheme: dark) { :root { --bg: #1d1f24; --card: #262930; --ink: #e8e6e1; --muted: #a3a7b0; --line: #393d46; --link: #8ea6ff; } }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 24px 24px 64px; }
h1 { font-size: 30px; margin: 8px 0 12px; } h2 { font-size: 22px; margin: 28px 0 8px; } h3 { font-size: 18px; margin: 20px 0 6px; }
hr { border: 0; border-top: 1px solid var(--line); margin: 26px 0; }
a { color: var(--link); } code { font: 14px ui-monospace, Menlo, monospace; background: var(--card); border: 1px solid var(--line); border-radius: 5px; padding: 1px 5px; }
img { display: block; max-width: 100%; border: 1px solid var(--line); border-radius: 10px; margin: 12px 0; }
table { border-collapse: collapse; width: 100%; margin: 10px 0 14px; background: var(--card); font-size: 15px; }
th, td { text-align: left; vertical-align: top; padding: 8px 10px; border: 1px solid var(--line); } th { font-weight: 650; }
li { margin: 4px 0; } li p { margin: 8px 0; }
</style></head><body><main>${out.join("\n")}</main></body></html>`;
}

// Pictures the guide shows (relative paths such as guide/compare.jpg): the build stops if one is missing.
export function guideImages(md) {
  return [...String(md).matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((u) => !/^[a-z]+:/i.test(u));
}
