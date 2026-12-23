// LaTeX for pasted tables and images, as CodeMirror snippets (Tab moves between the ${fields}).

/** Text as a spreadsheet copies it: tabs between cells; a cell with a tab, line break or quote is in quotes. */
export function parseCells(tsv: string): string[][] {
  const rows: string[][] = [[]];
  for (const [, quoted, bare, end] of tsv.replace(/\r\n?/g, "\n").matchAll(/(?:"((?:[^"]|"")*)"(?=[\t\n]|$)|([^\t\n]*))(\t|\n|$)/g)) {
    rows[rows.length - 1].push((quoted?.replace(/""/g, '"') ?? bare).replace(/\s+/g, " ").trim());
    if (end === "\n") rows.push([]);
    if (!end) break;
  }
  while (rows.length && rows[rows.length - 1].every((c) => !c)) rows.pop();
  const width = Math.max(0, ...rows.map((r) => r.reduce((last, c, i) => (c ? i + 1 : last), 0)));
  return rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
}

const SPECIAL: Record<string, string> = { "\\": "\\textbackslash{}", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" };
const escapeTex = (s: string) => s.replace(/[\\~^{}$&#%_]/g, (c) => SPECIAL[c] ?? `\\${c}`);
/** A snippet reads \{ as a plain brace and ${...} as a field. */
const escapeSnippet = (s: string) => s.replace(/\\(?=[{}])/g, "\\\\").replace(/([$#])(?=\{)/g, "$1\\");

const NUMBER = /^[-+−(]?[^\p{L}\d]{0,2}\p{Nd}[\p{Nd}.,٫٬\s]*(?:[eE][-+]?\d+)?\s*[%٪]?\)?$/u;

/** A table with the first row as its header; number columns are right-aligned. Null if there aren't two cells. */
export function table(tsv: string): string | null {
  const [head, ...body] = parseCells(tsv);
  if (!head || head.length * (body.length + 1) < 2) return null;
  const spec = head.map((_, i) => {
    const cells = body.map((r) => r[i]).filter(Boolean);
    return cells.length && cells.every((c) => NUMBER.test(c)) ? "r" : "l";
  }).join("");
  // After \\, TeX would take a [ or * as an option of the line break.
  const line = (r: string[]) => `\t\t${escapeSnippet(r.map(escapeTex).join(" & ").replace(/^(?=[[*])/, "{}"))} \\\\\n`;
  return `\\begin{table}[htbp]\n\t\\centering\n\t\\caption{\${Caption}}\n\t\\label{tab:\${label}}\n\t\\begin{tabular}{${spec}}\n\t\t\\hline\n` +
    `${line(head)}\t\t\\hline\n${body.map(line).join("")}\t\t\\hline\n\t\\end{tabular}\n\\end{table}`;
}

/** `file` as \includegraphics needs it; the label comes from its name. */
export function figure(file: string): string {
  const label = file.split("/").pop()!.replace(/\.\w+$/, "");
  return `\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=0.8\\linewidth]{${file}}\n\t\\caption{\${Caption}}\n\t\\label{fig:\${${label}}}\n\\end{figure}`;
}

/** File name without extension, made of characters \includegraphics and \label always accept. */
export const imageStem = (path: string) =>
  path.split("/").pop()!.replace(/\.\w+$/, "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}-]+/gu, "-").replace(/^-+|-+$/g, "") || "figure";

export const isImage = (path: string) => /\.(png|jpe?g|pdf|gif|tiff?|heic|webp|bmp)$/i.test(path);

/** Where to add \usepackage{graphicx} in a main document that doesn't load it; null if it does. */
export function graphicxAt(tex: string): number | null {
  const code = tex.replace(/(?<!\\)%.*/g, (c) => " ".repeat(c.length));
  if (/\{[^{}]*\bgraphicx\b[^{}]*\}/.test(code)) return null;
  const m = code.match(/\\documentclass\s*(?:\[[^\]]*\])?\s*\{[^{}]*\}/);
  return m ? m.index! + m[0].length : null;
}
