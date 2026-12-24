import { notesIn } from "./notes.ts";

export type Source = { file: string; text: string };
export type Issue = { text: string; file?: string; line?: number };

const blank = (s: string) => s.replace(/[^\n]/g, " ");
/** The text without comments and verbatim parts; every offset stays the same. */
export const blankVerbatim = (tex: string) => tex.replace(/\\begin\{(verbatim|lstlisting|minted|comment)\*?\}[^]*?\\end\{\1\*?\}/g, blank);
export const codeOf = (tex: string) => blankVerbatim(tex).replace(/(?<!\\)%.*/g, blank);
const split = (keys: string) => keys.split(",").map((k) => k.trim()).filter(Boolean);

// What BibTeX's usual styles warn about; "a|b" means either.
const REQUIRED: Record<string, string[]> = {
  article: ["author", "title", "journal|journaltitle", "year|date"],
  inproceedings: ["author", "title", "booktitle", "year|date"],
  conference: ["author", "title", "booktitle", "year|date"],
  incollection: ["author", "title", "booktitle", "publisher", "year|date"],
  book: ["author|editor", "title", "publisher", "year|date"],
  phdthesis: ["author", "title", "school|institution", "year|date"],
  mastersthesis: ["author", "title", "school|institution", "year|date"],
  techreport: ["author", "title", "institution", "year|date"],
};

/** Keys in the \\cite commands of text without comments; "*" if \\nocite{*} takes them all. */
export const citedIn = (code: string) =>
  new Set([...code.matchAll(/\\[A-Za-z]*cite[A-Za-z]*\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]+)\}/g)].flatMap((m) => split(m[1])));

/** What a reviewer would stumble over, in the paper's files (reading order) and its .bib files. */
export function checkPaper(tex: Source[], bibs: Source[]): Issue[] {
  const issues: Issue[] = [];
  const add = (s: Source, at: number, text: string) => issues.push({ text, file: s.file, line: s.text.slice(0, at).split("\n").length });
  const code = tex.map((s) => ({ ...s, code: codeOf(s.text) }));
  const all = code.map((s) => s.code).join("\n");

  for (const s of code) {
    for (const m of s.text.matchAll(/(?<!\\)%.*?\b(?:TODO|FIXME)\b.*|(?<!\{)\\todo\s*(?:\[[^\]]*\])?\{[^{}]*\}?/g)) {
      if (m[0][0] === "%" || s.code[m.index] === "\\") add(s, m.index, `Left to do: ${m[0].replace(/^%+\s*/, "").slice(0, 80)}`);
    }
  }

  for (const s of tex) for (const n of notesIn(s.text)) issues.push({ text: `Note from ${n.who}: ${n.text}`, file: s.file, line: n.line });

  const labels = new Set<string>();
  for (const s of code) {
    for (const m of s.code.matchAll(/\\label\s*\{([^{}]+)\}/g)) {
      if (labels.has(m[1])) add(s, m.index, `The label “${m[1]}” is used twice, so references to it may show the wrong number`);
      labels.add(m[1]);
    }
  }

  const mentioned = new Set([...all.matchAll(/\\(?:[A-Za-z]*ref(?:range)?\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]+)\}(?:\{([^{}]+)\})?|hyperref\s*\[([^\]]+)\])/g)]
    .flatMap((m) => m.slice(1).flatMap((k) => split(k ?? ""))));
  for (const s of code) {
    for (const m of s.code.matchAll(/\\begin\{(?:side|sideways|wrap)?(figure|table)\*?\}([^]*?)\\end\{(?:side|sideways|wrap)?\1\*?\}/g)) {
      const own = [...m[2].matchAll(/\\label\s*\{([^{}]+)\}/g)].map((l) => l[1]);
      if (own.some((l) => mentioned.has(l))) continue;
      add(s, m.index, own.length ? `The text never mentions the ${m[1]} “${own[0]}”` : `This ${m[1]} has no \\label, so the text can't refer to it`);
    }
  }

  const cited = citedIn(all);
  for (const s of bibs) {
    for (const m of s.text.matchAll(/^[ \t]*@(\w+)\s*\{\s*([^,\s{}]+)\s*,/gm)) {
      const needed = REQUIRED[m[1].toLowerCase()];
      if (!needed || !(cited.has(m[2]) || cited.has("*"))) continue;
      const names = fieldsOf(s.text, m.index + m[0].length);
      if (names.has("crossref") || names.has("xdata")) continue; // the rest is in another entry
      const missing = needed.filter((f) => !f.split("|").some((n) => names.has(n))).map((f) => f.split("|")[0]);
      if (missing.length) add(s, m.index + m[0].indexOf("@"), `The reference “${m[2]}” has no ${missing.join(", ")}`);
    }
  }
  return issues;
}

/** The filled-in fields (name -> value with its braces) of the .bib entry whose fields start at `from`. */
export function fieldsOf(bib: string, from: number): Map<string, string> {
  const names = new Map<string, string>();
  let depth = 1, quoted = false, start = from;
  for (let i = from; i < bib.length && depth > 0; i++) {
    const c = bib[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === '"' && depth === 1) quoted = !quoted;
    if (depth === 0 || (c === "," && depth === 1 && !quoted)) {
      const m = bib.slice(start, i).match(/^\s*([\w-]+)\s*=\s*([^]*)$/);
      if (m && /[^\s{}"]/.test(m[2])) names.set(m[1].toLowerCase(), m[2].trim());
      start = i + 1;
    }
  }
  return names;
}
