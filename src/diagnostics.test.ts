import assert from "node:assert";
import { explain, isFile, parseLog, undefinedKeys } from "./diagnostics.ts";

// Real Tectonic output (trimmed) for a doc with an overfull box and an error in \input{chap}.
const log = `warning: doc.tex:4: Overfull \\hbox (199.38pt too wide) detected at line 4
warning: doc.tex:4: Overfull \\hbox (199.38pt too wide) detected at line 4
error: chap:1: Undefined control sequence
error: something bad happened inside XeTeX; its output follows:
(chap
! Undefined control sequence.
l.1 Text in chapter \\alsobad

error: the XeTeX engine had an unrecoverable error`;

assert.deepEqual(parseLog(log), [
  { severity: "warning", file: "doc.tex", line: 4, message: "Overfull \\hbox (199.38pt too wide) detected at line 4" },
  { severity: "error", file: "chap", line: 1, message: "Undefined control sequence", token: "\\alsobad" },
]);

assert.ok(isFile("/Users/me/paper/chap.tex", "chap"));
assert.ok(isFile("/Users/me/paper/chapters/intro.tex", "./chapters/intro.tex"));
assert.ok(!isFile("/Users/me/paper/mychap.tex", "chap"));
assert.ok(!isFile("/Users/me/paper/doc.tex", "chap"));
// Real `tectonic --print` output (trimmed): the first pass reports \ref{ok} too, the last one doesn't.
const passes = `
LaTeX Warning: Reference \`ok' on page 1 undefined on input line 3.

Output written on passes.xdv (1 page, 736 bytes).

LaTeX Warning: Reference \`a-very-long-label-name-that-goes-well-beyond-the-usua
l-terminal-width-of-tex-output' on page 1 undefined on input line 4.

LaTeX Warning: Citation \`nokey' on page 1 undefined on input line 4.

Output written on passes.xdv (1 page, 1504 bytes).
[1]10666 bytes written`;
assert.deepEqual(undefinedKeys(passes), [
  { kind: "ref", key: "a-very-long-label-name-that-goes-well-beyond-the-usual-terminal-width-of-tex-output", line: 4 },
  { kind: "cite", key: "nokey", line: 4 },
]);

assert.match(explain("error: No such file or directory (os error 2)\n(biblatex.sty (x.sty))")!, /biber/);
assert.equal(explain(log), null);
assert.deepEqual(parseLog("This is pdfTeX\n(./main.tex\n./ch/one.tex:3: Undefined control sequence.\nl.3 a \\oops\n             b\nLatexmk: Errors\n./ch/one.tex:3: Undefined control sequence.\n"), [
  { severity: "error", file: "./ch/one.tex", line: 3, message: "Undefined control sequence.", token: "\\oops" },
]);
console.log("diagnostics ok");
