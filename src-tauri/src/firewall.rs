//! Firewall rules, options, aliases, IP sets and security groups.
use crate::{pve::{self, Pve, Res}, App};
use reqwest::Method;
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, time::{Duration, SystemTime, UNIX_EPOCH}};
use tauri::State;

type Form = Vec<(&'static str, String)>;
type Options = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(tag = "at", rename_all = "lowercase")]
pub enum Scope {
    Cluster,
    Group { group: String },
    Node { node: String },
    Guest { node: String, kind: String, vmid: u32 },
}

const RULE: &[&str] = &["type", "action", "enable", "macro", "proto", "source", "sport", "dest", "dport", "icmp-type", "iface", "log", "comment"];

impl Scope {
    fn base(&self) -> Res<String> {
        Ok(match self {
            Self::Cluster | Self::Group { .. } => "/cluster/firewall".into(),
            Self::Node { node } => format!("{}/firewall", pve::node_path(node)?),
            Self::Guest { node, kind, vmid } => format!("{}/firewall", pve::guest_path(node, kind, *vmid)?),
        })
    }

    fn rules(&self) -> Res<String> {
        if let Self::Group { group } = self {
            pve::check_fw_name(group)?;
            return Ok(format!("/cluster/firewall/groups/{group}"));
        }
        Ok(format!("{}/rules", self.base()?))
    }

    fn options(&self) -> Res<&'static [&'static str]> {
        Ok(match self {
            Self::Cluster => &["enable", "policy_in", "policy_out", "policy_forward", "ebtables"],
            Self::Node { .. } => &["enable", "nftables", "nosmurfs", "tcpflags", "ndp", "log_level_in", "log_level_out", "log_level_forward"],
            Self::Guest { .. } => &["enable", "policy_in", "policy_out", "dhcp", "ndp", "radv", "macfilter", "ipfilter", "log_level_in", "log_level_out"],
            Self::Group { .. } => return Err("Security groups have no options".into()),
        })
    }
}

/// `digest` makes Proxmox refuse if the list changed since it was shown: rules are known only by position.
fn edit_form(set: Options, delete: Vec<String>, digest: String, allowed: &[&'static str]) -> Res<Form> {
    let mut form = pve::pick(set, allowed)?;
    if let Some(k) = delete.iter().find(|k| !allowed.contains(&k.as_str())) {
        return Err(format!("\"{k}\" can't be removed here"));
    }
    if !delete.is_empty() {
        form.push(("delete", delete.join(",")));
    }
    if !digest.is_empty() {
        form.push(("digest", digest));
    }
    Ok(form)
}

fn need_digest(digest: &str) -> Res<()> {
    let ok = !digest.is_empty() && digest.len() <= 64 && digest.bytes().all(|b| b.is_ascii_hexdigit());
    ok.then_some(()).ok_or_else(|| "The rules have not loaded yet".into())
}

/// Without `pos` this adds a rule. Proxmox always puts new ones first.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn fw_rule_save(app: State<'_, App>, cluster: String, scope: Scope, pos: Option<u32>, set: Options, delete: Vec<String>, digest: String) -> Res<Value> {
    let path = scope.rules()?;
    let (method, path) = match pos {
        Some(p) => { need_digest(&digest)?; (Method::PUT, format!("{path}/{p}")) }
        None => (Method::POST, path),
    };
    let form = edit_form(set, delete, digest, RULE)?;
    app.client(&cluster).await?.call(method, &path, &form).await
}

/// Proxmox takes the place in the old list to insert before, so moving down has to skip the rule itself.
fn moveto(pos: u32, to: u32) -> u32 {
    if to > pos { to + 1 } else { to }
}

/// `to` is where the rule ends up.
#[tauri::command]
pub async fn fw_rule_move(app: State<'_, App>, cluster: String, scope: Scope, pos: u32, to: u32, digest: String) -> Res<Value> {
    need_digest(&digest)?;
    app.client(&cluster).await?.call(Method::PUT, &format!("{}/{pos}", scope.rules()?), &[("moveto", moveto(pos, to).to_string()), ("digest", digest)]).await
}

#[tauri::command]
pub async fn fw_rule_delete(app: State<'_, App>, cluster: String, scope: Scope, pos: u32, digest: String) -> Res<Value> {
    need_digest(&digest)?;
    app.client(&cluster).await?.call(Method::DELETE, &format!("{}/{pos}?digest={digest}", scope.rules()?), &[]).await
}

#[tauri::command]
pub async fn fw_options(app: State<'_, App>, cluster: String, scope: Scope, set: Options, delete: Vec<String>, digest: String) -> Res<Value> {
    if matches!(scope, Scope::Cluster) && set.get("enable").is_some_and(|v| v != "0") {
        return Err("The cluster's firewall is turned on with a check first".into());
    }
    let form = edit_form(set, delete, digest, scope.options()?)?;
    app.client(&cluster).await?.call(Method::PUT, &format!("{}/options", scope.base()?), &form).await
}

const OPTIONS: &str = "/cluster/firewall/options";

/// Turns the firewall on for a trial, which Proxmox ends by itself after 60 seconds. It is made
/// permanent only if a connection opened meanwhile gets through: open ones survive a lockout.
async fn enable_checked(now: &Pve, fresh: &Pve, wait: Duration) -> Res<Value> {
    const BACK: &str = "Proxmox turns the firewall off again by itself within a minute.";
    let time = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs();
    now.call(Method::PUT, OPTIONS, &[("enable", time.to_string())]).await
        // An answer means it was refused; silence may mean the firewall already cut us off.
        .map_err(|e| if e.starts_with(|c: char| c.is_ascii_digit()) { e } else { format!("{e}. If it was turned on, {BACK}") })?;
    tokio::time::sleep(wait).await;
    match tokio::time::timeout(Duration::from_secs(15), fresh.call(Method::GET, OPTIONS, &[])).await {
        Ok(Ok(_)) => {}
        Ok(Err(e)) => return Err(format!("With the firewall on, this computer could not connect ({e}), so it was not kept. {BACK} Add a rule that lets this computer in first.")),
        Err(_) => return Err(format!("With the firewall on, this computer could not connect, so it was not kept. {BACK} Add a rule that lets this computer in first.")),
    }
    fresh.call(Method::PUT, OPTIONS, &[("enable", "1".into())]).await.map_err(|e| format!("{e}. The firewall works but could not be kept on. {BACK}"))
}

#[tauri::command]
pub async fn fw_enable(app: State<'_, App>, cluster: String) -> Res<Value> {
    let (now, fresh) = (app.client(&cluster).await?, app.connect(&cluster).await?);
    // Nodes pick up changes about every 10 seconds.
    enable_checked(&now, &fresh, Duration::from_secs(14)).await
}

fn item_path(scope: &Scope, what: &str, name: &str) -> Res<(String, &'static str, &'static [&'static str])> {
    pve::check_fw_name(name)?;
    let base = scope.base()?;
    match (what, scope) {
        ("group", Scope::Cluster) => Ok((format!("{base}/groups"), "group", &["comment"])),
        ("alias", Scope::Cluster | Scope::Guest { .. }) => Ok((format!("{base}/aliases"), "name", &["cidr", "comment"])),
        ("ipset", Scope::Cluster | Scope::Guest { .. }) => Ok((format!("{base}/ipset"), "name", &["comment"])),
        ("entry", Scope::Cluster | Scope::Guest { .. }) => Ok((format!("{base}/ipset/{name}"), "", &["cidr", "nomatch", "comment"])),
        _ => Err("That can't be changed here".into()),
    }
}

/// Only aliases can be changed once made; `entry` adds an address to the IP set `name`.
#[tauri::command]
pub async fn fw_item_save(app: State<'_, App>, cluster: String, scope: Scope, what: String, name: String, create: bool, set: Options) -> Res<Value> {
    let (path, key, allowed) = item_path(&scope, &what, &name)?;
    let mut form = pve::pick(set, allowed)?;
    let client = app.client(&cluster).await?;
    if !create {
        return if what == "alias" { client.call(Method::PUT, &format!("{path}/{name}"), &form).await } else { Err("That can't be changed here".into()) };
    }
    if !key.is_empty() {
        form.push((key, name));
    }
    client.call(Method::POST, &path, &form).await
}

fn delete_path(scope: &Scope, what: &str, name: &str, entry: &str) -> Res<String> {
    let (path, ..) = item_path(scope, what, name)?;
    if what != "entry" {
        return Ok(format!("{path}/{name}"));
    }
    let ok = !entry.is_empty() && entry.len() < 100 && entry.bytes().all(|b| b.is_ascii_alphanumeric() || b".:/-_".contains(&b));
    ok.then(|| format!("{path}/{}", entry.replace('/', "%2F"))).ok_or_else(|| "Invalid address".into())
}

/// Proxmox refuses to delete a group or IP set that is not empty; that is never forced.
#[tauri::command]
pub async fn fw_item_delete(app: State<'_, App>, cluster: String, scope: Scope, what: String, name: String, entry: String) -> Res<Value> {
    app.client(&cluster).await?.call(Method::DELETE, &delete_path(&scope, &what, &name, &entry)?, &[]).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{pve::tests::server, tls::Trust};

    fn guest() -> Scope {
        serde_json::from_str(r#"{"at":"guest","node":"n1","kind":"qemu","vmid":100}"#).unwrap()
    }

    #[test]
    fn paths_stay_in_their_scope() {
        assert_eq!(guest().rules().unwrap(), "/nodes/n1/qemu/100/firewall/rules");
        assert_eq!(Scope::Group { group: "web".into() }.rules().unwrap(), "/cluster/firewall/groups/web");
        assert!(Scope::Group { group: "../options".into() }.rules().is_err());
        assert!(item_path(&guest(), "group", "web").is_err());
        assert!(item_path(&Scope::Node { node: "n1".into() }, "alias", "web").is_err());
        assert_eq!(delete_path(&guest(), "entry", "lan", "10.0.0.0/8").unwrap(), "/nodes/n1/qemu/100/firewall/ipset/lan/10.0.0.0%2F8");
        assert!(delete_path(&guest(), "entry", "lan", "").is_err(), "would delete the whole set");
        assert!(delete_path(&guest(), "entry", "lan", "a?force=1").is_err());
    }

    /// Does to a list what Proxmox does with `moveto`.
    #[test]
    fn moving_a_rule() {
        let proxmox = |pos: usize, moveto: usize| {
            let l = ['a', 'b', 'c', 'd'];
            let mut n = vec![];
            for (i, r) in l.iter().enumerate() {
                if i == pos { continue; }
                if i == moveto { n.push(l[pos]); }
                n.push(*r);
            }
            if moveto >= l.len() { n.push(l[pos]); }
            n
        };
        for pos in 0..4u32 {
            for to in (0..4).filter(|t| *t != pos) {
                let l = proxmox(pos as usize, moveto(pos, to) as usize);
                assert_eq!((l.len(), l[to as usize]), (4, ['a', 'b', 'c', 'd'][pos as usize]), "{pos} -> {to}");
            }
        }
    }

    #[test]
    fn edits() {
        let set = |k: &str| Options::from([(k.to_string(), "x".to_string())]);
        assert!(edit_form(set("moveto"), vec![], "".into(), RULE).is_err());
        assert!(edit_form(set("macro"), vec!["digest".into()], "".into(), RULE).is_err());
        assert_eq!(edit_form(set("macro"), vec!["proto".into(), "dport".into()], "ab".into(), RULE).unwrap(), [("macro", "x".into()), ("delete", "proto,dport".into()), ("digest", "ab".into())]);
        assert!(need_digest("").is_err() && need_digest("ab&force=1").is_err());
    }

    #[tokio::test]
    async fn turning_on_is_kept_only_if_we_can_still_connect() {
        let (url, fp, seen) = server("200 OK", r#"{"data":{}}"#).await;
        let to = |url: &str| Pve::new(url, "u@pve!t", "s", &Trust::Pin(fp.clone())).unwrap();
        enable_checked(&to(&url), &to(&url), Duration::ZERO).await.unwrap();
        let log = std::mem::take(&mut *seen.lock().unwrap());
        assert_eq!(log.len(), 3);
        let trial: u64 = log[0].rsplit("enable=").next().unwrap().parse().unwrap();
        assert!(log[0].starts_with("PUT ") && trial > 1_700_000_000);
        assert!(log[1].starts_with("GET ") && log[2].starts_with("PUT ") && log[2].ends_with("\r\n\r\nenable=1"));

        let e = enable_checked(&to(&url), &to("https://127.0.0.1:1"), Duration::ZERO).await.unwrap_err();
        assert!(e.contains("not kept") && e.contains("within a minute"), "{e}");
        assert_eq!(seen.lock().unwrap().len(), 1, "must not be made permanent");
    }
}
