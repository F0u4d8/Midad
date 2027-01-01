//! Native menu bar. The menu owns every app shortcut: items send their id to the
//! frontend as a `menu` event (the editor doesn't bind these keys, so nothing fires twice).

use crate::plugins::Command;
use tauri::{
    menu::{AboutMetadata, MenuBuilder, MenuItem, MenuItemBuilder, Submenu, SubmenuBuilder},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_opener::OpenerExt;

const GITHUB: &str = "https://github.com/F0u4d8/Midad";
const PLUGIN_DOCS: &str = "https://github.com/F0u4d8/Midad/blob/main/docs/plugins.md";

/// Windows calls some things differently (workbench.ts does the same for the command palette).
fn local(text: &str) -> String {
    if cfg!(windows) { text.replace("Finder", "File Explorer") } else { text.into() }
}

/// A malformed shortcut (e.g. from a plugin) drops the shortcut, never the item or the app.
fn item(app: &AppHandle, id: &str, text: &str, key: Option<&str>) -> tauri::Result<MenuItem<tauri::Wry>> {
    let text = &local(text);
    if let Some(k) = key {
        if let Ok(i) = MenuItemBuilder::with_id(id, text).accelerator(k).build(app) {
            return Ok(i);
        }
    }
    MenuItemBuilder::with_id(id, text).build(app)
}

pub fn build(app: &AppHandle, plugins: &[Command]) -> tauri::Result<()> {
    let i = |id: &str, text: &str, key: Option<&str>| item(app, id, text, key);

    let about = AboutMetadata {
        name: Some("Midad".into()),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        comments: Some("A light, fast LaTeX editor".into()),
        copyright: Some("MIT License".into()),
        ..Default::default()
    };
    let mut app_menu = SubmenuBuilder::new(app, "Midad")
        .about(Some(about))
        .separator()
        .item(&i("settings", "Settings…", Some("CmdOrCtrl+,"))?)
        .separator();
    if cfg!(target_os = "macos") {
        app_menu = app_menu.services().separator().hide().hide_others().show_all().separator();
    }
    let app_menu = app_menu
        // Not the predefined Quit: that one ends the app without asking about unsaved text.
        .item(&i("quit", "Quit Midad", Some("CmdOrCtrl+Q"))?)
        .build()?;

    let templates = SubmenuBuilder::new(app, "New from Template")
        .item(&i("template-article", "Article", None)?)
        .item(&i("template-ieee", "IEEE Conference Paper", None)?)
        .item(&i("template-lncs", "Springer LNCS Paper", None)?)
        .item(&i("template-elsevier", "Elsevier Journal Article", None)?)
        .item(&i("template-thesis", "Thesis", None)?)
        .separator()
        .item(&i("template-arabic", "Arabic Article", None)?)
        .item(&i("template-mixed", "Arabic and English Article", None)?)
        .item(&i("template-thesis-arabic", "Arabic and French Thesis", None)?)
        .build()?;
    let recent = Submenu::with_id(app, "recent", "Open Recent", true)?; // filled by set_recent
    let file = SubmenuBuilder::new(app, "File")
        .item(&i("new", "New", Some("CmdOrCtrl+N"))?)
        .item(&templates)
        .item(&i("open", "Open…", Some("CmdOrCtrl+O"))?)
        .item(&i("open-folder", "Open Folder…", Some("CmdOrCtrl+Shift+O"))?)
        .item(&recent)
        .separator()
        .item(&i("save", "Save", Some("CmdOrCtrl+S"))?)
        .item(&i("save-as", "Save As…", Some("CmdOrCtrl+Shift+S"))?)
        .separator()
        .item(&i("export", "Export for Submission…", None)?)
        .separator()
        .item(&i("export-pdf", "Export as PDF…", None)?)
        .item(&i("export-word", "Export as Word…", None)?)
        .item(&i("open-pdf", "Open PDF in Default App", None)?)
        .item(&i("reveal-pdf", "Show PDF in Finder", None)?)
        .separator()
        .close_window()
        .build()?;

    let spelling = i("spelling", "Next Misspelled Word", Some("CmdOrCtrl+;"))?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&i("undo", "Undo", Some("CmdOrCtrl+Z"))?)
        .item(&i("redo", "Redo", Some("CmdOrCtrl+Shift+Z"))?)
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&i("find", "Find and Replace…", Some("CmdOrCtrl+F"))?)
        .item(&i("find-next", "Find Next", Some("CmdOrCtrl+G"))?)
        .item(&i("find-prev", "Find Previous", Some("CmdOrCtrl+Shift+G"))?)
        .item(&i("goto-line", "Go to Line…", Some("CmdOrCtrl+L"))?)
        .separator()
        .item(&i("comment", "Toggle Comment", Some("CmdOrCtrl+/"))?)
        .item(&i("add-doi", "Add Citation…", Some("CmdOrCtrl+Shift+R"))?)
        .item(&spelling)
        .separator()
        .item(&i("other-language", "Insert Arabic/English Text", Some("CmdOrCtrl+Shift+E"))?)
        .item(&i("flip-line", "Flip Line Direction", Some("CmdOrCtrl+Shift+D"))?)
        .build()?;

    let build = SubmenuBuilder::new(app, "Build")
        .item(&i("build", "Build", Some("CmdOrCtrl+B"))?)
        .item(&i("sync-pdf", "Show Cursor in PDF", Some("CmdOrCtrl+J"))?)
        .item(&i("log", "Show/Hide Build Log", Some("CmdOrCtrl+Alt+L"))?)
        .separator()
        .item(&i("problems", "Show Problems", Some("CmdOrCtrl+Shift+M"))?)
        .item(&i("next-problem", "Next Problem", Some("F8"))?)
        .separator()
        .item(&i("definition", "Go to Definition", Some("F12"))?)
        .item(&i("references", "Find References", Some("Shift+F12"))?)
        .item(&i("rename", "Rename Label…", Some("F2"))?)
        .item(&i("format", "Format Document", Some("CmdOrCtrl+Shift+F"))?)
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .item(&i("palette", "Command Palette…", Some("F1"))?)
        .item(&i("go-to-file", "Go to File…", Some("CmdOrCtrl+P"))?)
        .separator()
        .item(&i("sidebar", "Show/Hide Sidebar", Some("CmdOrCtrl+Alt+S"))?)
        .item(&i("preview", "Show/Hide PDF", Some("CmdOrCtrl+Alt+P"))?)
        .separator()
        .item(&i("find-pdf", "Find in PDF…", Some("CmdOrCtrl+Alt+F"))?)
        .item(&i("zoom-in", "Zoom In PDF", Some("CmdOrCtrl+="))?)
        .item(&i("zoom-out", "Zoom Out PDF", Some("CmdOrCtrl+-"))?)
        .item(&i("zoom-fit", "Fit PDF to Width", Some("CmdOrCtrl+0"))?)
        .separator()
        .fullscreen()
        .build()?;

    let changes = i("changes", "Show Changes for Reviewers…", None)?;
    let review = SubmenuBuilder::new(app, "Review")
        .item(&i("note", "Add Note…", Some("CmdOrCtrl+Alt+M"))?)
        .separator()
        .item(&i("check", "Check Paper", None)?)
        .item(&i("check-refs", "Check References Online", None)?)
        .item(&i("limits", "Journal Limits…", None)?)
        .separator()
        .item(&i("respond", "Respond to Reviewers…", None)?)
        .item(&i("quote", "Quote in Response…", None)?)
        .item(&changes)
        .build()?;

    let github = SubmenuBuilder::new(app, "GitHub")
        .item(&i("github-sync", "Sync", Some("CmdOrCtrl+Shift+P"))?)
        .separator()
        .item(&i("github-publish", "Publish to GitHub…", None)?)
        .item(&i("github-invite", "Invite a Collaborator…", None)?)
        .item(&i("github-view", "View on GitHub", None)?)
        .separator()
        .item(&i("github-clone", "Open from GitHub…", None)?)
        .item(&i("github-account", "GitHub Account…", None)?)
        .build()?;

    let mut plugin_menu = SubmenuBuilder::new(app, "Plugins");
    for c in plugins {
        plugin_menu = plugin_menu.item(&i(&format!("plugin:{}", c.name), &c.name, c.key.as_deref())?);
    }
    if plugins.is_empty() {
        plugin_menu = plugin_menu.item(&MenuItemBuilder::new("No plugin commands").enabled(false).build(app)?);
    }
    let plugin_menu = plugin_menu
        .separator()
        .item(&i("help-plugins", "Writing Plugins…", None)?)
        .build()?;

    if cfg!(windows) { // see mac.rs and changes.rs
        edit.remove(&spelling)?;
        review.remove(&changes)?;
    }

    let mut window = SubmenuBuilder::new(app, "Window").minimize().maximize();
    if cfg!(target_os = "macos") {
        window = window.separator().bring_all_to_front();
    }
    let window = window.build()?;

    let help = SubmenuBuilder::new(app, "Help")
        .item(&i("help-github", "Midad on GitHub", None)?)
        .item(&i("help-plugins", "Writing Plugins…", None)?)
        .separator()
        .item(&i("help-licences", "Open-Source Licences", None)?)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &file, &edit, &build, &review, &view, &github, &plugin_menu, &window, &help])
        .build()?;
    app.set_menu(menu)?;
    app.manage(Recent(recent));
    Ok(())
}

pub struct Recent(Submenu<tauri::Wry>);

/// File → Open Recent, newest first.
#[tauri::command]
pub fn set_recent(paths: Vec<String>, app: AppHandle, recent: tauri::State<'_, Recent>) -> Result<(), String> {
    let fill = || -> tauri::Result<()> {
        while recent.0.remove_at(0)?.is_some() {}
        for p in &paths {
            let name = p.rsplit('/').next().unwrap_or(p);
            let folder = p.strip_suffix(name).unwrap_or("").trim_end_matches('/').rsplit('/').next().unwrap_or("");
            recent.0.append(&item(&app, &format!("recent:{p}"), &format!("{name} — {folder}").replace('&', "&&"), None)?)?;
        }
        recent.0.append(&item(&app, "clear-recent", "Clear Menu", None)?)
    };
    fill().map_err(|e| e.to_string())
}

/// A shortcut pressed in the page (main.ts): on Windows, the menu never sees those.
#[tauri::command]
pub fn menu_key(id: String, app: AppHandle) {
    on_event(&app, &id);
}

pub fn on_event(app: &AppHandle, id: &str) {
    match id {
        "quit" => match app.get_webview_window("main") {
            Some(w) => drop(w.close()), // the frontend saves or asks first (onCloseRequested)
            None => app.exit(0),
        },
        "help-github" => drop(app.opener().open_url(GITHUB, None::<&str>)),
        "help-plugins" => drop(app.opener().open_url(PLUGIN_DOCS, None::<&str>)),
        "help-licences" => {
            if let Ok(f) = app.path().resolve("THIRD-PARTY-NOTICES.txt", tauri::path::BaseDirectory::Resource) {
                let _ = app.opener().open_path(f.to_string_lossy(), None::<&str>);
            }
        }
        _ => {
            if let Some(name) = id.strip_prefix("plugin:") {
                let _ = app.emit("plugin:command", name);
            } else if let Some(path) = id.strip_prefix("recent:") {
                let _ = app.emit("recent", path);
            } else {
                let _ = app.emit("menu", id);
            }
        }
    }
}

/// File → Open PDF / Show PDF in Finder.
#[tauri::command]
pub fn show_pdf(path: String, reveal: bool, app: AppHandle) -> Result<(), String> {
    if reveal {
        app.opener().reveal_item_in_dir(crate::sys::native(&path))
    } else {
        app.opener().open_path(crate::sys::native(&path).to_string_lossy(), None::<&str>)
    }
    .map_err(|e| e.to_string())
}
