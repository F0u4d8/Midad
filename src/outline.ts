import { resolveFrom } from "./paths.ts";

export type Heading = { level: number; title: string; file: string; line: number };

const LEVELS = ["part", "chapter", "section", "subsection", "subsubsection", "paragraph"];
const ITEM = /(?<!\\)%.*|\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}|\\(?:input|include|subfile)\s*\{([^{}]+)\}/g;

const plain = (tex: string) =>
  tex.replace(/\\label\{[^{}]*\}/g, "").replace(/\\[A-Za-z]+\*?\s*|[{}$]/g, "").replace(/\\(.)/g, "$1").replace(/[\s~]+/g, " ").trim();

/** Sections of the document `root` in reading order, following \input. `read` returns null for missing files. */
export async function outline(root: string, read: (path: string) => Promise<string | null>): Promise<Heading[]> {
  const out: Heading[] = [];
  const visit = async (file: string, open: string[]) => {
    const text = open.includes(file) ? null : await read(file); // a file including itself
    if (text === null) return;
    for (const m of text.matchAll(ITEM)) {
      if (m[1]) {
        out.push({ level: LEVELS.indexOf(m[1]), title: plain(m[2]) || "(untitled)", file, line: text.slice(0, m.index).split("\n").length });
      } else if (m[3]) {
        const name = m[3].trim();
        await visit(resolveFrom(root, /\.\w+$/.test(name) ? name : `${name}.tex`), [...open, file]); // TeX looks from the main document
      }
    }
  };
  await visit(root, []);
  const top = Math.min(...out.map((h) => h.level));
  return out.map((h) => ({ ...h, level: h.level - top }));
}
