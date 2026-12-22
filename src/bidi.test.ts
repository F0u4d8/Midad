// Run: node src/bidi.test.ts
import assert from "node:assert";
import { lineDir, ltrSpans } from "./bidi.ts";

assert.equal(lineDir("نص عربي مع $E = mc^2$"), "rtl");
assert.equal(lineDir("  123 — مرحبا English"), "rtl"); // digits/punctuation are not strong
assert.equal(lineDir("\\section{مقدمة}"), "ltr");      // first strong letter is the "s" of \section
assert.equal(lineDir("Hello مرحبا"), "ltr");
assert.equal(lineDir("שלום"), "rtl");
assert.equal(lineDir(""), "ltr");

const spans = (t: string) => ltrSpans(t).map(([a, b]) => t.slice(a, b));
assert.deepEqual(spans("نص $E = mc^2$ ثم \\textenglish{LaTeX} نص"), ["$E = mc^2$", "\\textenglish{LaTeX}"]);
assert.deepEqual(spans("نص \\textbf{مهم} و \\href[x]{url}{رابط}"), ["\\textbf", "\\href[x]{url}"]);
assert.deepEqual(spans("ثمن \\$5 و 50\\% نص"), ["\\$", "\\%"]); // escaped $ opens no math
console.log("bidi ok");
