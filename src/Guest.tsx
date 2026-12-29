import { useContext, useEffect, useMemo, useState } from "react";
import { bytes, duration, get, guest, guestPath, invoke, isGuest, running, when, type Resource, type Snapshot } from "./api";
import { useApi } from "./hooks";
import { Table, type Col } from "./Table";
import { Charts, Needs, type Run } from "./ui";
import { Everything, Volumes, type Volume } from "./Volumes";

export const actions = (r: Resource) => {
  if (!isGuest(r) || r.template) return [];
  if (r.status === "paused") return ["resume", "stop"];
  if (r.status !== "running") return ["start"];
  return ["shutdown", "reboot", "stop", ...(r.type === "qemu" ? ["reset"] : [])];
};
export const power = (run: Run, r: Resource, action: string) =>
  run(action, r, () => invoke("guest_power", { ...guest(r), action }),
    action === "stop" ? "This cuts power immediately. Unsaved data in the guest may be lost." :
    action === "reset" ? "This is a hard reset. Unsaved data in the guest may be lost." :
    action === "start" || action === "resume" ? undefined : `The guest will ${action === "reboot" ? "restart" : "shut down"}.`);

interface AgentIf { name: string; inet?: string; inet6?: string; "ip-addresses"?: { "ip-address": string }[] }
function Addresses({ r }: { r: Resource }) {
  const vm = r.type === "qemu";
  const { data, error } = useApi<AgentIf[] | { result: AgentIf[] }>(r.cluster, `${guestPath(r)}/${vm ? "agent/network-get-interfaces" : "interfaces"}`, 60000);
  if (error && !data) return <span className="muted" title={error}>{vm ? "Not available (needs the QEMU guest agent)" : "Not available"}</span>;
  const list = (Array.isArray(data) ? data : data?.result ?? []).filter((i) => i.name !== "lo")
    .map((i) => ({ name: i.name, ips: (i["ip-addresses"]?.map((a) => a["ip-address"]) ?? [i.inet, i.inet6]).filter((a): a is string => !!a && !a.startsWith("fe80")) })).filter((i) => i.ips.length);
  return <>{list.length ? list.map((i) => <div key={i.name}>{i.ips.join(", ")} <span className="muted">{i.name}</span></div>) : data ? "None" : "…"}</>;
}
export const Summary = ({ r }: { r: Resource }) => <div className="pad">
  {running(r) && <Charts r={r} path={guestPath(r)} />}
  <dl><dt>Addresses</dt><dd>{running(r) ? <Addresses r={r} /> : "–"}</dd><dt>Uptime</dt><dd>{duration(r.uptime)}</dd><dt>CPUs</dt><dd>{r.maxcpu}</dd><dt>Memory</dt><dd>{bytes(r.maxmem)}</dd><dt>Disk</dt><dd>{bytes(r.maxdisk)}</dd>
    {r.pool && <><dt>Pool</dt><dd>{r.pool}</dd></>}{r.tags && <><dt>Tags</dt><dd>{r.tags.split(";").join(", ")}</dd></>}</dl></div>;

// One option per line. Only newlines and backslashes need escaping.
const enc = (v: unknown) => String(v).replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
const dec = (v: string) => v.replace(/\\([\\n])/g, (_, c) => (c === "n" ? "\n" : "\\"));
const HIDDEN = ["digest", "lock", "parent", "snaptime", "meta", "vmstate", "runningmachine", "runningcpu"];
export const toText = (c: Record<string, unknown>) => Object.entries(c).filter(([k, v]) => !HIDDEN.includes(k) && typeof v !== "object").sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([k, v]) => `${k}: ${enc(v)}`).join("\n");
export function parse(text: string): Map<string, string> {
  const out = new Map<string, string>();
  text.split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    const m = /^([a-z][a-z0-9_-]*):\s?(.*)$/.exec(l.trimEnd());
    if (!m) throw new Error(`Line ${i + 1} should look like "option: value"`);
    if (m[2] === "") throw new Error(`Line ${i + 1}: "${m[1]}" has no value. Delete the line to remove the option.`);
    if (out.has(m[1])) throw new Error(`Line ${i + 1}: "${m[1]}" is there twice`);
    out.set(m[1], dec(m[2]));
  });
  return out;
}

/** What to send to turn `a` into `b`. */
export function changes(a: Map<string, string>, b: Map<string, string>, vm: boolean) {
  const set: Record<string, string> = {}, del: string[] = [], lines: { k: string; from?: string; to?: string }[] = [];
  const volume = (v: string) => v.split(",")[0].replace(/^(file|volume)=/, "");
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    if (b.has(k)) set[k] = b.get(k)!; else del.push(k);
    lines.push({ k, from: a.has(k) ? enc(a.get(k)) : undefined, to: b.has(k) ? enc(b.get(k)) : undefined });
  }
  // Reattaching a VM disk (unused0 -> scsi1): Proxmox handles deletions first and would destroy it.
  // It drops the unusedN entry by itself once the disk is in use, so don't ask for that.
  const used = new Set(Object.values(set).map(volume));
  return { set, lines, del: del.filter((k) => !(vm && /^unused\d+$/.test(k) && used.has(volume(a.get(k)!)))) };
}

export function Config({ r, run, rev }: { r: Resource; run: Run; rev: number }) {
  const [base, setBase] = useState<{ digest: string; text: string }>(), [text, setText] = useState(""), [error, setError] = useState(""), [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    get<Record<string, unknown>>(r.cluster, `${guestPath(r)}/config`).then((c) => { if (live) { const t = toText(c); setBase({ digest: String(c.digest ?? ""), text: t }); setText(t); setError(""); } }, (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [r.cluster, r.id, r.node, n, rev]);
  const diff = useMemo(() => {
    if (!base) return { set: {}, del: [] as string[], lines: [], problem: "" };
    try {
      return { ...changes(parse(base.text), parse(text), r.type === "qemu"), problem: "" };
    } catch (e) { return { set: {}, del: [], lines: [], problem: (e as Error).message }; }
  }, [base, text, r.type]);
  // Removing unusedN destroys the volume; removing a container mount point detaches it.
  const wipes = diff.del.filter((k) => /^unused\d+$/.test(k));
  const apply = () => run("change config", r, async () => { await invoke("guest_config", { ...guest(r), digest: base!.digest, set: diff.set, delete: diff.del }); setN((x) => x + 1); },
    wipes.length ? `Removing ${wipes.join(", ")} permanently deletes the disk and everything on it.` : `${diff.lines.length} option${diff.lines.length > 1 ? "s" : ""} will change.${running(r) ? " Some changes only take effect after a full stop and start." : ""}`);
  if (error && !base) return <p className="error pad">{error}</p>;
  return <div className="editor"><textarea spellCheck={false} aria-label="Guest configuration" value={text} onChange={(e) => setText(e.target.value)} />
    <aside><h3>Changes</h3>{diff.problem ? <p className="error">{diff.problem}</p> : !diff.lines.length ? <p className="muted">Edit the options on the left. Changes show up here before anything is sent.</p> :
      <div className="diff">{diff.lines.map((l) => <div key={l.k}>{l.from !== undefined && <del>{l.k}: {l.from}</del>}{l.to !== undefined && <ins>{l.k}: {l.to}</ins>}</div>)}</div>}
      <footer><button disabled={!base || text === base.text} onClick={() => setText(base!.text)}>Discard</button><button className="primary" disabled={!!diff.problem || !diff.lines.length} onClick={apply}>Apply…</button></footer></aside></div>;
}

export function Snapshots({ r, run, rev }: { r: Resource; run: Run; rev: number }) {
  const { data, error } = useApi<Snapshot[]>(r.cluster, `${guestPath(r)}/snapshot`, 5000, rev);
  const [name, setName] = useState(""), [description, setDescription] = useState(""), [vmstate, setVmstate] = useState(false);
  const op = (op: string, name: string, danger?: string) => run(`${op} snapshot ${name}`, r, () => invoke("snapshot", { ...guest(r), op, name, description, vmstate: vmstate && r.status === "running" }), danger);
  const cols: Col<Snapshot>[] = [{ name: "Name", value: (s) => s.name, cell: (s) => <b>{s.name}</b> }, { name: "Created", value: (s) => s.snaptime ?? 0, cell: (s) => when(s.snaptime) }, { name: "RAM", value: (s) => (s.vmstate ? "yes" : "no") }, { name: "Description", value: (s) => s.description ?? "" },
    { name: "", value: () => 0, right: true, cell: (s) => <span className="rowact"><button onClick={() => op("rollback", s.name, `Everything changed in this guest since "${s.name}" will be lost.`)}>Roll back</button><button className="danger" onClick={() => op("delete", s.name, "The snapshot is removed permanently.")}>Delete</button></span> }];
  return <><form className="inline" onSubmit={(e) => { e.preventDefault(); op("create", name); setName(""); setDescription(""); }}>
    <input required pattern="[A-Za-z][A-Za-z0-9_\-]{1,39}" title="Start with a letter; 2-40 letters, digits, - or _" placeholder="Snapshot name" aria-label="Snapshot name" value={name} onChange={(e) => setName(e.target.value)} />
    <input className="grow" placeholder="Description" aria-label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
    {r.type === "qemu" && r.status === "running" && <label><input type="checkbox" checked={vmstate} onChange={(e) => setVmstate(e.target.checked)} /> Include RAM</label>}<button className="primary">Create snapshot</button></form>
    {error && <p className="error pad">{error}</p>}{data && <Table rows={data.filter((s) => s.name !== "current")} cols={cols} id={(s) => s.name} empty="No snapshots yet." />}</>;
}

export function Backups({ r, run, rev, storages }: { r: Resource; run: Run; rev: number; storages: string[] }) {
  const [list, setList] = useState<Volume[]>(), [error, setError] = useState(""), [storage, setStorage] = useState(storages[0] ?? ""), [mode, setMode] = useState("snapshot");
  const names = storages.join(), all = useContext(Everything);
  useEffect(() => {
    let live = true;
    Promise.allSettled(storages.map((s) => get<Volume[]>(r.cluster, `/nodes/${r.node}/storage/${s}/content?content=backup&vmid=${r.vmid}`))).then((all) => {
      if (!live) return;
      setList(all.flatMap((x) => (x.status === "fulfilled" ? x.value : [])));
      setError(all.flatMap((x, i) => (x.status === "rejected" ? [`${storages[i]}: ${x.reason}`] : [])).join("; "));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.cluster, r.id, r.node, names, rev]);
  if (!storages.length) return <div className="empty">No storage on {r.node} accepts backups.</div>;
  return <><form className="inline" onSubmit={(e) => { e.preventDefault(); run(`back up to ${storage}`, r, () => invoke("guest_backup", { cluster: r.cluster, node: r.node, vmid: r.vmid, storage, mode }), mode === "snapshot" ? undefined : mode === "stop" ? "The guest is shut down for the backup, then started again." : "The guest is suspended during the backup."); }}>
    <label>Storage <select value={storage} onChange={(e) => setStorage(e.target.value)}>{storages.map((s) => <option key={s}>{s}</option>)}</select></label>
    <label>Mode <select value={mode} onChange={(e) => setMode(e.target.value)}><option value="snapshot">Keep running</option><option value="suspend">Suspend</option><option value="stop">Stop</option></select></label><button className="primary">Back up now</button></form>
    {storages.map((s) => <Needs key={s} cluster={r.cluster} path={`/storage/${s}`} priv="Datastore.AllocateSpace" why={`Proxmox leaves out the backups on ${s}.`} />)}
    <Needs cluster={r.cluster} path={`/vms/${r.vmid}`} priv="VM.Backup" why="Proxmox leaves out this guest's backups." />
    {error && <p className="error pad">{error}</p>}{list ? <Volumes list={list} withStorage run={run} empty="No backups to show." at={(v) => all.find((x) => x.type === "storage" && x.cluster === r.cluster && x.node === r.node && x.storage === v.volid.split(":")[0])} /> : <div className="empty">Loading…</div>}</>;
}

export function Clone({ r, run }: { r: Resource; run: Run }) {
  const [id, setId] = useState(""), [name, setName] = useState(""), [full, setFull] = useState(!r.template), [error, setError] = useState("");
  useEffect(() => { get<string | number>(r.cluster, "/cluster/nextid").then((n) => setId(String(n)), (e) => setError(String(e))); }, [r.cluster]);
  return <form className="stack pad" onSubmit={(e) => { e.preventDefault(); run(`clone to ${id}`, r, () => invoke("guest_clone", { ...guest(r), newid: Number(id), name, full })); }}>
    {error && <p className="error">{error}</p>}
    <label>New ID<input required type="number" min={100} max={999999999} value={id} onChange={(e) => setId(e.target.value)} /></label>
    <label>Name<input pattern="[A-Za-z0-9]([A-Za-z0-9.\-]*[A-Za-z0-9])?" title="Letters, digits, dots and dashes" value={name} onChange={(e) => setName(e.target.value)} /></label>
    <label className="check"><input type="checkbox" checked={full} disabled={!r.template} onChange={(e) => setFull(e.target.checked)} /> Full copy, independent of the original{!r.template && " (only templates can be linked)"}</label><button className="primary">Clone</button></form>;
}

export function Migrate({ r, nodes, run }: { r: Resource; nodes: string[]; run: Run }) {
  const [target, setTarget] = useState(nodes[0] ?? ""), [localDisks, setLocalDisks] = useState(false);
  const on = r.status === "running";
  if (!nodes.length) return <div className="empty">This cluster has no other online node to migrate to.</div>;
  return <form className="stack pad" onSubmit={(e) => { e.preventDefault(); run(`migrate to ${target}`, r, () => invoke("guest_migrate", { ...guest(r), target, running: on, localDisks }), on && r.type === "lxc" ? "Containers can't migrate live: it will be stopped, moved and started again." : `The guest moves from ${r.node} to ${target}.`); }}>
    <label>Target node<select value={target} onChange={(e) => setTarget(e.target.value)}>{nodes.map((n) => <option key={n}>{n}</option>)}</select></label>
    {r.type === "qemu" && <label className="check"><input type="checkbox" checked={localDisks} onChange={(e) => setLocalDisks(e.target.checked)} /> Copy disks on local storage</label>}<button className="primary">Migrate</button></form>;
}
