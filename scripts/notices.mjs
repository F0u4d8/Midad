// Collect the licences of everything inside Midad into src-tauri/THIRD-PARTY-NOTICES.txt.
// Run after changing dependencies: npm run notices (needs cargo, and internet for two licence texts).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 1e9 });
const tools = fs.readFileSync(path.join(root, "scripts/fetch-tools.sh"), "utf8");
const version = (name) => tools.match(new RegExp(`^${name}=(.+)$`, "m"))[1];
const fetchText = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
};

const texts = new Map(); // licence text -> packages using it
const add = (name, dir, licence) => {
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|unlicense)/i.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
  const all = files.map((f) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\r/g, "").trim());
  for (const text of all.length ? all : [`(No licence file in the package. Its declared licence: ${licence})`]) {
    texts.set(text, [...(texts.get(text) ?? []), name]);
  }
};

const tauri = path.join(root, "src-tauri");
for (const target of ["aarch64-apple-darwin", "x86_64-pc-windows-msvc"]) {
  const used = new Set(run("cargo", ["tree", "--locked", "--target", target, "-e", "normal", "--prefix", "none", "-f", "{p}"], tauri)
    .split("\n").map((l) => l.split(" ").slice(0, 2).join(" ")));
  for (const p of JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target], tauri)).packages) {
    if (p.source && used.has(`${p.name} v${p.version}`)) add(`${p.name} ${p.version}`, path.dirname(p.manifest_path), p.license);
  }
}
for (const dir of run("npm", ["ls", "--omit=dev", "--all", "--parseable"]).trim().split("\n").slice(1)) {
  const p = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  add(`${p.name} ${p.version}`, dir, p.license);
}

const [tectonic, texlab] = [version("TECTONIC"), version("TEXLAB")];
const line = "=".repeat(78);
const out = `Midad is free software under the MIT License: https://github.com/F0u4d8/Midad
This file lists the work of others that is included in Midad.

${line}
texlab ${texlab}, the LaTeX language server. A separate, unmodified program.
GNU General Public License, version 3 (full text below).
Its complete source code: https://github.com/latex-lsp/texlab/tree/v${texlab}
${line}

${(await fetchText(`https://raw.githubusercontent.com/latex-lsp/texlab/v${texlab}/LICENSE`)).trim()}

${line}
Tectonic ${tectonic}, the TeX engine. A separate, unmodified program.
Its source code, with the licences of the parts it is built from:
https://github.com/tectonic-typesetting/tectonic/tree/tectonic%40${tectonic}
${line}

${(await fetchText(`https://raw.githubusercontent.com/tectonic-typesetting/tectonic/tectonic%40${tectonic}/LICENSE`)).trim()}

${line}
Citation styles (ieee.csl, apa.csl, nature.csl) by the Citation Style Language project.
Creative Commons Attribution-ShareAlike 3.0: https://creativecommons.org/licenses/by-sa/3.0/
Source, with the authors of each style: https://github.com/citation-style-language/styles
For papers that number their references alphabetically, Midad adds a sort order to ieee.csl.
${line}

${line}
llncs.cls, the document class for Springer's Lecture Notes in Computer Science.
Springer, unmodified. Creative Commons Attribution 4.0: https://creativecommons.org/licenses/by/4.0/
${line}

${[...texts].sort((a, b) => a[1][0].localeCompare(b[1][0])).map(([text, names]) => `${line}\n${[...new Set(names)].join(", ")}\n${line}\n\n${text}\n`).join("\n")}`;
fs.writeFileSync(path.join(tauri, "THIRD-PARTY-NOTICES.txt"), out);
console.log(`${texts.size} licence texts, ${Math.round(out.length / 1024)} KB; without a file: ${[...texts].filter(([t]) => t.startsWith("(No")).flatMap((t) => t[1]).length}`);
