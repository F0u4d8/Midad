export type Pos = { line: number; character: number };
export type TextEdit = { range: { start: Pos; end: Pos }; newText: string };

/** LSP edits as offsets into `text`, in document order. */
export function toChanges(text: string, edits: TextEdit[]) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const at = (p: Pos) => Math.min((starts[p.line] ?? text.length) + p.character, text.length);
  return edits
    .map((e) => ({ from: at(e.range.start), to: at(e.range.end), insert: e.newText }))
    .sort((a, b) => a.from - b.from);
}

/** Replace `old` at every edit. Null if some edit doesn't sit on `old` (the server saw another version of the file). */
export function applyRename(text: string, edits: TextEdit[], old: string): string | null {
  let out = "", pos = 0;
  for (const { from, to, insert } of toChanges(text, edits)) {
    if (text.slice(from, to) !== old) return null;
    out += text.slice(pos, from) + insert;
    pos = to;
  }
  return out + text.slice(pos);
}
