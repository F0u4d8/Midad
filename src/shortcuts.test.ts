import assert from "node:assert";
import { isBrowserKey, isShortcut } from "./shortcuts.ts";

const press = (key: string, keyCode: number, code: string, mods = "") =>
  ({ key, keyCode, code, ctrlKey: mods.includes("c"), shiftKey: mods.includes("s"), altKey: mods.includes("a") });

assert(isShortcut(press("b", 66, "KeyB", "c"), "CmdOrCtrl+B"));
assert(isShortcut(press("لا", 66, "KeyB", "c"), "CmdOrCtrl+B")); // Arabic keyboard
assert(!isShortcut(press("B", 66, "KeyB", "cs"), "CmdOrCtrl+B"));
assert(isShortcut(press("B", 66, "KeyB", "cs"), "CmdOrCtrl+Shift+B"));
assert(isShortcut(press("s", 83, "KeyS", "ca"), "CmdOrCtrl+Alt+S"));
assert(!isShortcut(press("s", 83, "KeyS", "c"), "CmdOrCtrl+Alt+S"));
assert(isShortcut(press("F12", 123, "F12", "s"), "Shift+F12") && !isShortcut(press("F12", 123, "F12"), "Shift+F12"));
assert(isShortcut(press("/", 191, "Slash", "c"), "CmdOrCtrl+/"));
assert(isShortcut(press("/", 191, "Period", "cs"), "CmdOrCtrl+/")); // French keyboard
assert(isShortcut(press("ظ", 191, "Slash", "c"), "CmdOrCtrl+/"));
assert(!isShortcut(press("b", 66, "KeyB"), "CmdOrCtrl+B"));
assert(isBrowserKey(press("F5", 116, "F5")) && isBrowserKey(press("r", 82, "KeyR", "c")) && !isBrowserKey(press("c", 67, "KeyC", "c")));
console.log("shortcuts ok");
