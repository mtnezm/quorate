//! Tray icon and "close to tray".
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::atomic::{AtomicBool, Ordering}};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, Window, WindowEvent,
};

#[derive(Serialize, Deserialize)]
struct Settings {
    close_to_tray: bool,
}

struct Tray {
    file: PathBuf,
    close_to_tray: AtomicBool,
}

pub fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Without a tray host the icon is invisible, and hiding would strand the window.
#[cfg(target_os = "linux")]
fn available() -> bool {
    use gio::{glib::prelude::ToVariant, BusType, Cancellable, DBusCallFlags};
    let ask = || {
        gio::bus_get_sync(BusType::Session, None::<&Cancellable>)?.call_sync(
            Some("org.freedesktop.DBus"),
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "NameHasOwner",
            Some(&("org.kde.StatusNotifierWatcher",).to_variant()),
            None,
            DBusCallFlags::NONE,
            500,
            None::<&Cancellable>,
        )
    };
    ask().is_ok_and(|v: gio::glib::Variant| v.get::<(bool,)>() == Some((true,)))
}
#[cfg(not(target_os = "linux"))]
fn available() -> bool {
    true
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        let wanted = window.try_state::<Tray>().is_some_and(|t| t.close_to_tray.load(Ordering::Relaxed));
        if wanted && available() && window.hide().is_ok() {
            api.prevent_close();
        }
    }
}

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let file = app.path().app_config_dir()?.join("settings.json");
    // Only a preference: fall back to the default if missing or unreadable.
    let on = fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Settings>(&b).ok()).is_none_or(|s| s.close_to_tray);
    app.manage(Tray { file, close_to_tray: AtomicBool::new(on) });

    let open = MenuItem::with_id(app, "show", "Show Quorate", true, None::<&str>)?;
    let close = CheckMenuItem::with_id(app, "close_to_tray", "Close to tray", true, on, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &close, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main").menu(&menu).tooltip("Quorate").on_menu_event(move |app, e| match e.id().as_ref() {
        "show" => show(app),
        "quit" => app.exit(0),
        "close_to_tray" => {
            let on = close.is_checked().unwrap_or(true);
            let t = app.state::<Tray>();
            t.close_to_tray.store(on, Ordering::Relaxed);
            let saved = fs::create_dir_all(t.file.parent().unwrap())
                .and_then(|_| fs::write(&t.file, serde_json::to_vec(&Settings { close_to_tray: on }).unwrap()));
            if let Err(e) = saved {
                eprintln!("Could not save {}: {e}", t.file.display());
            }
        }
        _ => {}
    });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
