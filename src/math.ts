// The formula around the cursor, for the preview while typing.

const NUMBERED = "equation|align|gather|alignat|multline|eqnarray|flalign|math|displaymath";
const MATH = new RegExp([
  String.raw`\\begin\{((?:${NUMBERED})\*?)\}([^]*?)\\end\{\1\}`,
  String.raw`\\\[([^]*?)\\\]`,
  String.raw`\\\(([^]*?)\\\)`,
  String.raw`(?<!\\)\$\$([^]*?)(?<!\\)\$\$`,
  String.raw`(?<!\\)\$((?:\\[^]|[^$\\])+)\$`,
].join("|"), "g");

export type Formula = { from: number; to: number; tex: string; display: boolean };

/** TeX allows no empty line in math, so only the paragraph around `pos` matters. */
export function mathAt(text: string, pos: number): Formula | null {
  const before = [...text.slice(0, pos).matchAll(/\n[ \t]*\n/g)].pop();
  const start = before ? before.index + before[0].length : 0;
  const rest = text.slice(pos).search(/\n[ \t]*\n/);
  const part = text.slice(start, rest < 0 ? undefined : pos + rest).replace(/(?<!\\)%.*/g, (c) => " ".repeat(c.length));
  for (const m of part.matchAll(MATH)) {
    const from = start + m.index, to = from + m[0].length;
    if (pos <= from || pos >= to) continue;
    const [, env, inEnv, brackets, parens, dollars, dollar] = m;
    const tex = (env ? environment(env, inEnv) : brackets ?? parens ?? dollars ?? dollar).replace(/\\label\s*\{[^{}]*\}/g, "").trim();
    return tex ? { from, to, tex, display: env !== "math" && parens === undefined && dollar === undefined } : null;
  }
  // Still being typed: a $ on this line with no partner yet.
  const line = part.slice(0, pos - start).replace(MATH, (c) => " ".repeat(c.length)).split("\n").pop()!;
  const open = line.search(/(?<!\\)\$(?!\$)/);
  const tex = open < 0 ? "" : line.slice(open + 1).trim();
  return tex ? { from: pos - line.length + open, to: pos, tex, display: false } : null;
}

// KaTeX doesn't know every environment; unnumbered, since it can't know the number.
function environment(env: string, body: string): string {
  const name = env.replace("*", "");
  if (name === "math" || name === "displaymath" || name === "equation") return body;
  if (name === "multline") return `\\begin{gather*}${body}\\end{gather*}`;
  if (name === "eqnarray") return `\\begin{array}{rcl}${body}\\end{array}`;
  return `\\begin{${name === "flalign" ? "align" : name}*}${body}\\end{${name === "flalign" ? "align" : name}*}`;
}

/** The author's own commands, as KaTeX takes them. */
export function macrosOf(tex: string): Record<string, string> {
  const out: Record<string, string> = {};
  const code = tex.replace(/(?<!\\)%.*/g, "");
  const body = String.raw`\{((?:[^{}]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*)\}`;
  for (const m of code.matchAll(new RegExp(String.raw`\\(?:re)?newcommand\*?\s*\{?(\\[A-Za-z]+)\}?\s*(?:\[\d\])?(\[[^\]]*\])?\s*${body}`, "g"))) {
    if (!m[2]) out[m[1]] = m[3]; // KaTeX has no optional arguments
  }
  for (const m of code.matchAll(/\\DeclareMathOperator(\*?)\s*\{?(\\[A-Za-z]+)\}?\s*\{([^{}]*)\}/g)) out[m[2]] = `\\operatorname${m[1]}{${m[3]}}`;
  return out;
}
