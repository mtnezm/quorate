//! Minimal Proxmox VE API client.
use crate::tls::{self, Trust};
use futures_util::{stream, StreamExt};
use reqwest::{header, redirect, Client, ClientBuilder, Method, Url};
use serde::Serialize;
use serde_json::Value;
use std::{error::Error as _, time::Duration};
use tokio::io::AsyncReadExt;

pub type Res<T> = Result<T, String>;

/// Reduce user input to an https origin; Proxmox's default port is 8006.
pub fn normalize_url(input: &str) -> Res<String> {
    let s = input.trim();
    let s = if s.contains("://") { s.to_string() } else { format!("https://{s}") };
    // `Url` drops an explicit :443, so look at the raw authority for a port.
    let authority = s.split("://").nth(1).unwrap_or("").split('/').next().unwrap_or("");
    let has_port = authority.rsplit(':').next().is_some_and(|p| {
        authority.contains(':') && !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())
    });
    let u = Url::parse(&s).map_err(|e| format!("Invalid address: {e}"))?;
    if u.scheme() != "https" {
        return Err("Only https:// addresses are supported".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("Don't put credentials in the address".into());
    }
    let host = u.host_str().filter(|h| !h.is_empty()).ok_or("Invalid address")?;
    let port = if has_port { u.port_or_known_default().unwrap_or(8006) } else { 8006 };
    // Always spell out the port, so that normalizing again can't change it.
    Ok(format!("https://{host}:{port}"))
}

/// No Proxmox answer comes close; stops a hostile server from exhausting memory.
const MAX_BODY: usize = 32 << 20;

fn builder() -> ClientBuilder {
    Client::builder()
        .use_rustls_tls()
        .https_only(true)
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
}

fn describe(e: reqwest::Error) -> String {
    let mut out = e.to_string();
    let mut src = e.source();
    while let Some(s) = src {
        out = s.to_string();
        src = s.source();
    }
    out
}

#[derive(Serialize)]
pub struct Probe {
    pub url: String,
    pub trust: Trust,
}

/// Find the strictest trust setting that works for this server.
pub async fn probe(url: &str) -> Res<Probe> {
    let url = normalize_url(url)?;
    let plain = builder().build().map_err(describe)?;
    let first = match plain.get(&url).send().await {
        Ok(_) => return Ok(Probe { url, trust: Trust::System }),
        Err(e) => describe(e),
    };
    let (cfg, seen) = tls::capturing()?;
    let c = builder().use_preconfigured_tls(cfg).build().map_err(describe)?;
    let _ = c.get(&url).send().await;
    let trust = seen.lock().unwrap().take();
    match trust {
        Some(trust) => Ok(Probe { url, trust }),
        None => Err(format!("Could not connect: {first}")),
    }
}

#[derive(Clone)]
pub struct Pve {
    pub base: String,
    pub auth: header::HeaderValue,
    pub trust: Trust,
    http: Client,
}

impl Pve {
    pub fn new(url: &str, token_id: &str, secret: &str, trust: &Trust) -> Res<Self> {
        let mut auth = header::HeaderValue::from_str(&format!("PVEAPIToken={token_id}={secret}"))
            .map_err(|_| "The token contains invalid characters")?;
        auth.set_sensitive(true);
        let mut b = builder().default_headers([(header::AUTHORIZATION, auth.clone())].into_iter().collect());
        if let Some(cfg) = tls::for_trust(trust)? {
            b = b.use_preconfigured_tls(cfg);
        }
        Ok(Self { base: normalize_url(url)?, auth, trust: trust.clone(), http: b.build().map_err(describe)? })
    }

    pub async fn call(&self, method: Method, path: &str, form: &[(&str, String)]) -> Res<Value> {
        // No backslashes, control characters or escapes, except a slash inside a name: nothing the URL parser could rewrite.
        let plain = path.replace("%2F", "").bytes().all(|b| b.is_ascii_alphanumeric() || b"/-_.:@!+~?=&".contains(&b));
        if !path.starts_with('/') || path.contains("..") || path.contains("/./") || !plain {
            return Err("Invalid API path".into());
        }
        let mut req = self.http.request(method.clone(), format!("{}/api2/json{path}", self.base));
        if method == Method::POST || method == Method::PUT {
            req = req.form(form);
        }
        Self::answer(req.send().await.map_err(describe)?).await
    }

    async fn answer(mut resp: reqwest::Response) -> Res<Value> {
        let status = resp.status();
        let mut raw = vec![];
        while let Some(chunk) = resp.chunk().await.map_err(describe)? {
            if raw.len() + chunk.len() > MAX_BODY {
                return Err("The server's answer is too large".into());
            }
            raw.extend_from_slice(&chunk);
        }
        let body: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(body.get("data").cloned().unwrap_or(Value::Null));
        }
        let mut msg = body["message"].as_str().unwrap_or("").trim().to_string();
        if let Some(errs) = body["errors"].as_object() {
            for (k, v) in errs {
                msg += &format!(" {k}: {}", v.as_str().unwrap_or("invalid").trim());
            }
        }
        if msg.is_empty() {
            msg = if status.as_u16() == 401 { "authentication failed; check the token".into() } else { "request failed".into() };
        }
        Err(format!("{}: {}", status.as_u16(), msg.trim()))
    }
}

/// Proxmox reads uploads with its own parser, which wants exactly this order: the options, then the file.
fn upload_parts(boundary: &str, content: &str, name: &str) -> (String, String) {
    (
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"content\"\r\n\r\n{content}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"filename\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"),
        format!("\r\n--{boundary}--\r\n"),
    )
}

impl Pve {
    /// Sends a file without reading it into memory. `content` and `name` must be checked already.
    pub async fn upload(&self, path: &str, content: &str, name: &str, file: &std::path::Path, progress: impl Fn(u64, u64) + Send + 'static) -> Res<Value> {
        let open = |e: std::io::Error| format!("{}: {e}", file.display());
        let f = tokio::fs::File::open(file).await.map_err(open)?;
        let size = f.metadata().await.map_err(open)?.len();
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
        let boundary = format!("quorate-{nanos:x}-{:x}", std::process::id());
        let (before, after) = upload_parts(&boundary, content, name);
        let length = before.len() as u64 + size + after.len() as u64;
        let data = stream::try_unfold((f, 0u64), move |(mut f, done)| {
            progress(done, size);
            async move {
                let mut buf = vec![0; 256 << 10];
                let n = f.read(&mut buf).await?;
                buf.truncate(n);
                Ok::<_, std::io::Error>((n > 0).then_some((buf, (f, done + n as u64))))
            }
        });
        let body = stream::iter([Ok(before.into_bytes())]).chain(data).chain(stream::iter([Ok(after.into_bytes())]));
        let req = self.http.post(format!("{}/api2/json{path}", self.base))
            .timeout(Duration::from_secs(24 * 3600)) // the usual limit covers the whole request
            .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
            .header(header::CONTENT_LENGTH, length)
            .body(reqwest::Body::wrap_stream(body));
        Self::answer(req.send().await.map_err(describe)?).await
    }
}

fn name_ok(s: &str) -> bool {
    !s.is_empty() && s.len() < 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn guest_path(node: &str, kind: &str, vmid: u32) -> Res<String> {
    if !name_ok(node) || !matches!(kind, "qemu" | "lxc") {
        return Err("Invalid guest".into());
    }
    Ok(format!("/nodes/{node}/{kind}/{vmid}"))
}

pub fn check_action(kind: &str, action: &str) -> Res<()> {
    match (kind, action) {
        (_, "start" | "shutdown" | "stop" | "reboot") | ("qemu", "reset" | "suspend" | "hibernate" | "resume") => Ok(()),
        _ => Err(format!("Unsupported action: {action}")),
    }
}

pub fn check_snapshot(name: &str) -> Res<()> {
    let ok = name_ok(name) && name.len() >= 2 && name.len() <= 40
        && name.as_bytes()[0].is_ascii_alphabetic() && name != "current";
    ok.then_some(()).ok_or_else(|| "Snapshot names start with a letter and use 2-40 letters, digits, - or _".into())
}

pub fn node_path(node: &str) -> Res<String> {
    name_ok(node).then(|| format!("/nodes/{node}")).ok_or_else(|| "Invalid node".into())
}

/// Storage IDs and systemd unit names; both may contain dots.
pub fn check_id(s: &str) -> Res<()> {
    let ok = s.starts_with(|c: char| c.is_ascii_alphanumeric())
        && s.len() < 64 && !s.contains("..")
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.@".contains(&b));
    ok.then_some(()).ok_or_else(|| format!("Invalid name: {s}"))
}

/// Turns the UI's options into a form, refusing any that are not on the list.
pub fn pick(set: std::collections::BTreeMap<String, String>, allowed: &[&'static str]) -> Res<Vec<(&'static str, String)>> {
    set.into_iter()
        .map(|(k, v)| allowed.iter().find(|a| **a == k).map(|a| (*a, v)).ok_or_else(|| format!("\"{k}\" can't be set here")))
        .collect()
}

/// Security groups, IP sets and aliases.
pub fn check_fw_name(s: &str) -> Res<()> {
    (name_ok(s) && s.len() > 1 && s.as_bytes()[0].is_ascii_alphabetic()).then_some(())
        .ok_or_else(|| "Names start with a letter and use at least 2 letters, digits, - or _".into())
}

/// Pools can be nested, as in a/b.
pub fn check_pool(s: &str) -> Res<()> {
    s.split('/').try_for_each(check_id)
}

pub fn check_format(s: &str) -> Res<()> {
    matches!(s, "raw" | "qcow2" | "vmdk").then_some(()).ok_or_else(|| "Unsupported disk format".into())
}

/// A file on a storage: a backup, ISO or container template. Never a guest's disk.
/// Proxmox takes the slashes in the name as they are.
pub fn check_volume(volid: &str) -> Res<()> {
    let ok = volid.len() < 512 && !volid.contains("..") && !volid.contains("//") && !volid.contains("/./")
        && volid.split_once(':').is_some_and(|(s, name)| {
            check_id(s).is_ok()
                && ["backup/", "iso/", "vztmpl/"].iter().any(|t| name.strip_prefix(t).is_some_and(|n| !n.is_empty()))
                && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"/-_.:+@~".contains(&b))
        });
    ok.then_some(()).ok_or_else(|| "Quorate can't handle a file with that name".into())
}

pub fn check_upid(s: &str) -> Res<()> {
    let ok = s.starts_with("UPID:") && s.len() < 256 && !s.contains("..")
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b":@!._+~-".contains(&b));
    ok.then_some(()).ok_or_else(|| "Invalid task".into())
}

/// The reads the UI makes, and nothing else. A token may allow far more, such as
/// reading files inside guests, and the web view has no business asking for it.
pub fn check_get(path: &str) -> Res<()> {
    let (p, query) = path.split_once('?').unwrap_or((path, ""));
    let seg: Vec<&str> = p.split('/').skip(1).collect();
    let ok = match seg.as_slice() {
        ["cluster", "resources" | "tasks" | "status" | "nextid" | "backup" | "replication"] => true,
        ["cluster", "ha", "status", "current"] | ["cluster", "ha", "resources" | "rules"] | ["cluster", "mapping", "usb" | "pci"] | ["pools"] => true,
        ["cluster", "firewall", rest @ ..] => match rest {
            ["rules" | "options" | "aliases" | "ipset" | "groups" | "macros" | "refs"] => true,
            ["ipset" | "groups", name] => check_fw_name(name).is_ok(),
            _ => false,
        },
        // What this token itself may do; the query names an ACL path.
        ["access", "permissions"] => return query.strip_prefix("path=/").is_some_and(|p| p.split('/').all(|s| check_id(s).is_ok()))
            .then_some(()).ok_or_else(|| "Invalid permission path".into()),
        ["nodes", n, rest @ ..] if name_ok(n) => match rest {
            ["status" | "services" | "network" | "journal" | "tasks" | "rrddata" | "storage" | "aplinfo" | "replication"] => true,
            ["apt", "update"] | ["disks", "list"] | ["vzdump", "defaults"] => true,
            ["firewall", "rules" | "options" | "log"] => true,
            ["qemu" | "lxc", id, "firewall", what @ ..] if id.parse::<u32>().is_ok() => match what {
                ["rules" | "options" | "aliases" | "ipset" | "refs" | "log"] => true,
                ["ipset", name] => check_fw_name(name).is_ok(),
                _ => false,
            },
            ["storage", s, "content"] => check_id(s).is_ok(),
            ["tasks", t, "status" | "log"] => check_upid(t).is_ok(),
            ["qemu" | "lxc", id, what @ ..] if id.parse::<u32>().is_ok() => {
                matches!(what, ["rrddata" | "config" | "snapshot" | "interfaces" | "feature"] | ["agent", "network-get-interfaces"])
            }
            _ => false,
        },
        _ => false,
    };
    let query_ok = query.bytes().all(|b| b.is_ascii_alphanumeric() || b"=&-_.".contains(&b));
    (p.starts_with('/') && ok && query_ok).then_some(()).ok_or_else(|| "Quorate does not read that path".into())
}

/// A guest option, as opposed to a request parameter that changes what the call does.
pub fn check_option(k: &str) -> Res<()> {
    let ok = k.starts_with(|c: char| c.is_ascii_lowercase())
        && k.len() < 40
        && k.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
        && !matches!(k, "digest" | "delete" | "revert" | "force" | "skiplock" | "node" | "vmid" | "background_delay"
            | "import-working-storage" | "lock" | "parent" | "snaptime" | "snapstate" | "meta" | "lxc" | "vmstate" | "runningmachine" | "runningcpu");
    ok.then_some(()).ok_or_else(|| format!("\"{k}\" can't be changed here"))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::AsyncWriteExt;

    /// One-response TLS server. Returns address, fingerprint and the requests it saw.
    pub async fn server(status: &'static str, body: &'static str) -> (String, String, Arc<Mutex<Vec<String>>>) {
        let ck = rcgen::generate_simple_self_signed(vec!["other.example".into()]).unwrap();
        let der = ck.cert.der().clone();
        let fp = tls::fingerprint(&der);
        let key = rustls::pki_types::PrivatePkcs8KeyDer::from(ck.key_pair.serialize_der());
        let cfg = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions().unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![der], key.into()).unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(cfg));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = format!("https://{}", l.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(vec![]));
        let log = seen.clone();
        tokio::spawn(async move {
            while let Ok((s, _)) = l.accept().await {
                let Ok(mut s) = acceptor.accept(s).await else { continue };
                // The whole request, as a client still sending when we hang up gets an error instead of the answer.
                let (mut req, mut buf) = (String::new(), vec![0; 8192]);
                loop {
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    req += &String::from_utf8_lossy(&buf[..n]);
                    let length = |head: &str| head.to_lowercase().split("content-length: ").nth(1).map_or(0, |l| l.lines().next().unwrap().parse().unwrap());
                    if n == 0 || req.split_once("\r\n\r\n").is_some_and(|(head, body)| body.len() >= length(head)) {
                        break;
                    }
                }
                log.lock().unwrap().push(req);
                let r = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = s.write_all(r.as_bytes()).await;
                let _ = s.shutdown().await;
            }
        });
        (addr, fp, seen)
    }

    #[test]
    fn urls() {
        assert_eq!(normalize_url("pve.lab").unwrap(), "https://pve.lab:8006");
        assert_eq!(normalize_url("https://pve.lab:443/#v1").unwrap(), "https://pve.lab:443");
        assert_eq!(normalize_url("[2001:db8::1]").unwrap(), "https://[2001:db8::1]:8006");
        for u in ["pve.lab", "https://pve.lab:443", "https://pve.lab:9000/x", "[2001:db8::1]:443"] {
            let once = normalize_url(u).unwrap();
            assert_eq!(normalize_url(&once).unwrap(), once);
        }
        assert_eq!(normalize_url("https://pve.lab:9000/x").unwrap(), "https://pve.lab:9000");
        assert!(normalize_url("http://pve.lab").is_err());
        assert!(normalize_url("https://a:b@pve.lab").is_err());
    }

    #[test]
    fn validation() {
        assert!(guest_path("n1", "qemu", 100).is_ok());
        assert!(guest_path("n1/../x", "qemu", 100).is_err());
        assert!(guest_path("n1", "storage", 100).is_err());
        assert!(check_action("lxc", "reset").is_err());
        assert!(check_snapshot("current").is_err());
        assert!(check_snapshot("a/b").is_err());
        assert!(check_snapshot("pre-upgrade").is_ok());
        assert!(node_path("n1/x").is_err());
        assert!(check_id("local-lvm").is_ok() && check_id("pveproxy.service").is_ok());
        assert!(check_id("a/b").is_err() && check_id("..").is_err() && check_id("a?b").is_err());
        assert!(check_upid("UPID:n1:0001:0002:0003:vzdump:100:u@pve!t:").is_ok());
        assert!(check_upid("UPID:n1/../../x").is_err());
        for ok in ["nfs:backup/vzdump-qemu-100-2026_12_29-02_30_00.vma.zst", "pbs:backup/vm/100/2026-12-29T02:30:00Z", "local:iso/debian-13.iso"] {
            assert!(check_volume(ok).is_ok(), "{ok}");
        }
        for bad in ["local-lvm:vm-100-disk-0", "local:100/vm-100-disk-0.qcow2", "/etc/passwd", "nfs:backup/../x", "nfs:backup/a?b=c", "nfs:backup/%2e", "nfs:backup/", "nfs:backup//x"] {
            assert!(check_volume(bad).is_err(), "{bad}");
        }
        assert!(check_option("net0").is_ok() && check_option("scsi1").is_ok());
        for bad in ["vmstate", "skiplock", "force", "digest", "delete", "a=b", "A", ""] {
            assert!(check_option(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn probe_reports_untrusted_without_sending_a_request() {
        let (url, fp, seen) = server("200 OK", "{}").await;
        let p = probe(&url).await.unwrap();
        assert_eq!(p.trust, Trust::Pin(fp));
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn pin_accepts_match_and_sends_token() {
        let (url, fp, seen) = server("200 OK", r#"{"data":[1]}"#).await;
        let c = Pve::new(&url, "u@pam!t", "s3cret", &Trust::Pin(fp)).unwrap();
        assert_eq!(c.call(Method::GET, "/version", &[]).await.unwrap(), serde_json::json!([1]));
        assert!(seen.lock().unwrap()[0].contains("PVEAPIToken=u@pam!t=s3cret"));
    }

    #[tokio::test]
    async fn wrong_pin_never_leaks_the_token() {
        let (url, _, seen) = server("200 OK", "{}").await;
        let c = Pve::new(&url, "u@pam!t", "s3cret", &Trust::Pin("00:".repeat(32))).unwrap();
        let e = c.call(Method::GET, "/version", &[]).await.unwrap_err();
        assert!(e.contains("certificate changed"), "{e}");
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn reads_are_limited_to_what_the_ui_uses() {
        for ok in ["/nodes/n1/network?type=any_bridge", "/cluster/ha/rules", "/cluster/firewall/groups/web", "/nodes/n1/firewall/log?since=1&limit=5000", "/nodes/n1/qemu/100/firewall/ipset/lan", "/cluster/mapping/usb", "/cluster/replication", "/nodes/n1/aplinfo", "/pools", "/nodes/n1/storage?format=1", "/nodes/n1/qemu/100/feature?feature=copy&snapname=a-1", "/nodes/n1/storage/local/content?content=iso", "/nodes/n1/vzdump/defaults?storage=nas.main", "/access/permissions?path=/storage/nfs-backup", "/cluster/resources", "/nodes/n1/tasks?limit=100&vmid=5", "/nodes/n1/qemu/100/agent/network-get-interfaces",
            "/nodes/n1/storage/local-lvm/content?content=backup&vmid=1", "/nodes/n1/tasks/UPID:n1:01:02:03:vzdump:100:u@pve!t:/log?start=0&limit=5000"] {
            assert!(check_get(ok).is_ok(), "{ok}");
        }
        for bad in ["/nodes/n1/qemu/100/agent/file-read?file=/etc/shadow", "/access/users", "/access/permissions", "/access/permissions?path=/a&userid=root@pam", "/%2e%2e/%2e%2e/pve2/x", "/.\t./.\n./novnc",
            "/nodes/../cluster/resources", "/nodes/n1/qemu/100/../../x", "cluster/resources", "/cluster/resources/", "/nodes/n1/status?a=%0a", ""] {
            assert!(check_get(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn escapes_and_oversized_answers_are_refused() {
        let (url, fp, seen) = server("200 OK", Box::leak(" ".repeat(MAX_BODY + 1).into_boxed_str())).await;
        let c = Pve::new(&url, "u@pam!t", "x", &Trust::Pin(fp)).unwrap();
        for bad in ["/%2e%2e/x", "/.\t./x", "/a\\b", "/./x"] {
            assert_eq!(c.call(Method::GET, bad, &[]).await.unwrap_err(), "Invalid API path");
        }
        assert!(seen.lock().unwrap().is_empty());
        assert!(c.call(Method::GET, "/version", &[]).await.unwrap_err().contains("too large"));
    }

    #[tokio::test]
    async fn api_errors_are_readable() {
        let (url, fp, _) = server("400 Bad Request", r#"{"message":"Parameter verification failed.\n","errors":{"target":"no such node"}}"#).await;
        let c = Pve::new(&url, "u@pam!t", "x", &Trust::Pin(fp)).unwrap();
        let e = c.call(Method::POST, "/x", &[]).await.unwrap_err();
        assert_eq!(e, "400: Parameter verification failed. target: no such node");
    }

    /// QUORATE_LIVE=host1,host2 cargo test -- --ignored   (no credentials needed)
    #[tokio::test]
    #[ignore]
    async fn live_probe() {
        for h in std::env::var("QUORATE_LIVE").unwrap().split(',') {
            let p = probe(h).await.unwrap();
            println!("{} {:?}", p.url, p.trust);
            // A made-up token must be rejected by the server, over a verified connection.
            let c = Pve::new(&p.url, "nobody@pve!none", "00000000-0000-0000-0000-000000000000", &p.trust).unwrap();
            let e = c.call(Method::GET, "/version", &[]).await.unwrap_err();
            println!("  bogus token -> {e}");
            assert!(e.starts_with("401"));
            let c = Pve::new(&p.url, "nobody@pve!none", "x", &Trust::Name("wrong.example".into())).unwrap();
            let e = c.call(Method::GET, "/version", &[]).await.unwrap_err();
            println!("  wrong name  -> {e}");
            assert!(!e.starts_with("401"), "must fail before HTTP");
        }
    }

    #[tokio::test]
    async fn upload_streams_the_file_in_proxmox_order() {
        let (url, fp, seen) = server("200 OK", r#"{"data":"UPID:x"}"#).await;
        let file = std::env::temp_dir().join(format!("quorate-test-{}.iso", std::process::id()));
        std::fs::write(&file, b"CONTENTS").unwrap();
        let told = Arc::new(Mutex::new(vec![]));
        let t = told.clone();
        let r = Pve::new(&url, "u@pve!t", "s", &Trust::Pin(fp)).unwrap().upload("/nodes/n1/storage/local/upload", "iso", "a.iso", &file, move |d, s| t.lock().unwrap().push((d, s))).await;
        std::fs::remove_file(&file).unwrap();
        assert_eq!(r.unwrap(), "UPID:x");
        assert_eq!(*told.lock().unwrap(), [(0, 8), (8, 8)]);
        let req = seen.lock().unwrap().join("");
        assert!(req.starts_with("POST /api2/json/nodes/n1/storage/local/upload ") && !req.to_lowercase().contains("transfer-encoding"), "{req}");
        let (head, body) = req.split_once("\r\n\r\n").unwrap();
        let b = head.split("boundary=").nth(1).unwrap().lines().next().unwrap();
        let (before, after) = upload_parts(b, "iso", "a.iso");
        assert_eq!(body, format!("{before}CONTENTS{after}"));
    }
}
