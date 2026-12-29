//! Consoles: relays a Proxmox console WebSocket to the UI. Tickets stay on this side.
use crate::pve::{Pve, Res};
use futures_util::{SinkExt, StreamExt};
use reqwest::{header, Method, Url};
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, sync::{Arc, Mutex}, time::Duration};
use tokio::{net::TcpStream, sync::mpsc, time::timeout};
use tokio_tungstenite::{
    connect_async_tls_with_config, tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message}, Connector, MaybeTlsStream, WebSocketStream,
};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
const WAIT: Duration = Duration::from_secs(10);

#[derive(Default)]
pub struct Consoles {
    next: u32,
    open: HashMap<u32, mpsc::Sender<Vec<u8>>>,
}
pub type Shared = Arc<Mutex<Consoles>>;

#[derive(Serialize)]
pub struct Opened {
    pub id: u32,
    /// One-time VNC password, only for graphical consoles.
    pub password: Option<String>,
}

pub enum Event {
    Data(Vec<u8>),
    Closed(String),
}

fn field(v: &Value, k: &str) -> Res<String> {
    match &v[k] {
        Value::String(s) => Ok(s.clone()),
        Value::Number(n) => Ok(n.to_string()),
        _ => Err(format!("Proxmox did not return a console {k}")),
    }
}

/// `path` is a validated guest or node path. `vnc` picks the graphical console.
async fn connect(pve: &Pve, path: &str, vnc: bool) -> Res<(Socket, Vec<u8>, Option<String>)> {
    let info = if vnc {
        pve.call(Method::POST, &format!("{path}/vncproxy"), &[("websocket", "1".into()), ("generate-password", "1".into())]).await?
    } else {
        pve.call(Method::POST, &format!("{path}/termproxy"), &[]).await?
    };
    let ticket = field(&info, "ticket")?;
    let mut url = Url::parse(&format!("{}/api2/json{path}/vncwebsocket", pve.base)).map_err(|e| e.to_string())?;
    url.set_scheme("wss").map_err(|_| "Invalid address")?;
    url.query_pairs_mut().append_pair("port", &field(&info, "port")?).append_pair("vncticket", &ticket);

    let mut req = url.as_str().into_client_request().map_err(|e| e.to_string())?;
    req.headers_mut().insert(header::AUTHORIZATION, pve.auth.clone());
    req.headers_mut().insert(header::SEC_WEBSOCKET_PROTOCOL, header::HeaderValue::from_static("binary"));
    let tls = Connector::Rustls(Arc::new(crate::tls::websocket(&pve.trust)?));
    let limits = WebSocketConfig::default().max_message_size(Some(8 << 20)).max_frame_size(Some(8 << 20));
    let (mut ws, _) = timeout(WAIT, connect_async_tls_with_config(req, Some(limits), true, Some(tls)))
        .await
        .map_err(|_| "Timed out opening the console")?
        .map_err(|e| format!("Console: {e}"))?;

    if vnc {
        return Ok((ws, vec![], Some(field(&info, "password")?)));
    }
    // termproxy wants "user:ticket" first, and answers "OK" before any output.
    let hello = format!("{}:{ticket}\n", field(&info, "user")?);
    ws.send(Message::binary(hello.into_bytes())).await.map_err(|e| e.to_string())?;
    let mut buf = vec![];
    while buf.len() < 2 {
        match timeout(WAIT, ws.next()).await {
            Ok(Some(Ok(m @ (Message::Binary(_) | Message::Text(_))))) => buf.extend_from_slice(&m.into_data()),
            Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => {}
            _ => return Err("Proxmox refused the console login. API tokens need a recent Proxmox VE 9 for this.".into()),
        }
    }
    if !buf.starts_with(b"OK") {
        return Err("Proxmox refused the console login".into());
    }
    Ok((ws, buf.split_off(2), None))
}

pub async fn open(shared: Shared, pve: Pve, path: String, vnc: bool, emit: impl Fn(Event) -> bool + Send + 'static) -> Res<Opened> {
    let (ws, first, password) = connect(&pve, &path, vnc).await?;
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(64);
    let id = {
        let mut c = shared.lock().unwrap();
        c.next += 1;
        let id = c.next;
        c.open.insert(id, tx);
        id
    };
    tokio::spawn(async move {
        let (mut out, mut inp) = ws.split();
        let mut alive = first.is_empty() || emit(Event::Data(first));
        let mut why = String::from("Disconnected");
        while alive {
            tokio::select! {
                m = rx.recv() => match m {
                    // A server that stops reading must not keep the console alive.
                    Some(b) => match timeout(WAIT, out.send(Message::binary(b))).await {
                        Ok(Ok(())) => {}
                        Ok(Err(e)) => { why = e.to_string(); break }
                        Err(_) => { why = "The server stopped responding".into(); break }
                    },
                    None => break, // closed by the UI
                },
                m = inp.next() => match m {
                    Some(Ok(m @ (Message::Binary(_) | Message::Text(_)))) => alive = emit(Event::Data(m.into_data().to_vec())),
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(e)) => { why = e.to_string(); break }
                },
            }
        }
        let _ = timeout(Duration::from_secs(2), out.close()).await;
        shared.lock().unwrap().open.remove(&id);
        emit(Event::Closed(why));
    });
    Ok(Opened { id, password })
}

pub async fn send(shared: &Shared, id: u32, data: Vec<u8>) -> Res<()> {
    let tx = shared.lock().unwrap().open.get(&id).cloned().ok_or("Console is closed")?;
    tx.send(data).await.map_err(|_| "Console is closed".into())
}

pub fn close(shared: &Shared, id: u32) {
    shared.lock().unwrap().open.remove(&id);
}

pub fn close_all(shared: &Shared) {
    shared.lock().unwrap().open.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tls::{self, Trust};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Speaks just enough of the Proxmox API for a terminal: termproxy, the socket, login, echo.
    async fn server(accept_login: bool) -> (String, String, Arc<Mutex<Vec<String>>>) {
        let ck = rcgen::generate_simple_self_signed(vec!["x.example".into()]).unwrap();
        let der = ck.cert.der().clone();
        let fp = tls::fingerprint(&der);
        let key = rustls::pki_types::PrivatePkcs8KeyDer::from(ck.key_pair.serialize_der());
        let cfg = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions().unwrap().with_no_client_auth().with_single_cert(vec![der], key.into()).unwrap();
        let acc = tokio_rustls::TlsAcceptor::from(Arc::new(cfg));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("https://{}", l.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(vec![]));
        let log = seen.clone();
        tokio::spawn(async move {
            // 1: the API call
            let mut s = acc.accept(l.accept().await.unwrap().0).await.unwrap();
            let mut b = [0; 4096];
            let n = s.read(&mut b).await.unwrap();
            log.lock().unwrap().push(String::from_utf8_lossy(&b[..n]).into());
            let body = r#"{"data":{"port":5900,"ticket":"PVEVNC:a+b/c==","user":"u@pve!t"}}"#;
            s.write_all(format!("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
            // 2: the WebSocket
            let s = acc.accept(l.accept().await.unwrap().0).await.unwrap();
            let l2 = log.clone();
            #[allow(clippy::result_large_err)]
            let mut ws = tokio_tungstenite::accept_hdr_async(s, move |r: &tokio_tungstenite::tungstenite::handshake::server::Request, mut resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                l2.lock().unwrap().push(format!("{} {:?}", r.uri(), r.headers().get("authorization")));
                resp.headers_mut().insert("sec-websocket-protocol", "binary".parse().unwrap());
                Ok(resp)
            }).await.unwrap();
            let hello = ws.next().await.unwrap().unwrap().into_data();
            log.lock().unwrap().push(String::from_utf8_lossy(&hello).into());
            if !accept_login { let _ = ws.close(None).await; return }
            ws.send(Message::binary(b"OKwelcome".to_vec())).await.unwrap();
            while let Some(Ok(Message::Binary(m))) = ws.next().await { ws.send(Message::binary(m)).await.unwrap(); }
            log.lock().unwrap().push("closed".into());
        });
        (url, fp, seen)
    }

    #[tokio::test]
    async fn terminal_login_relay_and_close() {
        let (url, fp, seen) = server(true).await;
        let pve = Pve::new(&url, "u@pve!t", "s3cret", &Trust::Pin(fp)).unwrap();
        let shared = Shared::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let o = open(shared.clone(), pve, "/nodes/n1".into(), false, move |e| tx.send(e).is_ok()).await.unwrap();
        assert!(matches!(rx.recv().await, Some(Event::Data(d)) if d == b"welcome"));
        send(&shared, o.id, b"0:2:hi".to_vec()).await.unwrap();
        assert!(matches!(rx.recv().await, Some(Event::Data(d)) if d == b"0:2:hi"));
        close(&shared, o.id);
        assert!(matches!(rx.recv().await, Some(Event::Closed(_))));
        assert!(send(&shared, o.id, vec![1]).await.is_err());
        let seen = seen.lock().unwrap();
        assert!(seen[0].starts_with("POST /api2/json/nodes/n1/termproxy "));
        assert!(seen[1].contains("/nodes/n1/vncwebsocket?port=5900&vncticket=PVEVNC%3Aa%2Bb%2Fc%3D%3D"), "{}", seen[1]);
        assert_eq!(seen[2], "u@pve!t:PVEVNC:a+b/c==\n");
    }

    #[tokio::test]
    async fn refused_login_is_reported() {
        let (url, fp, _) = server(false).await;
        let pve = Pve::new(&url, "u@pve!t", "x", &Trust::Pin(fp)).unwrap();
        let e = open(Shared::default(), pve, "/nodes/n1".into(), false, |_| true).await.err().unwrap();
        assert!(e.contains("refused"), "{e}");
    }
}
