import assert from "node:assert";
import { isInside, magicRoot, resolveFrom } from "./paths.ts";

assert.equal(resolveFrom("/p/chapters/one.tex", "../main.tex"), "/p/main.tex");
assert.equal(resolveFrom("/p/one.tex", "./sub/x.tex"), "/p/sub/x.tex");
assert.equal(resolveFrom("/Open Source/فصل/a.tex", "../رئيسي #1.tex"), "/Open Source/رئيسي #1.tex");
assert.equal(resolveFrom("/p/a.tex", "/abs/main.tex"), "/abs/main.tex");

assert.equal(magicRoot("/p/ch/one.tex", "% !TEX root = ../main.tex\nText"), "/p/main.tex");
assert.equal(magicRoot("/p/ch/one.tex", "%!TeX root=../main.tex  \n"), "/p/main.tex");
assert.equal(magicRoot("/p/one.tex", "\\documentclass{article}"), null);
assert.ok(isInside("/p/ch/one.tex", "/p"));
assert.ok(!isInside("/paper/one.tex", "/p"));
console.log("paths ok");
