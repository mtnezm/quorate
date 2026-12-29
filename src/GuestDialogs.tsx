import { useEffect, useState } from "react";
import { get, guest, guestPath, invoke, isGuest, running, title, type Resource } from "./api";
import { Modal } from "./Dialogs";
import { dec, enc } from "./Guest";
import { useApi } from "./hooks";
import { Needs, type Run } from "./ui";

interface Defaults { mode?: string; mailto?: string; "notification-mode"?: string; "notes-template"?: string; "prune-backups"?: string }

/** The same choices as the Backup window of the Proxmox web UI, starting from the node's own defaults. */
export function BackupNow({ r, stores, run, onClose }: { r: Resource; stores: Resource[]; run: Run; onClose: () => void }) {
  const [f, setF] = useState({ storage: stores[0]?.storage ?? "", mode: "snapshot", compress: "zstd", protect: false, notes: "{{guestname}}", notify: "notification-system", mailto: "", prune: false, detect: "" });
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const set = (x: Partial<typeof f>) => { setF((p) => ({ ...p, ...x })); setTouched((t) => new Set([...t, ...Object.keys(x)])); };
  const pbs = stores.find((s) => s.storage === f.storage)?.plugintype === "pbs", ct = r.type === "lxc";
  const { data: d } = useApi<Defaults>(r.cluster, `/nodes/${r.node}/vzdump/defaults?storage=${f.storage}`, 3600000);
  useEffect(() => {
    if (!d) return;
    const how = d["notification-mode"] && d["notification-mode"] !== "auto" ? d["notification-mode"] : d.mailto ? "legacy-sendmail" : "notification-system";
    const from = { mode: d.mode ?? "snapshot", mailto: d.mailto ?? "", notify: how, notes: d["notes-template"] ? dec(d["notes-template"]) : "{{guestname}}" };
    setF((p) => ({ ...p, ...Object.fromEntries(Object.entries(from).filter(([k]) => !touched.has(k))) }));
  }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const keep = d?.["prune-backups"], prunes = !!keep && !/keep-all=1/.test(keep);
  const submit = () => {
    onClose();
    run(`back up to ${f.storage}`, r, () => invoke("guest_backup", { cluster: r.cluster, node: r.node, vmid: r.vmid, options: { ...f, compress: pbs ? "zstd" : f.compress, notes: enc(f.notes), prune: f.prune && prunes, mailto: f.notify === "legacy-sendmail" ? f.mailto : "", detect: pbs && ct ? f.detect : "" } }));
  };
  return <Modal label="Back up now" onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
    <h2>Back up {title(r)} ({r.vmid})</h2>
    <div className="pair"><label>Storage<select value={f.storage} onChange={(e) => set({ storage: e.target.value, prune: false })}>{stores.map((s) => <option key={s.id}>{s.storage}</option>)}</select></label>
      <label>Compression<select disabled={pbs} value={pbs ? "zstd" : f.compress} onChange={(e) => set({ compress: e.target.value })}><option value="zstd">ZSTD (fast and good)</option><option value="lzo">LZO (fast)</option><option value="gzip">GZIP (good)</option><option value="0">None</option></select></label>
      <label>Mode<select value={f.mode} onChange={(e) => set({ mode: e.target.value })}><option value="snapshot">Snapshot</option><option value="suspend">Suspend</option><option value="stop">Stop</option></select></label>
      <label>Notification<select value={f.notify} onChange={(e) => set({ notify: e.target.value })}><option value="notification-system">Global settings</option><option value="legacy-sendmail">Email (sendmail)</option><option value="none">None</option></select></label></div>
    {running(r) && <p className={f.mode === "snapshot" ? "muted" : "error"}>{f.mode === "snapshot" ? "The guest keeps running." : f.mode === "suspend" ? "The guest is suspended for a while during the backup." : "The guest is shut down for the backup, then started again."}</p>}
    {f.notify === "legacy-sendmail" && <label>Send email to<input required value={f.mailto} onChange={(e) => set({ mailto: e.target.value })} /></label>}
    {pbs && ct && <label>Change detection<select value={f.detect} onChange={(e) => set({ detect: e.target.value })}><option value="">Default</option><option value="data">Data</option><option value="metadata">Metadata</option></select></label>}
    <label>Notes<textarea rows={2} maxLength={1000} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /><small>{"Can use {{cluster}}, {{guestname}}, {{node}} and {{vmid}}."}</small></label>
    <label className="check"><input type="checkbox" checked={f.protect} onChange={(e) => set({ protect: e.target.checked })} /> Protect it from being deleted</label>
    {prunes && <label className="check"><input type="checkbox" checked={f.prune} onChange={(e) => set({ prune: e.target.checked })} /> Then delete older backups of this guest <small>What {f.storage} keeps: {keep!.split(",").map((k) => k.replace("keep-", "").replace("=", " ")).join(", ")}</small></label>}
    <Needs cluster={r.cluster} path={`/storage/${f.storage}`} priv="Datastore.AllocateSpace" why="Proxmox will refuse this backup." />
    <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!f.storage}>Back up</button></footer></form></Modal>;
}

/** Disks that go with the guest: not CD images, bind mounts or raw devices, which Proxmox leaves alone. */
export const ownDisks = (c: Record<string, unknown>) => Object.entries(c).filter(([k, v]) => /^((ide|sata|scsi|virtio|efidisk|tpmstate|unused|mp)\d+|rootfs)$/.test(k) && typeof v === "string" && !/media=cdrom/.test(v) && /^[^/,]+:/.test(v.replace(/^(file|volume)=/, "")))
  .map(([k, v]) => { const [name, ...opts] = String(v).split(","), size = opts.find((o) => o.startsWith("size="))?.slice(5); return `${k}: ${name.replace(/^(file|volume)=/, "")}${size ? ` (${size})` : ""}`; });

export const cantDelete = (r: Resource) => (!isGuest(r) ? "Not a guest" : r.template || r.status === "stopped" ? "" : "Stop it first");
export function DeleteGuest({ r, where, run, onClose }: { r: Resource; where: string; run: Run; onClose: () => void }) {
  const [c, setC] = useState<Record<string, unknown>>(), [error, setError] = useState(""), [typed, setTyped] = useState(""), [purge, setPurge] = useState(false), [strays, setStrays] = useState(false);
  useEffect(() => { get<Record<string, unknown>>(r.cluster, `${guestPath(r)}/config`).then(setC, (e) => setError(String(e))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const disks = c ? ownDisks(c) : [], locked = Number(c?.protection) === 1, blocked = locked ? "Protection is on for this guest. Remove the \"protection\" line in its Config first." : cantDelete(r) && `${title(r)} is ${r.status}. Stop it first.`;
  return <Modal label="Delete guest" onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); onClose(); run("delete", r, () => invoke("guest_delete", { ...guest(r), purge, strays })); }}>
    <h2>Delete {title(r)}?</h2><p>{r.type === "qemu" ? "VM" : "Container"} <b>{r.vmid}</b> in {where} will be destroyed, with its snapshots, permissions, firewall rules and disks. This can't be undone. Its backups are kept.</p>
    {disks.length > 0 && <ul className="disks">{disks.map((x) => <li key={x}>{x}</li>)}</ul>}{error && <p className="error">Could not list its disks. {error}</p>}
    <label className="check"><input type="checkbox" checked={purge} onChange={(e) => setPurge(e.target.checked)} /> Also remove it from backup jobs, replication and HA</label>
    <label className="check"><input type="checkbox" checked={strays} onChange={(e) => setStrays(e.target.checked)} /> Also delete disks with ID {r.vmid} that its config doesn't list, on every storage</label>
    <Needs cluster={r.cluster} path={`/vms/${r.vmid}`} priv="VM.Allocate" why="Proxmox will refuse this." />
    {blocked ? <p className="error">{blocked}</p> : <label>Type {r.vmid} to confirm<input autoFocus autoComplete="off" inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>}
    <footer><button type="button" onClick={onClose}>Cancel</button><button className="danger" disabled={!!blocked || typed.trim() !== String(r.vmid)}>Delete permanently</button></footer></form></Modal>;
}
