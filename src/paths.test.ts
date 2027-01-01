import assert from "node:assert";
import { fromUrl, isInside, magicRoot, resolveFrom, slashes, toUrl } from "./paths.ts";

assert.equal(resolveFrom("/p/chapters/one.tex", "../main.tex"), "/p/main.tex");
assert.equal(resolveFrom("/p/one.tex", "./sub/x.tex"), "/p/sub/x.tex");
assert.equal(resolveFrom("/Open Source/فصل/a.tex", "../رئيسي #1.tex"), "/Open Source/رئيسي #1.tex");
assert.equal(resolveFrom("/p/a.tex", "/abs/main.tex"), "/abs/main.tex");

assert.equal(magicRoot("/p/ch/one.tex", "% !TEX root = ../main.tex\nText"), "/p/main.tex");
assert.equal(magicRoot("/p/ch/one.tex", "%!TeX root=../main.tex  \n"), "/p/main.tex");
assert.equal(magicRoot("/p/one.tex", "\\documentclass{article}"), null);
assert.ok(isInside("/p/ch/one.tex", "/p"));
assert.ok(!isInside("/paper/one.tex", "/p"));

assert.equal(slashes("C:\\Users\\محمد\\a b.tex"), "C:/Users/محمد/a b.tex");
assert.equal(slashes("\\\\server\\share"), "//server/share");
assert.equal(slashes("/p/odd\\name.tex"), "/p/odd\\name.tex");
assert.equal(toUrl("C:/a b/ف.tex"), "file:///C:/a%20b/%D9%81.tex");
assert.equal(toUrl("/a b/x.tex"), "file:///a%20b/x.tex");
for (const p of ["C:/a b/ف #1.tex", "/a b/ف #1.tex", "//server/share/a.tex"]) assert.equal(fromUrl(toUrl(p)), p);
assert.equal(fromUrl("file:///c%3A/p/a.tex"), "C:/p/a.tex"); // as some language servers write it
assert.equal(resolveFrom("C:/p/ch/one.tex", "../main.tex"), "C:/p/main.tex");
assert.equal(resolveFrom("C:/p/one.tex", "D:/x.tex"), "D:/x.tex");
console.log("paths ok");
