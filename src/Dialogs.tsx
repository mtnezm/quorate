import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke, type Cluster, type Probe } from "./api";

export function Modal({ children, onClose, label, wide }: { children: ReactNode; onClose: () => void; label: string; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} className={wide ? "wide" : ""} aria-label={label} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => e.target === ref.current && onClose()}><div className="modal">{children}</div></dialog>;
}

export function Confirm({ title, text, ok, onOk, onClose }: { title: string; text: string; ok: string; onOk: () => void; onClose: () => void }) {
  return <Modal label={title} onClose={onClose}><h2>{title}</h2><p>{text}</p><footer><button autoFocus onClick={onClose}>Cancel</button><button className="danger" onClick={() => { onClose(); onOk(); }}>{ok}</button></footer></Modal>;
}

export function AddCluster({ onAdded, onClose }: { onAdded: (c: Cluster) => void; onClose: () => void }) {
  const [f, setF] = useState({ name: "", url: "", tokenId: "", secret: "" });
  const [probe, setProbe] = useState<Probe>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const field = (k: keyof typeof f, label: string, placeholder: string, type = "text") =>
    <label>{label}<input required type={type} autoComplete="off" spellCheck={false} placeholder={placeholder} value={f[k]} onChange={(e) => { setF({ ...f, [k]: e.target.value }); if (k === "url") setProbe(undefined); }} /></label>;
  const submit = async () => {
    setBusy(true); setError("");
    try {
      const p = probe ?? (await invoke<Probe>("probe", { url: f.url }));
      if (!probe && p.trust.mode !== "system") { setProbe(p); return; } // ask first
      onAdded(await invoke<Cluster>("add_cluster", { ...f, url: p.url, trust: p.trust }));
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  return <Modal label="Add cluster" onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
    <h2>Add cluster</h2><fieldset disabled={busy}>
    {field("name", "Name", "homelab")}{field("url", "Address", "pve.example.org:8006")}{field("tokenId", "API token ID", "quorate@pve!desktop")}{field("secret", "Token secret", "xxxxxxxx-xxxx-…", "password")}</fieldset>
    <p className="muted">Create one in Proxmox under Datacenter → Permissions → API Tokens. The secret is stored in your system keyring.</p>
    {probe?.trust.mode === "name" && <div className="notice">{probe.url} has a valid certificate, but for <b>{probe.trust.value}</b>. Continue only if that is the server you meant. Quorate will require that name from now on.</div>}
    {probe?.trust.mode === "pin" && <div className="notice">No trusted authority vouches for the certificate of {probe.url}. Compare its SHA-256 fingerprint with the one in Proxmox under Node → Certificates:<code>{probe.trust.value}</code></div>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Connecting…" : probe ? "Trust and add" : "Add"}</button></footer>
  </form></Modal>;
}

export interface Command { label: string; hint: string; run: () => void }
export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState(""), [i, setI] = useState(0);
  const hits = useMemo(() => { const w = q.toLowerCase().split(/\s+/).filter(Boolean); return commands.filter((c) => w.every((x) => `${c.label} ${c.hint}`.toLowerCase().includes(x))).slice(0, 12); }, [q, commands]);
  const at = Math.min(i, Math.max(0, hits.length - 1));
  const go = (c?: Command) => { if (c) { onClose(); c.run(); } };
  return <Modal label="Command palette" onClose={onClose}><div className="palette">
    <input autoFocus placeholder="Find a guest, node or action…" aria-label="Search commands" value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} onKeyDown={(e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(at + 1, hits.length - 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(at - 1, 0)); }
      if (e.key === "Enter") { e.preventDefault(); go(hits[at]); }
    }} />
    {hits.map((c, n) => <button key={n} className={n === at ? "hit on" : "hit"} onMouseMove={() => setI(n)} onClick={() => go(c)}>{c.label}<small>{c.hint}</small></button>)}
    {!hits.length && <p className="muted">Nothing matches.</p>}</div></Modal>;
}
