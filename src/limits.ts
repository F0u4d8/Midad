// What a journal allows, kept in the main document as `% !MIDAD pages=8 abstract=200 blind`,
// so co-authors check against the same limits.

import { codeOf, type Issue, type Source } from "./check.ts";
import { masked } from "./prose.ts";

export type Limits = { pages?: number; words?: number; abstract?: number; blind?: boolean };

const LINE = /^%\s*!MIDAD[ \t]+(.*)$/m;

export function parseLimits(tex: string): Limits {
  const text = tex.match(LINE)?.[1] ?? "";
  const get = (name: string) => Number(text.match(new RegExp(`\\b${name}=(\\d+)`))?.[1]) || undefined;
  return { pages: get("pages"), words: get("words"), abstract: get("abstract"), blind: /\bblind\b/.test(text) };
}

/** The change that writes these limits into the document. */
export function limitsEdit(tex: string, l: Limits): { from: number; to: number; insert: string } {
  const list = [l.pages && `pages=${l.pages}`, l.words && `words=${l.words}`, l.abstract && `abstract=${l.abstract}`, l.blind && "blind"].filter(Boolean);
  const old = tex.match(LINE);
  const from = old?.index ?? 0;
  const to = old ? from + old[0].length + (tex[from + old[0].length] === "\n" ? 1 : 0) : 0;
  return { from, to, insert: list.length ? `% !MIDAD ${list.join(" ")}\n` : "" };
}

/** Words a reader sees; math and commands don't count. */
export const countWords = (tex: string) => masked(tex).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)?.length ?? 0;

/** Where the paper (its files in reading order) breaks the limits. `pages`: of the built PDF. */
export function checkLimits(l: Limits, tex: Source[], pages: number | null): Issue[] {
  const issues: Issue[] = [];
  if (l.pages && pages && pages > l.pages) issues.push({ text: `The paper has ${pages} pages; the limit is ${l.pages}` });
  const code = tex.map((s) => ({ ...s, code: codeOf(s.text) }));

  if (l.words) {
    const n = code.reduce((sum, s) => {
      const start = s.code.indexOf("\\begin{document}");
      return sum + countWords(start < 0 ? s.code : s.code.slice(start));
    }, 0);
    if (n > l.words) issues.push({ text: `The paper has about ${n} words; the limit is ${l.words}` });
  }
  const find = (re: RegExp, text: (m: RegExpMatchArray) => string | null) => {
    for (const s of code) {
      for (const m of s.code.matchAll(re)) {
        const t = text(m);
        if (t) issues.push({ text: t, file: s.file, line: s.code.slice(0, m.index).split("\n").length });
      }
    }
  };
  if (l.abstract) {
    find(/\\begin\{abstract\}([^]*?)\\end\{abstract\}|\\abstract\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, (m) => {
      const n = countWords(m[1] ?? m[2]);
      return n > l.abstract! ? `The abstract has about ${n} words; the limit is ${l.abstract}` : null;
    });
  }
  if (l.blind) {
    find(/\\(?:author|IEEEauthorblockN|affiliation|institute|email|orcidID?|thanks)\s*(?:\[[^\]]*\]\s*)*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g, (m) =>
      /[\p{L}\d]/u.test(m[1]) && !/anonym|مجهول/i.test(m[1]) && !/^\\IEEEauthorblock/.test(m[1].trim())
        ? `Double-blind review: this may name an author: ${m[1].replace(/\s+/g, " ").trim().slice(0, 60)}` : null);
    find(/\\(?:section|subsection|paragraph)\*?\s*\{\s*(acknowledge?ments?|remerciements|funding|شكر[^{}]*)\s*\}|\\begin\{(acks?|acknowledge?ments?|credits)\}/gi, () =>
      "Double-blind review: remove the acknowledgements until the paper is accepted");
    find(/\b(?:our|my) (?:previous|earlier|prior|past) (?:work|paper|study|article)s?\b/gi, (m) => `Double-blind review: “${m[0]}” tells reviewers who wrote it`);
    find(/(?:github|gitlab)\.com\/[\w.-]+(?:\/[\w.-]+)?/gi, (m) => `Double-blind review: this link may name an author: ${m[0]}`);
  }
  return issues;
}
