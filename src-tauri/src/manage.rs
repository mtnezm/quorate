//! Creating guests, working on their disks, files on storages, and cluster-wide jobs.
use crate::{pve::{self, Res}, text, App};
use reqwest::Method;
use serde_json::Value;
use std::{collections::BTreeMap, path::PathBuf};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_dialog::DialogExt;

type Form = Vec<(&'static str, String)>;
type Options = BTreeMap<String, String>;

/// Turns the UI's options into a form, refusing any that are not on the list.
fn pick(set: Options, allowed: &[&'static str]) -> Res<Form> {
    set.into_iter()
        .map(|(k, v)| allowed.iter().find(|a| **a == k).map(|a| (*a, v)).ok_or_else(|| format!("\"{k}\" can't be set here")))
        .collect()
}

/// `template` is the container template; VMs take their disc from an option such as ide2.
fn create_form(kind: &str, vmid: u32, options: Options, template: String, pool: String, start: bool) -> Res<Vec<(String, String)>> {
    let mut form = vec![("vmid".to_string(), vmid.to_string())];
    match kind {
        "qemu" if template.is_empty() => {}
        "lxc" => {
            pve::check_volume(&template)?;
            form.push(("ostemplate".into(), template));
        }
        _ => return Err("Invalid guest".into()),
    }
    if !pool.is_empty() {
        pve::check_pool(&pool)?;
        form.push(("pool".into(), pool));
    }
    for (k, v) in options {
        pve::check_option(&k)?;
        // These would turn creating a guest into restoring one, possibly over another.
        if matches!(k.as_str(), "archive" | "ostemplate" | "restore" | "unique" | "storage" | "pool" | "start" | "live-restore" | "bwlimit" | "allow-identity-mismatch" | "ignore-unpack-errors" | "template") {
            return Err(format!("\"{k}\" can't be set here"));
        }
        form.push((k, v));
    }
    if start {
        form.push(("start".into(), "1".into()));
    }
    Ok(form)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn guest_create(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, options: Options, template: String, pool: String, start: bool) -> Res<Value> {
    let form = create_form(&kind, vmid, options, template, pool, start)?;
    let form: Vec<_> = form.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    app.client(&cluster).await?.call(Method::POST, &format!("{}/{kind}", pve::node_path(&node)?), &form).await
}

/// Disks can't be undone back to a template's state, nor shrunk; the UI asks first.
#[tauri::command]
pub async fn guest_template(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32) -> Res<Value> {
    app.client(&cluster).await?.call(Method::POST, &format!("{}/template", pve::guest_path(&node, &kind, vmid)?), &[]).await
}

fn check_disk(kind: &str, disk: &str) -> Res<()> {
    let bus = disk.trim_end_matches(|c: char| c.is_ascii_digit());
    let ok = match kind {
        "qemu" => matches!(bus, "ide" | "sata" | "scsi" | "virtio" | "efidisk" | "tpmstate" | "unused") && bus != disk,
        _ => disk == "rootfs" || (matches!(bus, "mp" | "unused") && bus != disk),
    };
    (ok && disk.len() < 14).then_some(()).ok_or_else(|| "That is not a disk".into())
}

/// Always relative, so a stale size on screen can never ask for less than there is.
#[tauri::command]
pub async fn disk_grow(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, disk: String, add: u32) -> Res<Value> {
    check_disk(&kind, &disk)?;
    if add == 0 {
        return Err("Enter how much to add".into());
    }
    app.client(&cluster).await?.call(Method::PUT, &format!("{}/resize", pve::guest_path(&node, &kind, vmid)?), &[("disk", disk), ("size", format!("+{add}G"))]).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn disk_move(app: State<'_, App>, cluster: String, node: String, kind: String, vmid: u32, disk: String, storage: String, format: String, delete: bool) -> Res<Value> {
    check_disk(&kind, &disk)?;
    pve::check_id(&storage)?;
    let vm = kind == "qemu";
    let mut form = vec![(if vm { "disk" } else { "volume" }, disk), ("storage", storage), ("delete", u8::from(delete).to_string())];
    if vm && !format.is_empty() {
        pve::check_format(&format)?;
        form.push(("format", format));
    }
    let path = format!("{}/{}", pve::guest_path(&node, &kind, vmid)?, if vm { "move_disk" } else { "move_volume" });
    app.client(&cluster).await?.call(Method::POST, &path, &form).await
}

/// The cluster-wide lists the UI can change: their paths and what may be set in each.
fn object(what: &str) -> Res<(&'static str, &'static [&'static str])> {
    Ok(match what {
        // Not here on purpose: script, dumpdir and tmpdir, which run or write things as root.
        "backup" => ("/cluster/backup", &["schedule", "enabled", "storage", "mode", "compress", "all", "vmid", "exclude", "pool", "node", "comment", "notes-template", "notification-mode", "mailto", "prune-backups", "repeat-missed"]),
        "resource" => ("/cluster/ha/resources", &["state", "max_restart", "max_relocate", "failback", "comment"]),
        "rule" => ("/cluster/ha/rules", &["type", "resources", "nodes", "affinity", "strict", "disable", "comment"]),
        "replication" => ("/cluster/replication", &["target", "schedule", "rate", "disable", "comment"]),
        _ => return Err("Unknown object".into()),
    })
}

fn check_object_id(what: &str, id: &str) -> Res<()> {
    let digits = |s: &str| !s.is_empty() && s.len() < 10 && s.bytes().all(|b| b.is_ascii_digit());
    let ok = match what {
        "resource" => id.strip_prefix("vm:").or(id.strip_prefix("ct:")).is_some_and(digits),
        "replication" => id.split_once('-').is_some_and(|(g, n)| digits(g) && digits(n)),
        _ => pve::check_id(id).is_ok() && !id.contains('@'),
    };
    ok.then_some(()).ok_or_else(|| "Invalid ID".into())
}

fn save_form(what: &str, id: &str, create: bool, set: Options, delete: Vec<String>) -> Res<(Method, String, Form)> {
    let (base, allowed) = object(what)?;
    let mut form = pick(set, allowed)?;
    if let Some(k) = delete.iter().find(|k| !allowed.contains(&k.as_str())) {
        return Err(format!("\"{k}\" can't be removed here"));
    }
    if !create {
        check_object_id(what, id)?;
        if !delete.is_empty() {
            form.push(("delete", delete.join(",")));
        }
        return Ok((Method::PUT, format!("{base}/{id}"), form));
    }
    // Proxmox makes up the ID of a backup job.
    if what != "backup" {
        check_object_id(what, id)?;
        form.push((match what { "resource" => "sid", "rule" => "rule", _ => "id" }, id.into()));
    }
    if what == "replication" {
        form.push(("type", "local".into()));
    }
    Ok((Method::POST, base.into(), form))
}

#[tauri::command]
pub async fn object_save(app: State<'_, App>, cluster: String, what: String, id: String, create: bool, set: Options, delete: Vec<String>) -> Res<Value> {
    let (method, path, form) = save_form(&what, &id, create, set, delete)?;
    app.client(&cluster).await?.call(method, &path, &form).await
}

#[tauri::command]
pub async fn object_delete(app: State<'_, App>, cluster: String, what: String, id: String) -> Res<Value> {
    check_object_id(&what, &id)?;
    app.client(&cluster).await?.call(Method::DELETE, &format!("{}/{id}", object(&what)?.0), &[]).await
}

/// What vzdump needs from a job; the rest is about scheduling it.
fn run_form(job: &Value) -> Vec<(&str, String)> {
    const SKIP: [&str; 12] = ["id", "type", "enabled", "schedule", "starttime", "dow", "node", "comment", "next-run", "repeat-missed", "digest", "quiet"];
    let one = |v: &Value| match v {
        Value::String(s) => s.clone(),
        Value::Bool(b) => u8::from(*b).to_string(),
        Value::Object(o) => o.iter().map(|(k, v)| format!("{k}={}", v.as_str().map_or_else(|| v.to_string(), Into::into))).collect::<Vec<_>>().join(","),
        v => v.to_string(),
    };
    job.as_object().into_iter().flatten().filter(|(k, _)| !SKIP.contains(&k.as_str()))
        .flat_map(|(k, v)| match v {
            Value::Array(l) => l.iter().map(|v| (k.as_str(), one(v))).collect(),
            v => vec![(k.as_str(), one(v))],
        }).collect()
}

/// Reads the job from the server, so what runs is what is stored there.
#[tauri::command]
pub async fn job_run(app: State<'_, App>, cluster: String, node: String, id: String) -> Res<Value> {
    check_object_id("backup", &id)?;
    let path = format!("{}/vzdump", pve::node_path(&node)?);
    let client = app.client(&cluster).await?;
    let job = client.call(Method::GET, &format!("/cluster/backup/{id}"), &[]).await?;
    client.call(Method::POST, &path, &run_form(&job)).await
}

#[tauri::command]
pub async fn replication_run(app: State<'_, App>, cluster: String, node: String, id: String) -> Res<Value> {
    check_object_id("replication", &id)?;
    app.client(&cluster).await?.call(Method::POST, &format!("{}/replication/{id}/schedule_now", pve::node_path(&node)?), &[]).await
}

#[tauri::command]
pub async fn template_download(app: State<'_, App>, cluster: String, node: String, storage: String, template: String) -> Res<Value> {
    pve::check_id(&storage)?;
    app.client(&cluster).await?.call(Method::POST, &format!("{}/aplinfo", pve::node_path(&node)?), &[("storage", storage), ("template", template)]).await
}

fn file_kind(content: &str) -> Res<(&'static str, &'static [&'static str])> {
    match content {
        "iso" => Ok(("Disc images", &["iso", "img"])),
        "vztmpl" => Ok(("Container templates", &["gz", "xz", "zst", "bz2", "tar"])),
        _ => Err("Unsupported kind of file".into()),
    }
}

fn check_filename(name: &str) -> Res<()> {
    let ok = !name.is_empty() && name.len() < 200 && !name.starts_with('.') && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.+".contains(&b));
    ok.then_some(()).ok_or_else(|| "File names can use letters, digits, and - _ . +".into())
}

/// The node fetches the file itself and always checks the server's certificate.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn url_download(app: State<'_, App>, cluster: String, node: String, storage: String, content: String, url: String, filename: String, algorithm: String, checksum: String) -> Res<Value> {
    pve::check_id(&storage)?;
    file_kind(&content)?;
    check_filename(&filename)?;
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("The address must start with https:// or http://".into());
    }
    let mut form = vec![("url", url), ("content", content), ("filename", filename)];
    if !checksum.is_empty() {
        if !matches!(algorithm.as_str(), "md5" | "sha1" | "sha224" | "sha256" | "sha384" | "sha512") || !checksum.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("That is not a valid checksum".into());
        }
        form.extend([("checksum-algorithm", algorithm), ("checksum", checksum)]);
    }
    app.client(&cluster).await?.call(Method::POST, &format!("{}/storage/{storage}/download-url", pve::node_path(&node)?), &form).await
}

/// The file dialog opens on this side, so the web view never names a local file.
/// Returns null if the user picks nothing.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn upload(handle: AppHandle, app: State<'_, App>, cluster: String, node: String, storage: String, content: String, progress: Channel<Value>) -> Res<Value> {
    pve::check_id(&storage)?;
    let (label, ext) = file_kind(&content)?;
    let path = format!("{}/storage/{storage}/upload", pve::node_path(&node)?);
    let client = app.client(&cluster).await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    handle.dialog().file().add_filter(label, ext).pick_file(move |f| { let _ = tx.send(f); });
    let Some(file) = rx.await.ok().flatten() else { return Ok(Value::Null) };
    let file: PathBuf = file.into_path().map_err(text)?;
    // Proxmox tidies names the same way, but breaks on quotes before it gets there.
    let name: String = file.file_name().unwrap_or_default().to_string_lossy().chars()
        .map(|c| if c.is_ascii_alphanumeric() || "-_.+".contains(c) { c } else { '_' }).collect();
    check_filename(&name)?;
    let _ = progress.send(serde_json::json!({ "name": name, "done": 0 }));
    let label = name.clone();
    let sending = client.upload(&path, &content, &name, &file, move |done, size| {
        let _ = progress.send(serde_json::json!({ "name": label, "done": done as f64 / size.max(1) as f64 }));
    });
    tokio::select! {
        r = sending => r,
        _ = app.stop_upload.notified() => Err("Upload cancelled".into()),
    }
}

#[tauri::command]
pub async fn upload_cancel(app: State<'_, App>) -> Res<()> {
    app.stop_upload.notify_waiters();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(l: &[(&str, &str)]) -> Options {
        l.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn creating_never_restores_or_overwrites() {
        assert!(create_form("qemu", 100, opts(&[("cores", "2"), ("scsi0", "nas:32")]), "".into(), "a/b".into(), true).is_ok());
        for k in ["force", "archive", "restore", "storage", "ostemplate", "unique"] {
            assert!(create_form("qemu", 100, opts(&[(k, "1")]), "".into(), "".into(), false).is_err(), "{k}");
        }
        assert!(create_form("lxc", 100, opts(&[]), "local:vztmpl/debian.tar.zst".into(), "".into(), false).is_ok());
        assert!(create_form("lxc", 100, opts(&[]), "".into(), "".into(), false).is_err());
    }

    #[test]
    fn disks() {
        for (k, d) in [("qemu", "scsi0"), ("qemu", "unused12"), ("lxc", "rootfs"), ("lxc", "mp3")] {
            assert!(check_disk(k, d).is_ok(), "{d}");
        }
        for (k, d) in [("qemu", "scsi"), ("qemu", "net0"), ("qemu", "rootfs"), ("lxc", "scsi0"), ("lxc", "mp"), ("lxc", "")] {
            assert!(check_disk(k, d).is_err(), "{d}");
        }
    }

    #[test]
    fn cluster_objects() {
        let (m, p, f) = save_form("rule", "ha-rule-1", false, opts(&[("type", "node-affinity"), ("nodes", "n1:2,n2")]), vec!["disable".into()]).unwrap();
        assert_eq!((m, p.as_str()), (Method::PUT, "/cluster/ha/rules/ha-rule-1"));
        assert!(f.contains(&("delete", "disable".into())));
        assert!(save_form("replication", "100-0", true, opts(&[("target", "n2")]), vec![]).unwrap().2.contains(&("type", "local".into())));
        for k in ["script", "dumpdir", "tmpdir"] {
            assert!(save_form("backup", "", true, opts(&[(k, "x")]), vec![]).is_err(), "{k}");
        }
        for (w, id) in [("resource", "vm:1/../x"), ("resource", "100"), ("rule", "a/b"), ("backup", "../x"), ("replication", "100"), ("users", "x")] {
            assert!(save_form(w, id, false, opts(&[]), vec![]).is_err(), "{w} {id}");
        }
    }

    #[test]
    fn running_a_job_sends_what_it_backs_up() {
        let job = serde_json::json!({ "id": "j1", "type": "vzdump", "schedule": "02:30", "enabled": 1, "vmid": "100,101", "storage": "nas", "prune-backups": { "keep-last": "3" }, "exclude-path": ["/a", "/b"], "next-run": 5 });
        let mut f = run_form(&job);
        f.sort();
        assert_eq!(f, [("exclude-path", "/a"), ("exclude-path", "/b"), ("prune-backups", "keep-last=3"), ("storage", "nas"), ("vmid", "100,101")].map(|(k, v)| (k, v.to_string())));
    }

    #[test]
    fn filenames() {
        assert!(check_filename("debian-13.1.0-amd64.iso").is_ok());
        for bad in ["", ".x.iso", "a/b.iso", "a\"b.iso", "a b.iso"] {
            assert!(check_filename(bad).is_err(), "{bad}");
        }
    }
}
