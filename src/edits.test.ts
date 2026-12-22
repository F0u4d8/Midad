// Run: node src/edits.test.ts
import assert from "node:assert";
import { applyRename } from "./edits.ts";

const at = (line: number, a: number, b: number) => ({ range: { start: { line, character: a }, end: { line, character: b } }, newText: "sec:start" });
const text = "نص \\ref{sec:a}\r\nx \\ref{sec:a} \\ref{sec:a}\r\n";
assert.equal(
  applyRename(text, [at(1, 19, 24), at(0, 8, 13), at(1, 7, 12)], "sec:a"),
  "نص \\ref{sec:start}\r\nx \\ref{sec:start} \\ref{sec:start}\r\n",
);
assert.equal(applyRename(text, [at(0, 7, 12)], "sec:a"), null); // stale position: refuse
console.log("edits ok");
