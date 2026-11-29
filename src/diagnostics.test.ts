import assert from "node:assert";
import { isFile, parseLog } from "./diagnostics.ts";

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
console.log("diagnostics ok");
