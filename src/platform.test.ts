import assert from "node:assert";
import { local } from "./platform.ts";

assert.equal(local("Find in PDF (⌘⌥F), Problems (⇧⌘M)", true), "Find in PDF (Ctrl+Alt+F), Problems (Ctrl+Shift+M)");
assert.equal(local("Move “a.tex” to the Trash?", true), "Move “a.tex” to the Recycle Bin?");
assert.equal(local("Show in Finder (⌘B)", false), "Show in Finder (⌘B)");
console.log("platform ok");
