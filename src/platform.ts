export const onWindows = navigator.userAgent.includes("Windows");

const KEYS: Record<string, string> = { "⌘": "Ctrl+", "⌥": "Alt+", "⇧": "Shift+" };
const NAMES: Record<string, string> = { Finder: "File Explorer", "the Trash": "the Recycle Bin", "to Trash": "to Recycle Bin", "this Mac": "this PC", "your Mac": "your PC", "MacTeX (tug.org/mactex)": "TeX Live (tug.org/texlive)" };

/** Midad's texts are written for macOS; on Windows, its shortcuts and names: "Build (⌘B)" is "Build (Ctrl+B)". */
export const local = (text: string, windows = onWindows) => !windows ? text : text
  .replace(/[⌘⌥⇧]+/g, (keys) => ["⌘", "⌥", "⇧"].filter((k) => keys.includes(k)).map((k) => KEYS[k]).join(""))
  .replace(/Finder|the Trash|to Trash|this Mac\b|your Mac\b|MacTeX \(tug\.org\/mactex\)/g, (name) => NAMES[name]);

/** Not on Windows yet: they need the Mac's spell checker, and Perl. */
export const missing = (command: string) => onWindows && (command === "spelling" || command === "changes");
