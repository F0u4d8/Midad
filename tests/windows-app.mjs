// Installs the Midad that `npm run tauri build` made and tries the real app. For CI (Windows): it changes the PC it runs on.
import assert from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { until } from "./app.mjs";

const shots = path.resolve("windows-shots");
fs.mkdirSync(shots, { recursive: true });
const powershell = (script) => execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" });

const nsis = "src-tauri/target/release/bundle/nsis";
execFileSync(path.resolve(nsis, fs.readdirSync(nsis).find((f) => f.endsWith("-setup.exe"))), ["/S"]);
const exe = path.join(process.env.LOCALAPPDATA, "Midad", "midad.exe");
assert(fs.existsSync(exe), `not installed: ${exe}`);

const dir = path.join(fs.realpathSync.native(os.tmpdir()), "my ورقة");
fs.mkdirSync(path.join(dir, "ch"), { recursive: true });
fs.writeFileSync(path.join(dir, "main.tex"), "\\documentclass{article}\n\\begin{document}\n\\section{One}\\label{sec:one}\n\\input{ch/فصل}\n\\end{document}\n");
fs.writeFileSync(path.join(dir, "ch/فصل.tex"), "% !TEX root = ../main.tex\nSee~\\ref{sec:one}. \\wrong\n");

// Lets Playwright in. A policy, because WebView2 ignores the environment variable for administrators, as on GitHub.
execFileSync("reg", ["add", "HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments", "/v", "midad.exe", "/d", "--remote-debugging-port=9222", "/f"]);
const app = spawn(exe, [dir]);
let browser;
app.stderr.on("data", (d) => console.log(`midad: ${d}`));
app.on("exit", (code) => console.log(`midad ended: ${code}`));
const screenshot = (name) => powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save('${path.join(shots, name)}')`);
let why;
await until("Midad's window", async () => {
  browser ??= await chromium.connectOverCDP("http://127.0.0.1:9222").catch((e) => void (why = e));
  return !!browser?.contexts()[0]?.pages()[0];
}, 60_000).catch((e) => {
  screenshot("start.png");
  console.log(why, powershell("Get-Process midad, msedgewebview2 -ErrorAction SilentlyContinue | Format-Table Id, ProcessName, MainWindowTitle; (Get-CimInstance Win32_Process -Filter \"Name = 'msedgewebview2.exe'\").CommandLine; netstat -ano | Select-String 9222"));
  throw e;
});
const page = browser.contexts()[0].pages()[0];
const failures = [];
/** One check; the rest still run if it fails. */
async function check(name, f) {
  try {
    await f();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
const status = () => page.textContent("#status");
/** Real key presses, which go to the window in front. Held for a moment, as by a hand: SendKeys sometimes lets go of Ctrl too early. */
const KEY = { Ctrl: 0x11, Alt: 0x12, B: 0x42, S: 0x53, F1: 0x70, F4: 0x73 };
const press = (keys) => {
  const codes = keys.split("+").map((k) => KEY[k]);
  const front = powershell(`
    Add-Type -Name Keys -Namespace Midad -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);'
    (New-Object -ComObject WScript.Shell).AppActivate(${app.pid}); Start-Sleep -Milliseconds 300
    foreach ($k in ${codes}) { [Midad.Keys]::keybd_event($k, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }
    foreach ($k in ${codes.toReversed()}) { [Midad.Keys]::keybd_event($k, 0, 2, [UIntPtr]::Zero) }`).trim();
  assert.equal(front, "True", "Windows didn't bring Midad to the front");
};
const sideHidden = () => page.$eval("#side", (e) => e.hidden);

await check("builds a paper with an Arabic folder and file name", async () => {
  await until("built", async () => /Built in|error/.test(await status()) || (await status()), 240_000);
  await until("PDF", async () => (await page.$$("#pdf .page")).length > 0);
  assert(fs.existsSync(path.join(dir, "main.pdf")));
});
await check("the error leads to its file", async () => {
  await page.click("#counts");
  await page.click("#problems button.error");
  await until("chapter open", async () => /فصل\.tex$/.test(await page.getAttribute("#crumbs", "title")) || (await page.getAttribute("#crumbs", "title")));
  assert.match(await page.getAttribute("#crumbs", "title"), /^[A-Z]:\/[^\\]*$/);
});
await check("texlab answers", async () => {
  await page.click(".cm-content");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\\ref{", { delay: 30 });
  await until("label suggested", async () => (await page.$$eval(".cm-completionLabel", (l) => l.map((x) => x.textContent))).includes("sec:one"));
  await page.keyboard.press("Escape");
});
await check("a click in the PDF leads to the text", async () => {
  await page.locator("#pdf .textLayer span").first().dblclick();
  await until("main.tex open", async () => /main\.tex$/.test(await page.getAttribute("#crumbs", "title")) || (await page.getAttribute("#crumbs", "title")));
});
await page.screenshot({ path: path.join(shots, "page.png") });
await check("a file opened from File Explorer goes to the open window", async () => {
  fs.writeFileSync(path.join(dir, "other.tex"), "other\n");
  execFileSync(exe, [path.join(dir, "other.tex")], { timeout: 20_000 }); // ends at once: Midad is running
  await until("other.tex open", async () => /other\.tex$/.test(await page.getAttribute("#crumbs", "title")) || (await page.getAttribute("#crumbs", "title")));
});
await check("menu shortcuts work, once each", async () => {
  await page.click(".cm-content");
  const before = await sideHidden();
  press("Ctrl+Alt+S");
  await until("sidebar toggled", async () => (await sideHidden()) !== before);
  await new Promise((done) => setTimeout(done, 500));
  assert.notEqual(await sideHidden(), before, "toggled twice");
  press("Ctrl+Alt+S");
  await until("sidebar back", async () => (await sideHidden()) === before);
  press("Ctrl+B");
  await until("builds", async () => /Building/.test(await status()) || (await status()), 5000);
  press("F1");
  await until("palette", () => page.$eval("#palette", (d) => d.open));
  await page.keyboard.press("Escape");
});
screenshot("screen.png");
await check("closing the window ends Midad", async () => {
  press("Alt+F4");
  await until("ended", () => app.exitCode !== null);
});
app.kill();
if (failures.length) process.exitCode = 1;
process.exit();
