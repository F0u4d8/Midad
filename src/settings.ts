export type Settings = {
  fontSize: number;
  autosave: boolean;
  reopen: boolean;
  equations: boolean; // preview the formula being typed
  name: string; // signs notes
  spell: string[]; // languages: "en", "fr", "ar"
  texlive: boolean;
  trusted: string[]; // projects that may run programs while building
};

const DEFAULTS: Settings = { fontSize: 14, autosave: true, reopen: true, equations: true, name: "", spell: ["en", "fr", "ar"], texlive: false, trusted: [] };

/** JSON kept in localStorage; `fallback` if missing or damaged. */
export function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key)!) ?? fallback;
  } catch {
    return fallback;
  }
}
export const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

export const settings: Settings = { ...DEFAULTS, ...stored<Partial<Settings>>("settings", {}) };

const dialog = document.querySelector<HTMLDialogElement>("#settings")!;
const form = dialog.querySelector("form")!;
const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;

/** ⌘,: changes apply at once. `project` is the folder the "trusted" box is about. */
export function openSettings(project: string | null, hasTexlive: boolean, changed: () => void) {
  field("fontSize").value = String(settings.fontSize);
  field("autosave").checked = settings.autosave;
  field("reopen").checked = settings.reopen;
  field("equations").checked = settings.equations;
  field("name").value = settings.name;
  field("texlive").checked = settings.texlive;
  field("texlive").disabled = !hasTexlive && !settings.texlive;
  for (const l of ["en", "fr", "ar"]) field(`spell-${l}`).checked = settings.spell.includes(l);
  form.querySelector<HTMLElement>("#no-texlive")!.hidden = hasTexlive;
  const showTrust = () => {
    field("trusted").checked = !!project && settings.trusted.includes(project);
    field("trusted").disabled = !project || !settings.texlive;
  };
  showTrust();
  form.oninput = () => {
    const size = Number(field("fontSize").value);
    if (size >= 8 && size <= 40) settings.fontSize = size;
    settings.autosave = field("autosave").checked;
    settings.reopen = field("reopen").checked;
    settings.equations = field("equations").checked;
    settings.name = field("name").value.trim();
    settings.texlive = field("texlive").checked;
    settings.spell = ["en", "fr", "ar"].filter((l) => field(`spell-${l}`).checked);
    if (project && settings.texlive) {
      settings.trusted = settings.trusted.filter((p) => p !== project).concat(field("trusted").checked ? [project] : []);
    }
    showTrust();
    store("settings", settings);
    changed();
  };
  if (!dialog.open) dialog.showModal();
}
