import assert from "node:assert/strict";
import { test } from "node:test";
import { locate } from "./locate.ts";

const at = (text: string, line: number, word: string, before = "", after = "") => {
  const r = locate(text, line, { word, before, after });
  return r && [text.slice(r.from, r.to), r.from];
};

test("the words around it pick the right match", () => {
  const text = "% the cat\nHere the cat sat, then \\emph{the} cat ran, and the cat slept.";
  assert.deepEqual(at(text, 2, "cat", "Here the", "sat, then"), ["cat", text.indexOf("cat sat")]);
  assert.deepEqual(at(text, 2, "cat", "sat, then the", "ran, and"), ["cat", text.indexOf("cat ran")]);
  assert.deepEqual(at(text, 2, "cat", "ran, and the", "slept."), ["cat", text.indexOf("cat slept")]);
});

test("ligatures, Arabic shapes and words split between lines", () => {
  assert.deepEqual(at("An efficient way", 1, "eﬃcient"), ["efficient", 3]);
  assert.deepEqual(at("An efficient way", 1, "effi", "An", "cient way"), ["efficient", 3]);
  assert.deepEqual(at("هذا سلام", 1, "ﺳﻼﻡ"), ["سلام", 4]);
});

test("nearby lines, but not commands, comments or far away", () => {
  assert.deepEqual(at("\\caption{A long\ncaption here}", 2, "long"), ["long", 11]);
  assert.equal(at("\\textbf{x} % word", 1, "textbf"), null);
  assert.equal(at("\\textbf{x} % word", 1, "word"), null);
  assert.equal(at("word" + "\n".repeat(60) + "x", 61, "word"), null);
  assert.equal(at("See \\ref{a}", 1, "12"), null);
  assert.equal(at("text", 1, " "), null);
});
