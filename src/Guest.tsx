import { Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { byName, ConfigForm, DISK, head, isCd, isNet, nic, OS, prop, plain } from "./ConfigForm";
import { useFormats } from "./fields";
import { Notes } from "./Notes";
import { bytes, duration, frac, get, guest, guestPath, invoke, isGuest, running, title, when, type Resource, type Snapshot } from "./api";
import { Modal } from "./Dialogs";
import { useApi } from "./hooks";
import { Table, type Col } from "./Table";
import { Bar, Charts, Needs, Status, useSaved, type Run } from "./ui";
import { Everything, Restore, short, VolumeActions, type Volume } from "./Volumes";

export const actions = (r: Resource) => {
  if (!isGuest(r) || r.template) return [];
  if (r.status === "paused") return ["resume", "stop"];
  if (r.status !== "running") return ["start"];
  return ["shutdown", "reboot", "stop", ...(r.type === "qemu" ? ["reset"] : [])];
};
/** How a value reads in the list of changes. */
const secret = (k: string, v?: string) => (k === "cipassword" ? "•••" : k === "sshkeys" ? plain(v ?? "") : v);
/** Less common ones, for menus. */
export const moreActions = (r: Resource) => (r.type === "qemu" && r.status === "running" ? ["pause", "hibernate"] : []);
export const power = (run: Run, r: Resource, action: string) =>
  run(action, r, () => invoke("guest_power", { ...guest(r), action: action === "pause" ? "suspend" : action }),
    action === "stop" ? "This cuts power immediately. Unsaved data in the guest may be lost." :
    action === "reset" ? "This is a hard reset. Unsaved data in the guest may be lost." :
    action === "hibernate" ? "Its memory is saved to disk and it stops. Starting it continues where it was." :
    action === "start" || action === "resume" || action === "pause" ? undefined : `The guest will ${action === "reboot" ? "restart" : "shut down"}.`);

interface AgentIf { name: string; inet?: string; inet6?: string; "ip-addresses"?: { "ip-address": string }[] }
function Addresses({ r }: { r: Resource }) {
  const vm = r.type === "qemu";
  const { data, error } = useApi<AgentIf[] | { result: AgentIf[] }>(r.cluster, `${guestPath(r)}/${vm ? "agent/network-get-interfaces" : "interfaces"}`, 60000);
  if (error && !data) return <span className="muted" title={error}>{vm ? "Not available (needs the QEMU guest agent)" : "Not available"}</span>;
  const list = (Array.isArray(data) ? data : data?.result ?? []).filter((i) => i.name !== "lo")
    .map((i) => ({ name: i.name, ips: (i["ip-addresses"]?.map((a) => a["ip-address"]) ?? [i.inet, i.inet6]).filter((a): a is string => !!a && !a.startsWith("fe80")) })).filter((i) => i.ips.length);
  return <>{list.length ? list.map((i) => <div key={i.name}>{i.ips.join(", ")} <span className="muted">{i.name}</span></div>) : data ? "None" : "…"}</>;
}
function GuestNotes({ r, config, run }: { r: Resource; config: Record<string, unknown>; run: Run }) {
  const [draft, setDraft] = useState<{ text: string; digest: string }>(), text = String(config.description ?? "").trimEnd();
  // The draft stays open if saving fails.
  const save = () => run("change notes", r, async () => { const t = draft!.text.trimEnd(); await invoke("guest_config", { ...guest(r), digest: draft!.digest, set: t ? { description: t } : {}, delete: t ? [] : ["description"] }); setDraft(undefined); });
  return <section className="box"><h3>Notes{!draft && <button onClick={() => setDraft({ text, digest: String(config.digest ?? "") })}>{text ? "Edit" : "Add"}</button>}</h3>
    {draft ? <><textarea autoFocus aria-label="Notes" rows={10} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} /><footer><button onClick={() => setDraft(undefined)}>Cancel</button><button className="primary" disabled={draft.text.trimEnd() === text} onClick={save}>Save</button></footer></> : text ? <Notes text={text} /> : <p className="muted">No notes yet.</p>}</section>;
}
function Hardware({ r, config, edit }: { r: Resource; config: Record<string, unknown>; edit: () => void }) {
  const vm = r.type === "qemu", list = Object.entries(config).filter((e): e is [string, string] => typeof e[1] === "string").sort(byName), c = Object.fromEntries(list), cores = Number(config.cores ?? 1), sockets = Number(config.sockets ?? 1);
  return <section className="box"><h3>Hardware<button onClick={edit}>Edit</button></h3><dl>
    <dt>System</dt><dd>{vm ? OS[c.ostype] ?? c.ostype ?? "–" : [c.ostype, c.arch, Number(config.unprivileged) === 1 ? "unprivileged" : "privileged"].filter(Boolean).join(", ")}</dd>
    <dt>Processor</dt><dd>{vm ? `${cores * sockets} (${sockets} × ${cores} cores), ${head(c.cpu, "cputype") || "default type"}` : config.cores ? `${cores} cores` : "All cores of the node"}</dd>
    <dt>Memory</dt><dd>{bytes(r.maxmem)}{!vm && config.swap != null && `, ${bytes(Number(config.swap) * 1024 ** 2)} swap`}</dd>
    {list.filter(([k]) => DISK.test(k)).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{isCd(v) ? (head(v, "file") === "none" ? "No disc" : head(v, "file")) : <>{prop(v, "size") ?? (k.startsWith("unused") ? "Not attached" : "")}{prop(v, "mp") && ` at ${prop(v, "mp")}`} <span className="muted">{head(v, "file", "volume")}</span></>}</dd></Fragment>)}
    {list.filter(([k, v]) => isNet(k, v, vm)).map(([k, v]) => { const n = nic(v, vm); return <Fragment key={k}><dt>{k}</dt><dd>{[n.bridge, n.tag && `VLAN ${n.tag}`, n.model, !vm && prop(v, "ip")].filter(Boolean).join(", ")} <span className="muted">{n.mac}</span></dd></Fragment>; })}</dl></section>;
}
export function Summary({ r, run, rev, edit }: { r: Resource; run: Run; rev: number; edit: () => void }) {
  const { data, error } = useApi<Record<string, unknown>>(r.cluster, `${guestPath(r)}/config`, 30000, rev), on = running(r);
  const c = data && typeof data === "object" ? data : undefined, tags = r.tags?.split(/[;, ]/).filter(Boolean) ?? [];
  return <div className="pad"><div className="boxes">
    <section className="box"><h3>Status</h3><dl><dt>State</dt><dd><Status s={r.template ? "template" : r.status ?? "unknown"} />{on && <span className="muted"> for {duration(r.uptime)}</span>}</dd>
      {on && <><dt>CPU</dt><dd><Bar v={r.cpu ?? 0} text={`${((r.cpu ?? 0) * 100).toFixed(1)}% of ${r.maxcpu}`} /></dd><dt>Memory</dt><dd><Bar v={frac(r.mem, r.maxmem)} text={`${bytes(r.mem)} / ${bytes(r.maxmem)}`} /></dd>{r.type === "lxc" && <><dt>Root disk</dt><dd><Bar v={frac(r.disk, r.maxdisk)} text={`${bytes(r.disk)} / ${bytes(r.maxdisk)}`} /></dd></>}<dt>Addresses</dt><dd><Addresses r={r} /></dd></>}
      {!(on && r.type === "lxc") && <><dt>Main disk</dt><dd>{bytes(r.maxdisk)}</dd></>}<dt>Node</dt><dd>{r.node}</dd>{r.hastate && <><dt>HA</dt><dd>{r.hastate}</dd></>}{c && <><dt>Starts at boot</dt><dd>{Number(c.onboot) === 1 ? "yes" : "no"}</dd></>}{c && Number(c.protection) === 1 && <><dt>Protection</dt><dd>on</dd></>}{r.lock && <><dt>Locked</dt><dd>{r.lock}</dd></>}
      {r.pool && <><dt>Pool</dt><dd>{r.pool}</dd></>}{tags.length > 0 && <><dt>Tags</dt><dd>{tags.map((t) => <span className="tag first" key={t}>{t}</span>)}</dd></>}</dl></section>
    {c ? <><Hardware r={r} config={c} edit={edit} /><GuestNotes r={r} config={c} run={run} /></> : error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>
    {!r.template && <Charts r={r} path={guestPath(r)} />}</div>;
}

// One option per line. Only newlines and backslashes need escaping.
export const enc = (v: unknown) => String(v).replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
export const dec = (v: string) => v.replace(/\\([\\n])/g, (_, c) => (c === "n" ? "\n" : "\\"));
const HIDDEN = ["digest", "lock", "parent", "snaptime", "meta", "vmstate", "runningmachine", "runningcpu"];
// Proxmox can store an option with nothing in it, such as "tags:". That is the same as not set.
export const toText = (c: Record<string, unknown>) => Object.entries(c).filter(([k, v]) => !HIDDEN.includes(k) && typeof v !== "object" && String(v).trim() !== "").sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([k, v]) => `${k}: ${enc(v)}`).join("\n");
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
  const [base, setBase] = useState<{ digest: string; text: string }>(), [text, setText] = useState(""), [error, setError] = useState(""), [n, setN] = useState(0), [view, setView] = useSaved("config-view", "form");
  // Reloads when a task ends, such as moving a disk, but never over unsaved edits.
  const forced = useRef(true), dirty = useRef(false);
  dirty.current = !!base && text !== base.text;
  useEffect(() => {
    let live = true;
    get<Record<string, unknown>>(r.cluster, `${guestPath(r)}/config`).then((c) => { if (live && (forced.current || !dirty.current)) { forced.current = false; const t = toText(c); setBase({ digest: String(c.digest ?? ""), text: t }); setText(t); setError(""); } }, (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [r.cluster, r.id, r.node, n, rev]);
  const diff = useMemo((): ReturnType<typeof changes> & { problem: string; was?: Map<string, string>; now?: Map<string, string> } => {
    if (!base) return { set: {}, del: [] as string[], lines: [], problem: "" };
    try {
      const was = parse(base.text), now = parse(text);
      return { ...changes(was, now, r.type === "qemu"), was, now, problem: "" };
    } catch (e) { return { set: {}, del: [], lines: [], problem: (e as Error).message }; }
  }, [base, text, r.type]);
  // Removing unusedN destroys the volume; removing a container mount point detaches it.
  const wipes = diff.del.filter((k) => /^unused\d+$/.test(k));
  const apply = () => run("change config", r, async () => { await invoke("guest_config", { ...guest(r), digest: base!.digest, set: diff.set, delete: diff.del }); forced.current = true; setN((x) => x + 1); },
    wipes.length ? `Removing ${wipes.join(", ")} permanently deletes the disk and everything on it.` : `${diff.lines.length} option${diff.lines.length > 1 ? "s" : ""} will change.${running(r) ? " Some changes only take effect after a full stop and start." : ""}`);
  if (error && !base) return <p className="error pad">{error}</p>;
  // Both views edit the same text, so the changes shown and sent are the same either way.
  const patch = (p: Record<string, string | undefined>) => setText((t) => { const m = parse(t); for (const [k, v] of Object.entries(p)) if (v) m.set(k, v); else m.delete(k); return toText(Object.fromEntries(m)); });
  const form = view !== "text";
  return <div className="editor"><div className="side2"><div className="frames" role="group" aria-label="View"><button aria-pressed={form} onClick={() => setView("form")}>Form</button><button aria-pressed={!form} onClick={() => setView("text")}>Text</button></div>
    {form ? diff.was && diff.now ? <ConfigForm r={r} base={diff.was} now={diff.now} set={patch} run={run} clean={text === base?.text} /> : <p className="muted pad">{diff.problem ? "Fix the problem in the text view first." : "Loading…"}</p> : <textarea className="raw" spellCheck={false} aria-label="Guest configuration" value={text} onChange={(e) => setText(e.target.value)} />}</div>
    <aside><h3>Changes</h3>{diff.problem ? <p className="error">{diff.problem}</p> : !diff.lines.length ? <p className="muted">Edit the options on the left. Changes show up here before anything is sent.</p> :
      <div className="diff">{diff.lines.map((l) => <div key={l.k}>{l.from !== undefined && <del>{l.k}: {secret(l.k, l.from)}</del>}{l.to !== undefined && <ins>{l.k}: {secret(l.k, l.to)}</ins>}<button aria-label={`Undo ${l.k}`} onClick={() => patch({ [l.k]: diff.was!.get(l.k) })}>Undo</button></div>)}</div>}
      <footer><button disabled={!base || text === base.text} onClick={() => setText(base!.text)}>Discard</button><button className="primary" disabled={!!diff.problem || !diff.lines.length} onClick={apply}>Apply…</button></footer></aside></div>;
}

function TakeSnapshot({ r, run, onClose }: { r: Resource; run: Run; onClose: () => void }) {
  const [name, setName] = useState(""), [description, setDescription] = useState(""), [vmstate, setVmstate] = useState(false), ram = r.type === "qemu" && r.status === "running";
  return <Modal label="Take snapshot" onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); onClose(); run(`create snapshot ${name}`, r, () => invoke("snapshot", { ...guest(r), op: "create", name, description, vmstate: vmstate && ram })); }}>
    <h2>Take a snapshot of {title(r)} ({r.vmid})</h2>
    <label>Snapshot name<input autoFocus required pattern="[A-Za-z][A-Za-z0-9_\-]{1,39}" title="Start with a letter; 2-40 letters, digits, - or _" value={name} onChange={(e) => setName(e.target.value)} /></label>
    <label>Description<input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
    {ram && <label className="check"><input type="checkbox" checked={vmstate} onChange={(e) => setVmstate(e.target.checked)} /> Include RAM, so rolling back resumes the running system</label>}
    <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary">Create snapshot</button></footer></form></Modal>;
}

type Point = { id: string; time: number; snap: Snapshot; vol?: undefined } | { id: string; time: number; vol: Volume; at?: Resource; snap?: undefined };
/** Snapshots and backups of one guest in a single list. */
export function RestorePoints({ r, run, rev, storages, onBackup }: { r: Resource; run: Run; rev: number; storages: string[]; onBackup: () => void }) {
  const [vols, setVols] = useState<Volume[]>(), [error, setError] = useState(""), [taking, setTaking] = useState(false), [restore, setRestore] = useState<Volume>();
  const names = storages.join(), all = useContext(Everything), snaps = useApi<Snapshot[]>(r.cluster, `${guestPath(r)}/snapshot`, 5000, rev);
  useEffect(() => {
    let live = true;
    Promise.allSettled(storages.map((s) => get<Volume[]>(r.cluster, `/nodes/${r.node}/storage/${s}/content?content=backup&vmid=${r.vmid}`))).then((l) => {
      if (!live) return;
      setVols(l.flatMap((x) => (x.status === "fulfilled" ? x.value : [])));
      setError(l.flatMap((x, i) => (x.status === "rejected" ? [`${storages[i]}: ${x.reason}`] : [])).join("; "));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.cluster, r.id, r.node, names, rev]);
  const where = (v: Volume) => all.find((x) => x.type === "storage" && x.cluster === r.cluster && x.node === r.node && x.storage === v.volid.split(":")[0]);
  const rows: Point[] = [...(snaps.data ?? []).filter((s) => s.name !== "current").map((s) => ({ id: `snapshot/${s.name}`, time: s.snaptime ?? 0, snap: s })), ...(vols ?? []).map((v) => ({ id: v.volid, time: v.ctime ?? 0, vol: v, at: where(v) }))];
  const op = (op: string, name: string, danger: string) => run(`${op} snapshot ${name}`, r, () => invoke("snapshot", { ...guest(r), op, name }), danger);
  const cols: Col<Point>[] = [{ name: "Created", value: (p) => -p.time, cell: (p) => when(p.time) }, { name: "Kind", value: (p) => (p.snap ? "Snapshot" : "Backup"), cell: (p) => <span className={`tag first ${p.snap ? "" : "copy"}`}>{p.snap ? "Snapshot" : "Backup"}</span> },
    { name: "Name", value: (p) => (p.snap ? p.snap.name : short(p.vol)), cell: (p) => (p.snap ? <><b>{p.snap.name}</b>{!!p.snap.vmstate && <span className="tag">with RAM</span>}{p.snap.description && <small>{p.snap.description}</small>}</> : <>{short(p.vol)}{!!p.vol.protected && <span className="tag">protected</span>}{p.vol.notes && <small>{p.vol.notes}</small>}</>) },
    { name: "Kept on", value: (p) => (p.snap ? "" : p.vol.volid.split(":")[0]), cell: (p) => (p.snap ? <span className="muted">the guest's disks</span> : p.vol.volid.split(":")[0]) }, { name: "Size", value: (p) => p.vol?.size ?? 0, cell: (p) => (p.vol ? bytes(p.vol.size) : "–"), right: true },
    { name: "", value: () => 0, right: true, cell: (p) => (p.snap ? <span className="rowact"><button onClick={() => op("rollback", p.snap.name, `Everything changed in this guest since "${p.snap.name}" will be lost.`)}>Roll back…</button><button className="danger" onClick={() => op("delete", p.snap.name, "The snapshot is removed permanently.")}>Delete</button></span> : p.at && <VolumeActions v={p.vol} at={p.at} run={run} onRestore={() => setRestore(p.vol)} />) }];
  const at = restore && where(restore), loading = !vols || (!snaps.data && !snaps.error);
  return <><div className="inline">{!r.template && <button className="primary" onClick={() => setTaking(true)}>Take snapshot…</button>}<button className={r.template ? "primary" : ""} disabled={!storages.length} title={storages.length ? undefined : `No storage on ${r.node} accepts backups`} onClick={onBackup}>Back up now…</button>
      <span className="muted">Snapshots are quick, but are lost if the guest or its disks are. Backups are separate copies.</span></div>
    {storages.map((s) => <Needs key={s} cluster={r.cluster} path={`/storage/${s}`} priv="Datastore.AllocateSpace" why={`Proxmox leaves out the backups on ${s}.`} />)}
    <Needs cluster={r.cluster} path={`/vms/${r.vmid}`} priv="VM.Backup" why="Proxmox leaves out this guest's backups." />
    {snaps.error && <p className="error pad">Snapshots: {snaps.error}</p>}{error && <p className="error pad">{error}</p>}
    {rows.length || !loading ? <Table rows={rows} cols={cols} id={(p) => p.id} empty="No snapshots or backups yet." /> : <div className="empty">Loading…</div>}
    {taking && <TakeSnapshot r={r} run={run} onClose={() => setTaking(false)} />}{restore && at && <Restore v={restore} at={at} run={run} onClose={() => setRestore(undefined)} />}</>;
}

/** The choices of Proxmox's own Clone window, offered only where they apply. */
export function Clone({ r, run }: { r: Resource; run: Run }) {
  const all = useContext(Everything), here = all.filter((x) => x.cluster === r.cluster), vm = r.type === "qemu";
  const [id, setId] = useState(""), [error, setError] = useState(""), [f, setF] = useState({ name: "", full: !r.template, target: r.node!, pool: "", storage: "", format: "", snapshot: "" });
  const set = (x: Partial<typeof f>) => setF((p) => ({ ...p, ...x }));
  useEffect(() => { get<string | number>(r.cluster, "/cluster/nextid").then((n) => setId(String(n)), (e) => setError(String(e))); }, [r.cluster]);
  const { data: pools } = useApi<{ poolid: string }[]>(r.cluster, "/pools", 300000);
  const { data: snaps } = useApi<Snapshot[]>(r.cluster, `${guestPath(r)}/snapshot`, 60000);
  const { data: can } = useApi<{ nodes?: string[] }>(r.cluster, `${guestPath(r)}/feature?feature=${f.full ? "copy" : "clone"}${f.snapshot ? `&snapname=${f.snapshot}` : ""}`, 300000);
  const formatsOf = useFormats(r.cluster, f.target);
  const points = Array.isArray(snaps) ? snaps.filter((s) => s.name !== "current") : [], nodes = here.filter((x) => x.type === "node" && running(x)).map((x) => x.node!).sort(), away = f.target !== r.node;
  const reach = (n: string) => n === r.node || !Array.isArray(can?.nodes) || can.nodes.includes(n);
  // Proxmox copies to another node only when the new disks land on shared storage.
  const stores = here.filter((x) => x.type === "storage" && x.node === f.target && x.content?.split(",").includes(vm ? "images" : "rootdir") && (!away || x.shared)).map((x) => x.storage!);
  const storage = f.full && stores.includes(f.storage) ? f.storage : "";
  const formats = vm && storage ? formatsOf(storage) : [], format = formats.includes(f.format) ? f.format : "";
  return <form className="stack pad wide" onSubmit={(e) => { e.preventDefault(); run(`clone to ${id}`, r, () => invoke("guest_clone", { ...guest(r), options: { ...f, newid: Number(id), target: away ? f.target : "", storage, format } })); }}>
    {error && <p className="error">{error}</p>}
    <div className="pair"><label>New ID<input required type="number" min={100} max={999999999} value={id} onChange={(e) => setId(e.target.value)} /></label>
      <label>{vm ? "Name" : "Hostname"}<input pattern="[A-Za-z0-9]([A-Za-z0-9.\-]*[A-Za-z0-9])?" title="Letters, digits, dots and dashes" value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
      <label>Target node<select aria-label="Target node" value={f.target} onChange={(e) => set({ target: e.target.value, storage: "" })}>{nodes.map((n) => <option key={n} value={n} disabled={!reach(n)}>{n}{!reach(n) && " (can't reach the disks)"}</option>)}</select></label>
      <label>Resource pool<select aria-label="Resource pool" value={f.pool} onChange={(e) => set({ pool: e.target.value })}><option value="">None</option>{(Array.isArray(pools) ? pools : []).map((p) => <option key={p.poolid}>{p.poolid}</option>)}</select></label>
      {!!r.template && <label>Mode<select aria-label="Mode" value={f.full ? "full" : "linked"} onChange={(e) => set({ full: e.target.value === "full" })}><option value="linked">Linked clone</option><option value="full">Full clone</option></select></label>}
      {!r.template && points.length > 0 && <label>Copy from<select aria-label="Copy from" value={f.snapshot} onChange={(e) => set({ snapshot: e.target.value })}><option value="">Its current state</option>{points.map((p) => <option key={p.name} value={p.name}>Snapshot {p.name}</option>)}</select></label>}
      {f.full && <label>Target storage<select aria-label="Target storage" value={storage} onChange={(e) => set({ storage: e.target.value, format: "" })}><option value="">Same as the original</option>{stores.map((x) => <option key={x}>{x}</option>)}</select></label>}
      {formats.length > 1 && <label>Disk format<select aria-label="Disk format" value={format} onChange={(e) => set({ format: e.target.value })}><option value="">Automatic</option>{formats.map((x) => <option key={x}>{x}</option>)}</select></label>}</div>
    {!!r.template && <p className="muted">{f.full ? "A full clone copies every disk and doesn't depend on the template." : "A linked clone is quick and small, but needs the template's disks to keep existing."}</p>}
    {!vm && running(r) && !f.snapshot && <p className="muted">Proxmox only clones a running container from a snapshot. Stop it, or {points.length ? "choose a snapshot above" : "take a snapshot first"}.</p>}
    <button className="primary" disabled={!reach(f.target)}>Clone</button></form>;
}

export function Migrate({ r, nodes, run }: { r: Resource; nodes: string[]; run: Run }) {
  const [target, setTarget] = useState(nodes[0] ?? ""), [localDisks, setLocalDisks] = useState(false);
  const on = r.status === "running";
  if (!nodes.length) return <div className="empty">This cluster has no other online node to migrate to.</div>;
  return <form className="stack pad" onSubmit={(e) => { e.preventDefault(); run(`migrate to ${target}`, r, () => invoke("guest_migrate", { ...guest(r), target, running: on, localDisks }), on && r.type === "lxc" ? "Containers can't migrate live: it will be stopped, moved and started again." : `The guest moves from ${r.node} to ${target}.`); }}>
    <label>Target node<select value={target} onChange={(e) => setTarget(e.target.value)}>{nodes.map((n) => <option key={n}>{n}</option>)}</select></label>
    {r.type === "qemu" && <label className="check"><input type="checkbox" checked={localDisks} onChange={(e) => setLocalDisks(e.target.checked)} /> Copy disks on local storage</label>}<button className="primary">Migrate</button></form>;
}
