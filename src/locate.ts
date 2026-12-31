// Finds the word double-clicked in the PDF in the LaTeX source. SyncTeX only knows the line, and a line
// is often a whole paragraph, so the words around it decide between several matches.

/** A word in the PDF with the text before and after it. */
export type Clicked = { word: string; before: string; after: string };

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const NEAR = 6; // words compared on each side
const ABOVE = 40, BELOW = 5; // lines searched: SyncTeX gives the last line of a caption or footnote

// PDF text has ligatures and Arabic letter shapes: "ﬁ" is "fi".
const plain = (s: string) => s.normalize("NFKC").toLowerCase();
const wordsOf = (s: string) => plain(s).match(WORD) ?? [];

/** Where `clicked` is in `text`, near the 1-based `line`; null if it isn't written there (say, a number TeX made). */
export function locate(text: string, line: number, clicked: Clicked): { from: number; to: number } | null {
  const [word] = wordsOf(clicked.word);
  if (!word) return null;
  const before = wordsOf(clicked.before).slice(-NEAR), after = wordsOf(clicked.after).slice(0, NEAR);

  const lines = text.split("\n");
  const first = Math.max(0, line - 1 - ABOVE);
  const start = lines.slice(0, first).reduce((n, l) => n + l.length + 1, 0);
  // Comments and command names aren't in the PDF; blank them, keeping every position.
  const source = lines.slice(first, line + BELOW).join("\n")
    .replace(/(?<!\\)%.*|\\[a-zA-Z@]+/g, (m) => " ".repeat(m.length));
  const found = [...source.matchAll(WORD)].map((m) => ({ text: plain(m[0]), from: m.index, to: m.index + m[0].length }));

  let best: { from: number; to: number } | null = null, top = -Infinity;
  found.forEach((f, i) => {
    // A word split at the end of a PDF line gives only a part of it.
    const whole = f.text === word;
    if (!whole && (word.length < 3 || !f.text.includes(word))) return;
    const near = (a: string[], b: string[]) => a.filter((w) => b.includes(w)).length;
    const left = found.slice(Math.max(0, i - NEAR), i).map((x) => x.text);
    const right = found.slice(i + 1, i + 1 + NEAR).map((x) => x.text);
    const away = Math.abs(first + source.slice(0, f.from).split("\n").length - line);
    const score = near(before, left) + near(after, right) + (whole ? 2 : 0) +
      (left[left.length - 1] === before[before.length - 1] ? 1 : 0) + (right[0] === after[0] ? 1 : 0) - away * 0.1;
    if (score > top) [best, top] = [{ from: start + f.from, to: start + f.to }, score];
  });
  return best;
}
