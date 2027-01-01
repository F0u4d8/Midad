type Press = Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "key" | "keyCode" | "code">;

const CODES: Record<string, string> = { Slash: "/", Comma: ",", Semicolon: ";", Equal: "=", Minus: "-" };

/** Is this the key press a menu shortcut ("CmdOrCtrl+Shift+P") means on Windows? */
export function isShortcut(e: Press, shortcut: string): boolean {
  const parts = shortcut.toLowerCase().split("+");
  const key = parts.pop()!;
  const has = (...names: string[]) => names.some((n) => parts.includes(n));
  if (e.ctrlKey !== has("cmdorctrl", "commandorcontrol", "ctrl", "control") || e.altKey !== has("alt", "option")) return false;
  // Letters by keyCode, which is the same on an Arabic keyboard.
  if (/^[a-z0-9]$/.test(key)) return e.shiftKey === has("shift") && String.fromCharCode(e.keyCode).toLowerCase() === key;
  if (/^f\d+$/.test(key)) return e.shiftKey === has("shift") && e.key.toLowerCase() === key;
  return (/^[!-~]$/.test(e.key) ? e.key : CODES[e.code]) === key; // some keyboards need Shift for "/"
}

/** What WebView2 would do as a browser: reload the whole app, print, search, show the source... */
export const isBrowserKey = (e: Press) => /^F(3|5|7)$/.test(e.key) || (e.ctrlKey && !e.altKey && "RPUJHFG".includes(String.fromCharCode(e.keyCode)));
