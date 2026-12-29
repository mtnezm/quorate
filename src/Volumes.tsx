import { createContext, useContext, useEffect, useState } from "react";
import { bytes, get, invoke, isGuest, running, title, when, type Resource } from "./api";
import { Modal } from "./Dialogs";
import { Table, type Col } from "./Table";
import { Needs, type Run } from "./ui";

export const Everything = createContext<Resource[]>([]);
export interface Volume { volid: string; content?: string; subtype?: string; vmid?: number; size?: number; ctime?: number; notes?: string; protected?: number }

const short = (v: Volume) => v.volid.slice(v.volid.indexOf(":") + 1).replace(/^(backup|iso|vztmpl)\//, "");
/** Which kind of guest a backup holds. File names on NFS and local storage, paths on a Backup Server. */
export const kindOf = (v: Volume): "qemu" | "lxc" | undefined =>
  v.subtype === "qemu" || v.subtype === "lxc" ? v.subtype : /vzdump-qemu-|backup\/vm\//.test(v.volid) ? "qemu" : /vzdump-(lxc|openvz)-|backup\/ct\//.test(v.volid) ? "lxc" : undefined;

function Restore({ v, at, run, onClose }: { v: Volume; at: Resource; run: Run; onClose: () => void }) {
  const all = useContext(Everything), kind = kindOf(v)!;
  const here = all.filter((r) => r.cluster === at.cluster);
  const reach = new Set(here.filter((r) => r.type === "storage" && r.storage === at.storage).map((r) => r.node!));
  const nodes = here.filter((r) => r.type === "node" && running(r) && reach.has(r.node!)).map((r) => r.node!);
  const current = here.find((r) => isGuest(r) && r.vmid === Number(v.vmid));
  const blocked = !current ? "" : current.type !== kind ? `ID ${v.vmid} now belongs to a different kind of guest.` : current.status !== "stopped" ? "Stop it first." : !reach.has(current.node!) ? `${current.node} can't reach this storage.` : "";
  const [replace, setReplace] = useState(false), [id, setId] = useState(""), [node, setNode] = useState(nodes.includes(at.node!) ? at.node! : nodes[0] ?? ""), [storage, setStorage] = useState(""), [unique, setUnique] = useState(!!current), [start, setStart] = useState(false), [error, setError] = useState("");
  useEffect(() => { if (v.vmid && !current) setId(String(v.vmid)); else get<string | number>(at.cluster, "/cluster/nextid").then((n) => setId(String(n)), (e) => setError(String(e))); /* only on opening */ }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const target = replace && current ? current.node! : node;
  const disks = here.filter((r) => r.type === "storage" && r.node === target && r.content?.split(",").includes(kind === "qemu" ? "images" : "rootdir")).map((r) => r.storage!);
  // "As in the backup" exists for VMs only; for containers Proxmox would silently pick "local".
  const disk = disks.includes(storage) ? storage : kind === "lxc" ? disks[0] ?? "" : "";
  const submit = () => {
    onClose();
    const vmid = replace ? current!.vmid! : Number(id);
    run(replace ? `replace ${title(current!)} with backup` : `restore as ${vmid}`, { ...at, id: v.volid, type: "backup", name: short(v), node: target, vmid }, () => invoke("guest_restore", { cluster: at.cluster, node: target, kind, vmid, volid: v.volid, storage: disk, overwrite: replace, unique: !replace && unique, start }),
      replace ? `${title(current!)} (${current!.vmid}) as it is now will be destroyed, with its disks and snapshots, and replaced by the backup from ${when(v.ctime)}. Anything changed since then is lost, and it can't be recovered if the restore fails halfway.` : undefined);
  };
  return <Modal label="Restore backup" onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
    <h2>Restore backup</h2><p className="muted">{short(v)}, from {when(v.ctime)}</p>
    <div role="radiogroup" aria-label="Restore as"><label className="check"><input type="radio" name="as" checked={!replace} onChange={() => setReplace(false)} /> A new guest{current && ", next to the existing one"}</label>
      {current && <label className="check"><input type="radio" name="as" checked={replace} disabled={!!blocked} onChange={() => setReplace(true)} /> Replace {title(current)} ({current.vmid}){blocked && <span className="muted"> {blocked}</span>}</label>}</div>
    {!replace && <><label>New ID<input required type="number" min={100} max={999999999} value={id} onChange={(e) => setId(e.target.value)} /></label>
      <label>Node<select required value={node} onChange={(e) => setNode(e.target.value)}>{nodes.map((n) => <option key={n}>{n}</option>)}</select></label></>}
    <label>Put disks on<select value={disk} required={kind === "lxc"} onChange={(e) => setStorage(e.target.value)}>{kind === "qemu" && <option value="">Same storage as in the backup</option>}{disks.map((s) => <option key={s}>{s}</option>)}</select></label>
    {!replace && <label className="check"><input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} /> New network (MAC) addresses, so it can run next to the original</label>}
    <label className="check"><input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} /> Start it when done</label>
    <Needs cluster={at.cluster} path="/sdn/zones/localnetwork" priv="SDN.Use" why="Restoring a guest that has a network card will probably be refused." />
    {error && <p className="error">{error}</p>}<footer><button type="button" onClick={onClose}>Cancel</button><button className={replace ? "danger" : "primary"} disabled={!target || (kind === "lxc" && !disk)}>{replace ? "Replace…" : "Restore"}</button></footer></form></Modal>;
}

/** `at` is the storage each volume lives on. */
export function Volumes({ list, at, run, withStorage, empty }: { list: Volume[]; at: (v: Volume) => Resource | undefined; run: Run; withStorage?: boolean; empty: string }) {
  const [restore, setRestore] = useState<Volume>();
  const act = (label: string, v: Volume, cmd: string, extra: object, danger?: string) => { const s = at(v); if (s) run(label, { ...s, id: v.volid, type: "backup", name: short(v), vmid: v.vmid }, () => invoke(cmd, { cluster: s.cluster, node: s.node, storage: s.storage, volid: v.volid, ...extra }), danger); };
  const cols: Col<Volume>[] = [{ name: "Created", value: (v) => -(v.ctime ?? 0), cell: (v) => when(v.ctime) }, ...(withStorage ? [{ name: "Storage", value: (v: Volume) => at(v)?.storage ?? "" }] : [{ name: "Kind", value: (v: Volume) => v.content ?? "" }, { name: "Guest", value: (v: Volume) => v.vmid ?? "" }]),
    { name: "Name", value: short, cell: (v) => <>{short(v)}{!!v.protected && <span className="tag">protected</span>}{v.notes && <small>{v.notes}</small>}</> }, { name: "Size", value: (v) => v.size ?? 0, cell: (v) => bytes(v.size), right: true },
    { name: "", value: () => 0, right: true, cell: (v) => <span className="rowact">
      {v.content === "backup" && kindOf(v) && <button onClick={() => setRestore(v)}>Restore…</button>}
      {v.content === "backup" && <button onClick={() => act(v.protected ? "unprotect" : "protect", v, "volume_protect", { on: !v.protected })}>{v.protected ? "Unprotect" : "Protect"}</button>}
      {["backup", "iso", "vztmpl"].includes(v.content ?? "") && <button className="danger" disabled={!!v.protected} title={v.protected ? "Unprotect it first" : undefined} onClick={() => act("delete", v, "volume_delete", {}, "The file is deleted permanently.")}>Delete</button>}</span> }];
  const s = restore && at(restore);
  return <><Table rows={list} cols={cols} id={(v) => v.volid} empty={empty} />{restore && s && <Restore v={restore} at={s} run={run} onClose={() => setRestore(undefined)} />}</>;
}
