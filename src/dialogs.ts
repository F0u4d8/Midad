import { Menu } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";

/** Ask for one line of text; null if cancelled. (WKWebView has no window.prompt.) */
export function ask(title: string, label: string, value = "", ok = "OK"): Promise<string | null> {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `<form method="dialog"><h3></h3><label><span></span><input name="text" autocomplete="off" spellcheck="false" dir="auto"></label>
    <footer><button value="ok"></button><button value="" formnovalidate>Cancel</button></footer></form>`;
  dialog.querySelector("h3")!.textContent = title;
  dialog.querySelector("span")!.textContent = label;
  dialog.querySelector("button")!.textContent = ok;
  const input = dialog.querySelector("input")!;
  input.value = value;
  input.required = true;
  document.body.append(dialog);
  dialog.showModal();
  input.setSelectionRange(0, value.replace(/\.\w+$/, "").length); // keep the extension when typing over
  return new Promise((done) =>
    dialog.addEventListener("close", () => {
      dialog.remove();
      done(dialog.returnValue === "ok" ? input.value.trim() || null : null);
    }));
}

export type Item = { text: string; action: () => unknown; enabled?: boolean };

/** Native context menu, at the mouse unless `at` is given. */
export async function contextMenu(items: Item[], at?: { x: number; y: number }) {
  const menu = await Menu.new({ items: items.map((i) => ({ text: i.text.replace(/&/g, "&&"), enabled: i.enabled, action: () => void i.action() })) });
  await menu.popup(at && new LogicalPosition(at.x, at.y));
}

/** Choose one of a list; its index, or null if cancelled. */
export function pick(title: string, items: { text: string; detail?: string }[], cancel = "Cancel"): Promise<number | null> {
  const dialog = document.createElement("dialog");
  dialog.className = "pick";
  dialog.innerHTML = `<form method="dialog"><h3></h3><div></div><footer><button value=""></button></footer></form>`;
  dialog.querySelector("h3")!.textContent = title;
  dialog.querySelector("footer button")!.textContent = cancel;
  dialog.querySelector("div")!.append(...items.map(({ text, detail }, i) => {
    const b = document.createElement("button");
    b.value = String(i);
    b.dir = "auto";
    b.textContent = text;
    if (detail) b.append(Object.assign(document.createElement("small"), { textContent: detail }));
    return b;
  }));
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((done) =>
    dialog.addEventListener("close", () => {
      dialog.remove();
      done(dialog.returnValue ? Number(dialog.returnValue) : null);
    }));
}
