// Notes for co-authors, kept in the LaTeX as comment lines: they never show in the PDF, need no
// extra file, and travel with the paper (GitHub, email, Overleaf).

import { blankVerbatim } from "./check.ts";

export type Note = { who: string; date: string; text: string; line: number };

const NOTE = /^[ \t]*%% NOTE \(([^,()]*), (\d{4}-\d\d-\d\d)\): ?(.*)$/;

export const isNote = (line: string) => NOTE.test(line);
export const noteLine = (who: string, date: string, text: string) =>
  `%% NOTE (${who.replace(/[,()\s]+/g, " ").trim()}, ${date}): ${text.replace(/\s+/g, " ").trim()}`;

export const notesIn = (tex: string): Note[] =>
  tex.split("\n").flatMap((l, i) => {
    const m = l.match(NOTE);
    return m ? [{ who: m[1], date: m[2], text: m[3], line: i + 1 }] : [];
  });

/** Would a comment line at `pos` be printed, because it is inside verbatim text? */
export function inVerbatim(tex: string, pos: number): boolean {
  const mark = "\u0001";
  return !blankVerbatim(tex.slice(0, pos) + mark + tex.slice(pos)).includes(mark);
}
