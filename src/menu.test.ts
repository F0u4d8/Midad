import assert from "node:assert";
import fs from "node:fs";
import { test } from "node:test";

test("menu shortcuts reach Midad", () => {
  const rust = fs.readFileSync(new URL("../src-tauri/src/menu.rs", import.meta.url), "utf8");
  const dir = new URL("../plugins/", import.meta.url);
  const lua = fs.readdirSync(dir).filter((f) => f.endsWith(".lua")).map((f) => fs.readFileSync(new URL(f, dir), "utf8")).join("\n");
  const keys = [...rust.matchAll(/Some\("([^"]+)"\)/g), ...lua.matchAll(/key = "([^"]+)"/g)].map((m) => m[1]);
  assert(keys.length > 20);
  assert.equal(new Set(keys).size, keys.length, "used twice");
  // Without Cmd, macOS types a character (⇧⌥F is "Ï") instead of running the menu item.
  assert.deepEqual(keys.filter((k) => !/^CmdOrCtrl\+|^(Shift\+)?F\d+$/.test(k)), []);
  assert(!keys.includes("CmdOrCtrl+Shift+L"), "taken by Safari's Search With Google service");
});
