#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod console;
mod firewall;
mod manage;
mod pve;
mod tls;
mod tray;

use pve::{Pve, Res};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::{BTreeMap, HashMap}, fs, path::PathBuf};
use tauri::{ipc::{Channel, InvokeBody, InvokeResponseBody, Request}, Manager, State};
use tokio::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
struct Cluster {
    id: String,
    name: String,
    url: String,
    token_id: String,
    trust: tls::Trust,
}

struct App {
    file: PathBuf,
    clusters: Mutex<Vec<Cluster>>,
    clients: Mutex<HashMap<String, Pve>>,
    consoles: console::Shared,
    stop_upload: tokio::sync::Notify,
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Keyring calls block, and may wait for the user to unlock it.
async fn keyring<T: Send + 'static>(
    id: String,
    f: impl FnOnce(keyring::Entry) -> keyring::Result<T> + Send + 'static,
) -> Res<T> {
    tokio::task::spawn_blocking(move || keyring::Entry::new("quorate", &id).and_then(f))
        .await
        .map_err(text)?
        .map_err(|e| format!("Keyring: {e}"))
}

impl App {
    fn save(&self, list: &[Cluster]) -> Res<()> {
        fs::create_dir_all(self.file.parent().unwrap()).map_err(text)?;
        let tmp = self.file.with_extension("tmp");
        let _ = fs::remove_file(&tmp); // the mode below only applies to a new file
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        let mut f = opts.open(&tmp).map_err(text)?;
        std::io::Write::write_all(&mut f, &serde_json::to_vec_pretty(list).map_err(text)?).map_err(text)?;
        fs::rename(tmp, &self.file).map_err(text)
    }

    async fn client(&self, id: &str) -> Res<Pve> {
        let mut clients = self.clients.lock().await;
        if let Some(c) = clients.get(id) {
            return Ok(c.clone());
        }
        let p = self.connect(id).await?;
        clients.insert(id.into(), p.clone());
        Ok(p)
    }

    /// A client that shares no open connection with the usual one.
    async fn connect(&self, id: &str) -> Res<Pve> {
        let c = self.clusters.lock().await.iter().find(|c| c.id == id).cloned().ok_or("Unknown cluster")?;
        let secret = keyring(c.id.clone(), |e| e.get_password()).await?;
        Pve::new(&c.url, &c.token_id, &secret, &c.trust)
    }
}

#[tauri::command]
async fn list_clusters(app: State<'_, App>) -> Res<Vec<Cluster>> {
    // The UI calls this once, when it loads. A reload orphans its consoles.
    console::close_all(&app.consoles);
    Ok(app.clusters.lock().await.clone())
}

#[tauri::command]
async fn probe(url: String) -> Res<pve::Probe> {
    pve::probe(&url).await
}

#[tauri::command]
async fn add_cluster(app: State<'_, App>, name: String, url: String, token_id: String, secret: String, trust: tls::Trust) -> Res<Cluster> {
    let (name, token_id, secret) = (name.trim(), token_id.trim(), secret.trim());
    if name.is_empty() {
        return Err("Name is required".into());
    }
    let taken = |list: &[Cluster]| list.iter().any(|c| c.name.eq_ignore_ascii_case(name));
    if taken(&app.clusters.lock().await) {
        return Err("There is already a cluster with that name".into());
    }
    if !token_id.contains('@') || !token_id.contains('!') {
        return Err("Token ID must look like user@realm!name".into());
    }
    let url = pve::normalize_url(&url)?;
    let client = Pve::new(&url, token_id, secret, &trust)?;
    client.call(Method::GET, "/version", &[]).await?;

    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(text)?.as_nanos();
    let c = Cluster { id: format!("{nanos:x}"), name: name.into(), url, token_id: token_id.into(), trust };
    let s = secret.to_string();
    keyring(c.id.clone(), move |e| e.set_password(&s)).await?;
    let mut list = app.clusters.lock().await;
    let mut next = list.clone();
    next.push(c.clone());
    app.save(&next)?;
    *list = next;
    drop(list);
    app.clients.lock().await.insert(c.id.clone(), client);
    Ok(c)
}

#[tauri::command]
async fn remove_cluster(app: State<'_, App>, id: String) -> Res<()> {
    keyring(id.clone(), |e| match e.delete_credential() {
        Err(keyring::Error::NoEntry) => Ok(()),
        r => r,
    })
    .await?;
    app.clients.lock().await.remove(&id);
    let mut list = app.clusters.lock().await;
    let next: Vec<_> = list.iter().filter(|c| c.id != id).cloned().collect();
    app.save(&next)?;
    *list = next;
    Ok(())
}

/// Read-only access for the UI. Every change has its own validated command below.
#[tauri::command]
async fn pve_get(app: State<'_, App>, cluster: String, path: String) -> Res<Value> {
    pve::check_get(&path)?;
    app.client(&cluster).await?.call(Method::GET, &path, &[]).await
}

#[tauri::command]
async fn guest_power(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, action: String) -> Res<Value> {
    pve::check_action(&kind, &action)?;
    // Hibernating is a pause that saves the memory to disk and then stops.
    let (action, form) = if action == "hibernate" { ("suspend", vec![("todisk", "1".to_string())]) } else { (action.as_str(), vec![]) };
    let path = format!("{}/status/{action}", pve::guest_path(&node, &kind, vmid)?);
    app.client(&cluster).await?.call(Method::POST, &path, &form).await
}

#[tauri::command]
async fn guest_migrate(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, target: String, running: bool, local_disks: bool) -> Res<Value> {
    pve::node_path(&target)?;
    let path = format!("{}/migrate", pve::guest_path(&node, &kind, vmid)?);
    let mut form = vec![("target", target)];
    if kind == "qemu" {
        if running {
            form.push(("online", "1".into()));
        }
        if local_disks {
            form.push(("with-local-disks", "1".into()));
        }
    } else if running {
        form.push(("restart", "1".into())); // containers cannot migrate live
    }
    app.client(&cluster).await?.call(Method::POST, &path, &form).await
}

#[tauri::command]
async fn snapshot(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, op: String, name: String, description: Option<String>, vmstate: Option<bool>) -> Res<Value> {
    pve::check_snapshot(&name)?;
    let base = format!("{}/snapshot", pve::guest_path(&node, &kind, vmid)?);
    let client = app.client(&cluster).await?;
    match op.as_str() {
        "create" => {
            let mut form = vec![("snapname", name), ("description", description.unwrap_or_default())];
            if kind == "qemu" && vmstate == Some(true) {
                form.push(("vmstate", "1".into()));
            }
            client.call(Method::POST, &base, &form).await
        }
        "rollback" => client.call(Method::POST, &format!("{base}/{name}/rollback"), &[]).await,
        "delete" => client.call(Method::DELETE, &format!("{base}/{name}"), &[]).await,
        _ => Err("Unsupported snapshot operation".into()),
    }
}

/// The digest makes Proxmox refuse the change if the config was edited in the meantime.
#[tauri::command]
async fn guest_config(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, digest: String, set: BTreeMap<String, String>, delete: Vec<String>) -> Res<Value> {
    for k in set.keys().chain(&delete) {
        pve::check_option(k)?;
    }
    let path = format!("{}/config", pve::guest_path(&node, &kind, vmid)?);
    let mut form = vec![("digest", digest)];
    form.extend(set.iter().map(|(k, v)| (k.as_str(), v.clone())));
    if !delete.is_empty() {
        form.push(("delete", delete.join(",")));
    }
    app.client(&cluster).await?.call(Method::PUT, &path, &form).await
}

#[derive(Deserialize)]
struct Backup {
    storage: String,
    mode: String,
    compress: String,
    notify: String,
    mailto: String,
    /// One line; newlines and backslashes arrive escaped, as Proxmox wants them.
    notes: String,
    detect: String,
    protect: bool,
    prune: bool,
}

/// `remove` defaults to on in Proxmox, which would prune older backups of the guest, so it is always sent.
fn backup_form(vmid: u32, b: Backup) -> Res<Vec<(&'static str, String)>> {
    pve::check_id(&b.storage)?;
    if !matches!(b.mode.as_str(), "snapshot" | "suspend" | "stop")
        || !matches!(b.compress.as_str(), "zstd" | "lzo" | "gzip" | "0")
        || !matches!(b.notify.as_str(), "notification-system" | "legacy-sendmail" | "none")
        || !matches!(b.detect.as_str(), "" | "data" | "metadata")
        || b.notes.contains(char::is_control) || b.mailto.contains(char::is_control)
    {
        return Err("Unsupported backup option".into());
    }
    let mut form = vec![
        ("vmid", vmid.to_string()), ("storage", b.storage), ("mode", b.mode), ("compress", b.compress), ("notification-mode", b.notify),
        ("remove", u8::from(b.prune).to_string()), ("protected", u8::from(b.protect).to_string()),
    ];
    for (key, v) in [("notes-template", b.notes), ("mailto", b.mailto), ("pbs-change-detection-mode", b.detect)] {
        if !v.is_empty() {
            form.push((key, v));
        }
    }
    Ok(form)
}

#[tauri::command]
async fn guest_backup(app: State<'_, App>, cluster: String, node: String, vmid: u32, options: Backup) -> Res<Value> {
    let form = backup_form(vmid, options)?;
    app.client(&cluster).await?.call(Method::POST, &format!("{}/vzdump", pve::node_path(&node)?), &form).await
}

/// Never sends `force`, so Proxmox refuses a running guest. DELETE takes its options in the URL.
fn delete_path(node: &str, kind: &str, vmid: u32, purge: bool, strays: bool) -> Res<String> {
    Ok(format!("{}?purge={}&destroy-unreferenced-disks={}", pve::guest_path(node, kind, vmid)?, u8::from(purge), u8::from(strays)))
}

#[tauri::command]
async fn guest_delete(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, purge: bool, strays: bool) -> Res<Value> {
    app.client(&cluster).await?.call(Method::DELETE, &delete_path(&node, &kind, vmid, purge, strays)?, &[]).await
}

/// Only an explicit overwrite sends `force`; otherwise Proxmox refuses an ID that is in use.
fn restore_form(kind: &str, vmid: u32, volid: String, storage: String, overwrite: bool, unique: bool, start: bool) -> Res<Vec<(&'static str, String)>> {
    pve::check_volume(&volid)?;
    let mut form = vec![("vmid", vmid.to_string())];
    match kind {
        "qemu" => form.push(("archive", volid)),
        "lxc" if storage.is_empty() => return Err("Choose a storage for the container".into()),
        "lxc" => form.extend([("ostemplate", volid), ("restore", "1".into())]),
        _ => return Err("Invalid guest".into()),
    }
    if !storage.is_empty() {
        pve::check_id(&storage)?;
        form.push(("storage", storage));
    }
    for (key, on) in [("force", overwrite), ("unique", unique && !overwrite), ("start", start)] {
        if on {
            form.push((key, "1".into()));
        }
    }
    Ok(form)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn guest_restore(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, volid: String, storage: String, overwrite: bool, unique: bool, start: bool) -> Res<Value> {
    let form = restore_form(&kind, vmid, volid, storage, overwrite, unique, start)?;
    app.client(&cluster).await?.call(Method::POST, &format!("{}/{kind}", pve::node_path(&node)?), &form).await
}

fn volume_path(node: &str, storage: &str, volid: &str) -> Res<String> {
    pve::check_id(storage)?;
    pve::check_volume(volid)?;
    if volid.split(':').next() != Some(storage) {
        return Err("That file is on another storage".into());
    }
    Ok(format!("{}/storage/{storage}/content/{volid}", pve::node_path(node)?))
}

#[tauri::command]
async fn volume_delete(app: State<'_, App>, cluster: String, node: String, storage: String, volid: String) -> Res<Value> {
    app.client(&cluster).await?.call(Method::DELETE, &volume_path(&node, &storage, &volid)?, &[]).await
}

#[tauri::command]
async fn volume_protect(app: State<'_, App>, cluster: String, node: String, storage: String, volid: String, on: bool) -> Res<Value> {
    app.client(&cluster).await?.call(Method::PUT, &volume_path(&node, &storage, &volid)?, &[("protected", u8::from(on).to_string())]).await
}

#[derive(Deserialize)]
struct CloneTo {
    newid: u32,
    name: String,
    full: bool,
    target: String,
    pool: String,
    storage: String,
    format: String,
    snapshot: String,
}

/// Empty options are left out, so Proxmox picks what it normally would.
fn clone_form(kind: &str, c: CloneTo) -> Res<Vec<(&'static str, String)>> {
    let mut form = vec![("newid", c.newid.to_string()), ("full", u8::from(c.full).to_string())];
    let mut add = |key, v: String, check: &dyn Fn(&str) -> Res<()>| -> Res<()> {
        if !v.is_empty() {
            check(&v)?;
            form.push((key, v));
        }
        Ok(())
    };
    add(if kind == "lxc" { "hostname" } else { "name" }, c.name, &|_| Ok(()))?;
    add("target", c.target, &|v| pve::node_path(v).map(|_| ()))?;
    add("pool", c.pool, &pve::check_pool)?;
    add("snapname", c.snapshot, &pve::check_snapshot)?;
    // Proxmox refuses these for linked clones.
    if c.full {
        add("storage", c.storage, &pve::check_id)?;
        if kind == "qemu" {
            add("format", c.format, &pve::check_format)?;
        }
    }
    Ok(form)
}

#[tauri::command]
async fn guest_clone(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, options: CloneTo) -> Res<Value> {
    let path = format!("{}/clone", pve::guest_path(&node, &kind, vmid)?);
    let form = clone_form(&kind, options)?;
    app.client(&cluster).await?.call(Method::POST, &path, &form).await
}

#[tauri::command]
async fn service_restart(app: State<'_, App>, cluster: String, node: String, service: String) -> Res<Value> {
    pve::check_id(&service)?;
    app.client(&cluster).await?.call(Method::POST, &format!("{}/services/{service}/restart", pve::node_path(&node)?), &[]).await
}

#[tauri::command]
async fn task_stop(app: State<'_, App>, cluster: String, node: String, upid: String) -> Res<Value> {
    pve::check_upid(&upid)?;
    app.client(&cluster).await?.call(Method::DELETE, &format!("{}/tasks/{upid}", pve::node_path(&node)?), &[]).await
}

/// `kind` is "node" for a host shell, otherwise a guest type.
#[tauri::command]
async fn console_open(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: Option<u32>, channel: Channel<InvokeResponseBody>) -> Res<console::Opened> {
    let path = match kind.as_str() {
        "node" => pve::node_path(&node)?,
        _ => pve::guest_path(&node, &kind, vmid.ok_or("Missing guest ID")?)?,
    };
    let client = app.client(&cluster).await?;
    console::open(app.consoles.clone(), client, path, kind == "qemu", move |e| {
        channel.send(match e {
            console::Event::Data(b) => InvokeResponseBody::Raw(b),
            console::Event::Closed(why) => InvokeResponseBody::Json(serde_json::json!({ "closed": why }).to_string()),
        }).is_ok()
    }).await
}

#[tauri::command]
async fn console_send(app: State<'_, App>, request: Request<'_>) -> Res<()> {
    let id = request.headers().get("console-id").and_then(|v| v.to_str().ok()?.parse().ok()).ok_or("Missing console ID")?;
    let InvokeBody::Raw(data) = request.body() else { return Err("Expected binary data".into()) };
    console::send(&app.consoles, id, data.clone()).await
}

#[tauri::command]
async fn console_close(app: State<'_, App>, id: u32) -> Res<()> {
    console::close(&app.consoles, id);
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // Must be the first plugin. Launching again brings back a hidden window.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| tray::show(app)))
        .plugin(tauri_plugin_dialog::init()) // used from Rust only; the web view has no permission for it
        .on_window_event(tray::on_window_event)
        .setup(|app| {
            let file = app.path().app_config_dir()?.join("clusters.json");
            // A damaged file must stop startup rather than be overwritten later.
            let clusters = match fs::read(&file) {
                Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("{}: {e}", file.display()))?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
                Err(e) => return Err(e.into()),
            };
            app.manage(App { file, clusters: Mutex::new(clusters), clients: Mutex::default(), consoles: Default::default(), stop_upload: Default::default() });
            tray::setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_clusters, probe, add_cluster, remove_cluster, pve_get, guest_power, guest_migrate, snapshot,
            guest_config, guest_backup, guest_restore, guest_delete, volume_delete, volume_protect, guest_clone, service_restart, task_stop, console_open, console_send, console_close,
            manage::guest_create, manage::guest_template, manage::disk_grow, manage::disk_move, manage::object_save, manage::object_delete,
            manage::job_run, manage::replication_run, manage::template_download, manage::url_download, manage::upload, manage::upload_cancel,
            firewall::fw_rule_save, firewall::fw_rule_move, firewall::fw_rule_delete, firewall::fw_options, firewall::fw_enable, firewall::fw_item_save, firewall::fw_item_delete
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Quorate");
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_backup_never_prunes_older_ones() {
        let b = |mode: &str, notes: &str, prune| super::backup_form(100, super::Backup { storage: "s".into(), mode: mode.into(), compress: "zstd".into(), notify: "none".into(), mailto: "".into(), notes: notes.into(), detect: "".into(), protect: false, prune });
        assert!(b("snapshot", "x", false).unwrap().contains(&("remove", "0".into())), "only when asked to");
        assert!(b("snapshot", "x", true).unwrap().contains(&("remove", "1".into())));
        assert!(b("now", "x", false).is_err() && b("stop", "a\nb", false).is_err());
    }

    #[test]
    fn deleting_a_guest_is_never_forced() {
        assert_eq!(super::delete_path("n1", "lxc", 110, false, true).unwrap(), "/nodes/n1/lxc/110?purge=0&destroy-unreferenced-disks=1");
        assert!(super::delete_path("n1", "storage", 110, false, false).is_err());
    }

    #[test]
    fn restore_only_overwrites_when_told_to() {
        let f = |kind, storage: &str, over| super::restore_form(kind, 120, "nfs:backup/x".into(), storage.into(), over, true, false);
        let has = |v: &[(&str, String)], k| v.iter().any(|(a, _)| *a == k);
        let new = f("qemu", "", false).unwrap();
        assert!(!has(&new, "force") && has(&new, "unique") && !has(&new, "storage") && !has(&new, "start"));
        let over = f("lxc", "ssd", true).unwrap();
        assert!(has(&over, "force") && !has(&over, "unique") && has(&over, "restore"));
        assert!(f("lxc", "", false).is_err(), "Proxmox would silently use the storage called local");
        assert!(super::volume_path("n1", "other", "nfs:backup/x").is_err());
    }

    #[test]
    fn clone_sends_only_what_applies() {
        let c = |kind, full, pool: &str| super::clone_form(kind, super::CloneTo { newid: 103, name: "".into(), full, target: "n2".into(), pool: pool.into(), storage: "nas".into(), format: "raw".into(), snapshot: "".into() });
        let full = [("newid", "103"), ("full", "1"), ("target", "n2"), ("pool", "a/b"), ("storage", "nas"), ("format", "raw")].map(|(k, v)| (k, v.to_string()));
        assert_eq!(c("qemu", true, "a/b").unwrap(), full);
        assert_eq!(c("lxc", true, "a/b").unwrap(), full[..5]);
        assert_eq!(c("qemu", false, "a/b").unwrap(), full[1..4].iter().cloned().fold(vec![full[0].clone()], |mut v, x| { v.push(if x.0 == "full" { ("full", "0".into()) } else { x }); v }));
        assert!(c("qemu", true, "a b").is_err());
    }
}
