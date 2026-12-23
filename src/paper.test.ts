import assert from "node:assert";
import { doisOf, guessTitle, isAbout } from "./paper.ts";

const page = { title: "", doi: "", lines: [
  { text: "NATURE", size: 30 },
  { text: "Eﬃcient cats: a", size: 18 }, { text: "long study", size: 18 },
  { text: "https://doi.org/10.1234/ab(12)3. See (doi:10.5/x) and (10.9999/cited).", size: 9 },
  { text: "arXiv:1706.03762v7 [cs.CL]", size: 20 },
] };
assert.deepEqual(doisOf(page), ["10.1234/ab(12)3", "10.9999/cited", "10.48550/arXiv.1706.03762"]);
assert.deepEqual(doisOf({ ...page, doi: "10.1/x", lines: [] }), []);
assert.deepEqual(doisOf({ ...page, doi: "10.1111/x", lines: [] }), ["10.1111/x"]);
assert(isAbout("@article{a, booktitle={No}, title = {{Efficient} {Cats}: A <i>Long</i> Study}, year=2020}", page));
assert(!isAbout("@article{a, title={Another paper}}", page));
assert(!isAbout("@article{a, title={cats}}", page)); // too short to be sure
assert(!isAbout("@article{a, title={A cited paper}}", { ...page, lines: [{ text: "x".repeat(2000) + "a cited paper", size: 9 }] }));
assert.equal(guessTitle({ ...page, lines: page.lines.slice(0, 4) }), "Eﬃcient cats: a long study");
assert.equal(guessTitle({ ...page, title: "Microsoft Word - final.docx", lines: [] }), "");
assert.equal(guessTitle({ ...page, title: "A real title of it" }), "A real title of it");
console.log("paper ok");
