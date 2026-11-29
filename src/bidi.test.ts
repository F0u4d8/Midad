// Run: node src/bidi.test.ts
import assert from "node:assert";
import { lineDir } from "./bidi.ts";

assert.equal(lineDir("نص عربي مع $E = mc^2$"), "rtl");
assert.equal(lineDir("  123 — مرحبا English"), "rtl"); // digits/punctuation are not strong
assert.equal(lineDir("\\section{مقدمة}"), "ltr");      // first strong letter is the "s" of \section
assert.equal(lineDir("Hello مرحبا"), "ltr");
assert.equal(lineDir("שלום"), "rtl");
assert.equal(lineDir(""), "ltr");
console.log("bidi ok");
