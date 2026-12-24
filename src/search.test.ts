import assert from "node:assert";
import { fromCrossref, fromOpenAlex, fromZotero, merge } from "./search.ts";

const a = fromOpenAlex(JSON.stringify({ results: [
  { doi: "https://doi.org/10.48550/arxiv.1", display_name: "Attention", publication_year: 2017, authorships: ["A B", "C D", "E F", "G H"].map((n) => ({ author: { display_name: n } })), primary_location: { source: { display_name: "arXiv" } } },
  { doi: null, display_name: "No DOI" },
  { doi: "https://doi.org/10.1/x", display_name: "X", publication_year: null, authorships: [], primary_location: null },
] }));
assert.deepEqual(a, [
  { doi: "10.48550/arxiv.1", title: "Attention", detail: "A B, C D, E F et al. · 2017 · arXiv" },
  { doi: "10.1/x", title: "X", detail: "" },
]);
const b = fromCrossref(JSON.stringify({ message: { items: [
  { DOI: "10.1/X", title: ["X"] },
  { DOI: "10.7/y.1/fig-10", title: ["Figure 10"] },
  { DOI: "10.2/z", title: ["Cats &amp;\n <i>Dogs</i>"], author: [{ given: "Jane", family: "Doe" }, { name: "WHO" }], issued: { "date-parts": [[2020, 1]] }, "container-title": ["J"] },
] } }));
assert.deepEqual(b[1], { doi: "10.2/z", title: "Cats & Dogs", detail: "Jane Doe, WHO · 2020 · J" });
assert.deepEqual(merge(a, b).map((p) => p.doi), ["10.48550/arxiv.1", "10.1/X", "10.2/z"]);
const z = fromZotero(JSON.stringify([
  { meta: { parsedDate: "2019-05" }, data: { title: "أثر", creators: [{ firstName: "محمد", lastName: "بن علي" }] }, bibtex: "\n@book{x,}" },
  { meta: {}, data: { title: "X", DOI: "10.1/x" }, bibtex: "@misc{y,}" },
  { meta: {}, data: { title: "A note" }, bibtex: "\n" },
]));
assert.deepEqual(z.map((p) => p.detail), ["محمد بن علي · 2019 · In your Zotero library", "In your Zotero library"]);
assert.deepEqual(merge(a, b, z).map((p) => p.doi), ["", "10.1/x", "10.48550/arxiv.1", "10.2/z"]);
console.log("search ok");
