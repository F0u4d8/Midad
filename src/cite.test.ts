import assert from "node:assert";
import { addEntry, bibFiles, cleanDoi } from "./cite.ts";

assert.equal(cleanDoi(" https://doi.org/10.1145/3442188.3445922 "), "10.1145/3442188.3445922");
assert.equal(cleanDoi("doi:10.1000/a%3Cb"), "10.1000/a<b");
assert.equal(cleanDoi("10.48550/arXiv.1706.03762"), "10.48550/arXiv.1706.03762");
assert.equal(cleanDoi("attention is all you need"), null);

assert.deepEqual(bibFiles("/p/main.tex", "% \\bibliography{no}\n\\bibliography{refs, ../b.bib}\\addbibresource{x.bib}"), ["/p/refs.bib", "/b.bib", "/p/x.bib"]);

// Shapes as sent by Crossref and DataCite.
const crossref = " @article{Doe_2021, title={Cats &amp; <i>Dogs</i>, a 5% study}, url={http://dx.doi.org/10.1/a&b}, DOI={10.1/A}, author={Doe, Jane and Roe, R.}, year={2021}, month=Mar }\n";
const one = addEntry("", crossref, "10.1/a");
assert.equal(one.text, `@article{Doe_2021,
  title = {Cats \\& Dogs, a 5\\% study},
  url = {http://dx.doi.org/10.1/a&b},
  doi = {10.1/A},
  author = {Doe, Jane and Roe, R.},
  year = {2021},
  month = Mar
}
`);
assert.deepEqual(addEntry(one.text, crossref, "10.1/a"), { text: one.text, key: "Doe_2021", added: false });
assert.equal(addEntry(one.text, crossref.replace("10.1/A", "10.1/B"), "10.1/b").key, "Doe_2021-2");
assert.equal(addEntry("", "@misc{https://doi.org/10.48550/x,\n  author = {Vaswani, A},\n  year = {2017}\n}", "10.48550/x").key, "Vaswani2017");
assert.throws(() => addEntry("", "<html>", "10.1/x"));
console.log("cite ok");
