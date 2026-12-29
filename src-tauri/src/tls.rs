//! Certificate handling. Three levels of trust, strictest first:
#![allow(deprecated)] // only the ring provider constructor
//! the system CAs; the system CAs but for another host name; an exact SHA-256 pin.
use rustls::client::WebPkiServerVerifier;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{ring, verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, ClientConfig, DigitallySignedStruct, Error, SignatureScheme};
use rustls::RootCertStore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};

pub fn fingerprint(der: &[u8]) -> String {
    let hex: Vec<String> = Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect();
    hex.join(":")
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", content = "value", rename_all = "lowercase")]
pub enum Trust {
    System,
    /// Full CA validation, but against this name. Survives certificate renewals.
    Name(String),
    /// Exactly this certificate, for self-signed servers.
    Pin(String),
}

pub type Seen = Arc<Mutex<Option<Trust>>>;

/// The certificate's first DNS name for which it passes full CA validation.
fn valid_name(ca: &WebPkiServerVerifier, cert: &CertificateDer<'_>, chain: &[CertificateDer<'_>], now: UnixTime) -> Option<String> {
    use x509_parser::prelude::*;
    let (_, x) = X509Certificate::from_der(cert).ok()?;
    let san = x.subject_alternative_name().ok()??;
    san.value.general_names.iter().find_map(|n| {
        let GeneralName::DNSName(d) = n else { return None };
        let name = ServerName::try_from(d.to_string()).ok()?;
        ca.verify_server_cert(cert, chain, &name, &[], now).ok()?;
        Some(d.to_string())
    })
}

#[derive(Debug)]
enum Mode {
    Pin(String),
    /// Records the certificate, then aborts the handshake: nothing is ever sent.
    Capture(Arc<WebPkiServerVerifier>, Seen),
    Name(Arc<WebPkiServerVerifier>, ServerName<'static>),
}

#[derive(Debug)]
struct Verifier {
    mode: Mode,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for Verifier {
    fn verify_server_cert(
        &self,
        cert: &CertificateDer<'_>,
        chain: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let actual = fingerprint(cert);
        match &self.mode {
            Mode::Pin(want) if want.eq_ignore_ascii_case(&actual) => Ok(ServerCertVerified::assertion()),
            Mode::Pin(_) => Err(Error::General(format!(
                "certificate changed: server now presents {actual}"
            ))),
            Mode::Name(ca, name) => ca.verify_server_cert(cert, chain, name, ocsp, now),
            Mode::Capture(ca, seen) => {
                *seen.lock().unwrap() = Some(valid_name(ca, cert, chain, now).map_or(Trust::Pin(actual), Trust::Name));
                Err(Error::InvalidCertificate(CertificateError::ApplicationVerificationFailure))
            }
        }
    }
    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(m, c, d, &self.provider.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(m, c, d, &self.provider.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

fn config(mode: Mode) -> ClientConfig {
    let provider = Arc::new(ring::default_provider());
    ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("ring supports the default TLS versions")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Verifier { mode, provider }))
        .with_no_client_auth()
}

fn roots() -> Arc<RootCertStore> {
    let mut roots = RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    Arc::new(roots)
}

/// Same trust rules for console WebSockets, which don't go through the HTTP client.
pub fn websocket(t: &Trust) -> Result<ClientConfig, String> {
    if let Some(cfg) = for_trust(t)? {
        return Ok(cfg);
    }
    Ok(ClientConfig::builder_with_provider(Arc::new(ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(roots())
        .with_no_client_auth())
}

fn system_cas() -> Result<Arc<WebPkiServerVerifier>, String> {
    WebPkiServerVerifier::builder_with_provider(roots(), Arc::new(ring::default_provider()))
        .build()
        .map_err(|e| format!("System CA certificates: {e}"))
}

/// `None` means the HTTP client's own system validation applies.
pub fn for_trust(t: &Trust) -> Result<Option<ClientConfig>, String> {
    Ok(match t {
        Trust::System => None,
        Trust::Pin(fp) => Some(config(Mode::Pin(fp.clone()))),
        Trust::Name(n) => {
            let name = ServerName::try_from(n.clone()).map_err(|_| "Invalid certificate name")?;
            Some(config(Mode::Name(system_cas()?, name)))
        }
    })
}

pub fn capturing() -> Result<(ClientConfig, Seen), String> {
    let seen = Seen::default();
    Ok((config(Mode::Capture(system_cas()?, seen.clone())), seen))
}
