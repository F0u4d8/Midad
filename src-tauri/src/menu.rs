//! Native menu bar. The menu owns every app shortcut: items send their id to the
//! frontend as a `menu` event (the editor doesn't bind these keys, so nothing fires twice).

use crate::plugins::Command;
use tauri::{
    menu::{AboutMetadata, MenuBuilder, MenuItem, MenuItemBuilder, SubmenuBuilder},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_opener::OpenerExt;

const GITHUB: &str = "https://github.com/F0u4d8/Midad";
const PLUGIN_DOCS: &str = "https://github.com/F0u4d8/Midad/blob/main/docs/plugins.md";

/// A malformed shortcut (e.g. from a plugin) drops the shortcut, never the item or the app.
fn item(app: &AppHandle, id: &str, text: &str, key: Option<&str>) -> tauri::Result<MenuItem<tauri::Wry>> {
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
    let app_menu = SubmenuBuilder::new(app, "Midad")
        .about(Some(about))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        // Not the predefined Quit: that one ends the app without asking about unsaved text.
        .item(&i("quit", "Quit Midad", Some("CmdOrCtrl+Q"))?)
        .build()?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&i("new", "New", Some("CmdOrCtrl+N"))?)
        .item(&i("open", "Open…", Some("CmdOrCtrl+O"))?)
        .item(&i("open-folder", "Open Folder…", Some("CmdOrCtrl+Shift+O"))?)
        .separator()
        .item(&i("save", "Save", Some("CmdOrCtrl+S"))?)
        .item(&i("save-as", "Save As…", Some("CmdOrCtrl+Shift+S"))?)
        .separator()
        .item(&i("open-pdf", "Open PDF in Default App", None)?)
        .item(&i("reveal-pdf", "Show PDF in Finder", None)?)
        .separator()
        .close_window()
        .build()?;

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
        .build()?;

    let build = SubmenuBuilder::new(app, "Build")
        .item(&i("build", "Build", Some("CmdOrCtrl+B"))?)
        .item(&i("sync-pdf", "Show Cursor in PDF", Some("CmdOrCtrl+J"))?)
        .item(&i("log", "Show/Hide Build Log", Some("CmdOrCtrl+Shift+L"))?)
        .separator()
        .item(&i("problems", "Show Problems", Some("CmdOrCtrl+Shift+M"))?)
        .item(&i("next-problem", "Next Problem", Some("F8"))?)
        .separator()
        .item(&i("definition", "Go to Definition", Some("F12"))?)
        .item(&i("references", "Find References", Some("Shift+F12"))?)
        .item(&i("rename", "Rename Label…", Some("F2"))?)
        .item(&i("format", "Format Document", Some("Shift+Alt+F"))?)
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .item(&i("sidebar", "Show/Hide Sidebar", Some("CmdOrCtrl+Alt+S"))?)
        .item(&i("preview", "Show/Hide PDF", Some("CmdOrCtrl+Alt+P"))?)
        .separator()
        .item(&i("zoom-in", "Zoom In PDF", Some("CmdOrCtrl+="))?)
        .item(&i("zoom-out", "Zoom Out PDF", Some("CmdOrCtrl+-"))?)
        .item(&i("zoom-fit", "Fit PDF to Width", Some("CmdOrCtrl+0"))?)
        .separator()
        .fullscreen()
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

    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .bring_all_to_front()
        .build()?;

    let help = SubmenuBuilder::new(app, "Help")
        .item(&i("help-github", "Midad on GitHub", None)?)
        .item(&i("help-plugins", "Writing Plugins…", None)?)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &file, &edit, &build, &view, &plugin_menu, &window, &help])
        .build()?;
    app.set_menu(menu)?;
    Ok(())
}

pub fn on_event(app: &AppHandle, id: &str) {
    match id {
        "quit" => match app.get_webview_window("main") {
            Some(w) => drop(w.close()), // the frontend saves or asks first (onCloseRequested)
            None => app.exit(0),
        },
        "help-github" => drop(app.opener().open_url(GITHUB, None::<&str>)),
        "help-plugins" => drop(app.opener().open_url(PLUGIN_DOCS, None::<&str>)),
        _ => match id.strip_prefix("plugin:") {
            Some(name) => drop(app.emit("plugin:command", name)),
            None => drop(app.emit("menu", id)),
        },
    }
}

/// File → Open PDF / Show PDF in Finder.
#[tauri::command]
pub fn show_pdf(path: String, reveal: bool, app: AppHandle) -> Result<(), String> {
    if reveal {
        app.opener().reveal_item_in_dir(&path)
    } else {
        app.opener().open_path(&path, None::<&str>)
    }
    .map_err(|e| e.to_string())
}
