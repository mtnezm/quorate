import { useContext, useMemo, useState } from "react";
import { duration, get, invoke, isGuest, running, title, when, type Resource } from "./api";
import { Check, Choose, FormDialog, holds, same, Text } from "./fields";
import { dec, enc } from "./Guest";
import { useApi, usePoll } from "./hooks";
import { Table, type Col } from "./Table";
import { Needs, Status, type Run } from "./ui";
import { Everything } from "./Volumes";

type Any = Record<string, string | number | undefined>;
type Props = { c: string; run: Run; rev: number };
const s = (name: string, k: string): Col<Any> => ({ name, value: (r) => r[k] ?? "" });
const item = (cluster: string, id: string, name: string): Resource => ({ id, type: "object", cluster, name });
const useHere = (cluster: string) => { const all = useContext(Everything); return useMemo(() => ({ here: all.filter((r) => r.cluster === cluster), guests: all.filter((r) => r.cluster === cluster && isGuest(r)).sort((a, b) => a.vmid! - b.vmid!), nodes: all.filter((r) => r.cluster === cluster && r.type === "node").map((r) => r.node!).sort() }), [all, cluster]); };
const save = (cluster: string, what: string, id: string, create: boolean, set: Record<string, string>, del: string[] = []) => invoke("object_save", { cluster, what, id, create, set, delete: del });
/** Splits what the form holds into options to set, and ones to remove because they were emptied. */
const split = (now: Record<string, string>, was: Any = {}) => ({ set: Object.fromEntries(Object.entries(now).filter(([, v]) => v !== "")), del: Object.keys(now).filter((k) => now[k] === "" && was[k] != null) });

function GuestPicker({ guests, value, onValue, label }: { guests: Resource[]; value: Set<string>; onValue: (v: Set<string>) => void; label: string }) {
  const id = (g: Resource) => String(g.vmid);
  return <div className="picker" role="group" aria-label={label}>{guests.map((g) => <Check key={g.id} on={value.has(id(g))} onValue={(on) => { const n = new Set(value); if (on) n.add(id(g)); else n.delete(id(g)); onValue(n); }}>{g.vmid} {title(g)}</Check>)}</div>;
}

// ---- Backup jobs
const KEEP = ["last", "hourly", "daily", "weekly", "monthly", "yearly"];
/** Proxmox answers with either a string or its parts. */
const keepOf = (v: unknown): Record<string, string> => (!v ? {} : typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.replace("keep-", ""), String(x)])) : Object.fromEntries(String(v).split(",").map((p) => p.replace("keep-", "").split("="))));
const ids = (v: unknown) => new Set(String(v ?? "").split(/[,; ]+/).filter(Boolean));
const on = (v: unknown, or = false) => (v == null ? or : Number(v) === 1);
export function covered(j: Any, guests: Resource[]) { const vm = ids(j.vmid), not = ids(j.exclude); return guests.filter((g) => (!j.node || g.node === j.node) && (j.pool ? g.pool === j.pool : on(j.all) ? !not.has(String(g.vmid)) : vm.has(String(g.vmid)))); }

function JobForm({ c, job: j, onClose, done }: { c: string; job?: Any; onClose: () => void; done: () => void }) {
  const { here, guests, nodes } = useHere(c), { data: pools } = useApi<{ poolid: string }[]>(c, "/pools", 300000);
  const stores = [...new Set(here.filter((x) => holds(x, "backup")).map((x) => x.storage!))];
  const [f, setF] = useState({ schedule: String(j?.schedule ?? "02:30"), storage: String(j?.storage ?? stores[0] ?? ""), node: String(j?.node ?? ""), mode: String(j?.mode ?? "snapshot"), compress: String(j?.compress ?? "zstd"), comment: String(j?.comment ?? ""), notes: dec(String(j?.["notes-template"] ?? (j ? "" : "{{guestname}}"))), enabled: on(j?.enabled, true), missed: on(j?.["repeat-missed"]) });
  const [what, setWhat] = useState(!j ? "all" : j.pool ? "pool" : on(j.all) ? (j.exclude ? "exclude" : "all") : "include"), [chosen, setChosen] = useState(ids(j?.vmid ?? j?.exclude)), [pool, setPool] = useState(String(j?.pool ?? ""));
  const old = keepOf(j?.["prune-backups"]), [own, setOwn] = useState(!!j?.["prune-backups"]), [keep, setKeep] = useState<Record<string, string>>(old["all"] ? {} : old), set = (x: Partial<typeof f>) => setF((p) => ({ ...p, ...x }));
  const list = [...chosen].sort((a, b) => +a - +b).join(","), kept = KEEP.filter((k) => Number(keep[k]) > 0).map((k) => `keep-${k}=${Number(keep[k])}`).join(",") || "keep-all=1";
  const job = () => {
    const { set: values, del } = split({ schedule: f.schedule.trim(), storage: f.storage, mode: f.mode, compress: f.compress, node: f.node, comment: f.comment.trim(), "notes-template": enc(f.notes.trimEnd()), "prune-backups": own ? kept : "", enabled: f.enabled ? "1" : "0", "repeat-missed": f.missed ? "1" : "0",
      ...(what === "pool" ? { pool } : what === "include" ? { vmid: list } : { all: "1", exclude: what === "exclude" ? list : "" }) }, j);
    return save(c, "backup", String(j?.id ?? ""), !j, values, del);
  };
  return <FormDialog wide title={j ? "Edit backup job" : "New backup job"} ok={j ? "Save" : "Create"} onClose={onClose} job={job} done={done} disabled={!f.storage || (what === "pool" ? !pool : what !== "all" && !chosen.size)}>
    <div className="fields"><Text label="Schedule" required autoFocus value={f.schedule} onValue={(schedule) => set({ schedule })} /><Choose label="Common schedules" value="" options={[["", "Pick one…"], ["02:30", "Every day at 02:30"], ["mon..fri 21:00", "Weekdays at 21:00"], ["sat 02:00", "Saturdays at 02:00"], ["*/6:00", "Every 6 hours"], ["*-*-1 02:00", "First day of the month"]]} onValue={(schedule) => schedule && set({ schedule })} />
      <Choose label="Storage" value={f.storage} options={same(stores)} onValue={(storage) => set({ storage })} /><Choose label="Node" value={f.node} options={[["", "All nodes"], ...same(nodes)]} onValue={(node) => set({ node })} />
      <Choose label="Mode" value={f.mode} options={[["snapshot", "Snapshot"], ["suspend", "Suspend"], ["stop", "Stop"]]} onValue={(mode) => set({ mode })} /><Choose label="Compression" value={f.compress} options={[["zstd", "ZSTD"], ["lzo", "LZO"], ["gzip", "GZIP"], ["0", "None"]]} onValue={(compress) => set({ compress })} /></div>
    <div className="fields"><Choose label="Guests" value={what} options={[["all", "All, also future ones"], ["exclude", "All except…"], ["include", "Only these…"], ["pool", "A resource pool"]]} onValue={setWhat} />{what === "pool" && <Choose label="Pool" value={pool} options={same((Array.isArray(pools) ? pools : []).map((p) => p.poolid))} onValue={setPool} />}</div>
    {(what === "include" || what === "exclude") && <GuestPicker label={what === "include" ? "Guests to back up" : "Guests to leave out"} guests={guests} value={chosen} onValue={setChosen} />}
    <div className="flags"><Check on={!own} onValue={(x) => setOwn(!x)}>Keep old backups as the storage is set to</Check></div>
    {own && <><div className="fields keep">{KEEP.map((k) => <Text key={k} label={`Keep ${k}`} type="number" min={0} value={keep[k] ?? ""} onValue={(v) => setKeep({ ...keep, [k]: v })} />)}</div><p className="muted">{kept === "keep-all=1" ? "Nothing filled in: every backup is kept." : "After each run, older backups of these guests that fall outside this are deleted. Protected ones stay."}</p></>}
    <Text label="Comment" value={f.comment} onValue={(comment) => set({ comment })} /><label>Notes for each backup<textarea rows={2} aria-label="Notes for each backup" value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
    <div className="flags"><Check on={f.enabled} onValue={(enabled) => set({ enabled })}>Enabled</Check><Check on={f.missed} onValue={(missed) => set({ missed })}>Run later if missed</Check></div>
    {f.storage && <Needs cluster={c} path={`/storage/${f.storage}`} priv="Datastore.Allocate" why="Proxmox will refuse a job on this storage." />}</FormDialog>;
}

export function Jobs({ c, run, rev }: Props) {
  const { data, error } = useApi<Any[]>(c, "/cluster/backup", 15000, rev), [edit, setEdit] = useState<Any | "new">(), { here, guests } = useHere(c);
  const label = (j: Any) => String(j.comment || j.id), it = (j: Any) => item(c, String(j.id), label(j)), refresh = () => run("save", item(c, "job", "backup job"), () => Promise.resolve(null));
  const start = (j: Any) => {
    const nodes = [...new Set(covered(j, guests).map((g) => g.node!))].filter((n) => here.some((x) => x.type === "node" && x.node === n && running(x)));
    for (const node of nodes) run(`run backup job on ${node}`, { ...it(j), node }, () => invoke("job_run", { cluster: c, node, id: String(j.id) }));
    if (!nodes.length) run("run backup job", it(j), () => Promise.reject("None of its guests is on a node that is online."));
  };
  const cols: Col<Any>[] = [s("Schedule", "schedule"), { name: "Enabled", value: (r) => (on(r.enabled, true) ? "yes" : "no"), cell: (r) => <Status s={on(r.enabled, true) ? "yes" : "no"} /> }, { name: "Guests", value: (r) => (r.pool ? `pool ${r.pool}` : on(r.all) ? `all${r.exclude ? ` except ${r.exclude}` : ""}` : r.vmid ?? "") }, s("Storage", "storage"), s("Mode", "mode"), { name: "Next run", value: (r) => r["next-run"] ?? 0, cell: (r) => when(r["next-run"] as number) }, s("Comment", "comment"),
    { name: "", value: () => 0, right: true, cell: (j) => <span className="rowact" onClick={(e) => e.stopPropagation()}><button onClick={() => start(j)}>Run now</button><button onClick={() => setEdit(j)}>Edit…</button><button onClick={() => run(on(j.enabled, true) ? "disable" : "enable", it(j), () => save(c, "backup", String(j.id), false, { enabled: on(j.enabled, true) ? "0" : "1" }))}>{on(j.enabled, true) ? "Disable" : "Enable"}</button><button className="danger" onClick={() => run("delete backup job", it(j), () => invoke("object_delete", { cluster: c, what: "backup", id: String(j.id) }), "Its guests are no longer backed up on this schedule. Backups already made are kept.")}>Delete</button></span> }];
  return <><div className="inline"><button className="primary" onClick={() => setEdit("new")}>New backup job…</button></div><Needs cluster={c} path="/" priv="Sys.Modify" why="You can see backup jobs, but not change them." />
    {error && <p className="error pad">{error}</p>}{data ? <Table rows={data} cols={cols} id={(j) => String(j.id)} empty="No backup jobs are scheduled." onOpen={setEdit} /> : !error && <div className="empty">Loading…</div>}
    {edit && <JobForm c={c} job={edit === "new" ? undefined : edit} onClose={() => setEdit(undefined)} done={refresh} />}</>;
}

// ---- High availability
const sid = (g: Resource) => `${g.type === "qemu" ? "vm" : "ct"}:${g.vmid}`;
export function HaGuest({ c, sid: fixed, now, run, onClose }: { c: string; sid?: string; now?: Any; run: Run; onClose: () => void }) {
  const { guests } = useHere(c), { data } = useApi<Any[]>(c, "/cluster/ha/resources", 60000), list = Array.isArray(data) ? data : [], was = now ?? list.find((x) => x.sid === fixed);
  const [id, setId] = useState(fixed ?? ""), [edits, setEdits] = useState<Record<string, string>>({}), val = (k: string, or: string) => edits[k] ?? String(was?.[k] ?? or), set = (k: string) => (v: string) => setEdits((p) => ({ ...p, [k]: v }));
  const free = guests.filter((g) => data && !g.template && !list.some((x) => x.sid === sid(g)));
  // Only what was touched: older versions don't know every option.
  const job = () => { const { set: values, del } = split({ state: val("state", "started"), ...edits }, was); return save(c, "resource", id, !was, values, del); };
  return <FormDialog title={was ? `High availability of ${id}` : "Manage a guest with HA"} ok={was ? "Save" : "Add"} onClose={onClose} job={job} disabled={!id || !data} done={() => run("save HA settings", item(c, id, id), () => Promise.resolve(null))}>
    {!fixed && <Choose label="Guest" value={id} options={free.map((g): [string, string] => [sid(g), `${g.vmid} ${title(g)}`])} onValue={setId} />}
    <Choose label="Keep it" value={val("state", "started")} options={[["started", "Started"], ["stopped", "Stopped"], ["disabled", "Disabled (stopped, never moved)"], ["ignored", "Ignored (not touched by HA)"]]} onValue={set("state")} />
    <div className="pair"><Text label="Restart attempts" type="number" min={0} value={val("max_restart", "1")} onValue={set("max_restart")} /><Text label="Moves to other nodes" type="number" min={0} value={val("max_relocate", "1")} onValue={set("max_relocate")} /></div>
    <Text label="Comment" value={val("comment", "")} onValue={set("comment")} /><p className="muted">If its node fails, the guest restarts on another one, so its disks must be on shared or replicated storage. HA takes over: a guest kept "Started" is started again if something stops it.</p>
    <Needs cluster={c} path="/" at="/" priv="Sys.Console" why="Proxmox will refuse HA changes." /></FormDialog>;
}
function RuleForm({ c, rule: r, managed, onClose, done }: { c: string; rule?: Any; managed: Any[]; onClose: () => void; done: () => void }) {
  const { guests, nodes } = useHere(c), [type, setType] = useState(String(r?.type ?? "node-affinity")), byNode = type === "node-affinity";
  const [who, setWho] = useState(new Set(String(r?.resources ?? "").split(",").filter(Boolean).map((x) => x.split(":")[1]))), [where, setWhere] = useState<Record<string, string>>(Object.fromEntries(String(r?.nodes ?? "").split(",").filter(Boolean).map((n) => { const [a, b] = n.split(":"); return [a, b ?? "0"]; })));
  const [affinity, setAffinity] = useState(String(r?.affinity ?? "positive")), [strict, setStrict] = useState(on(r?.strict)), [enabled, setEnabled] = useState(!on(r?.disable)), [comment, setComment] = useState(String(r?.comment ?? "")), [fresh] = useState(() => `ha-rule-${crypto.randomUUID().slice(0, 13)}`);
  const usable = guests.filter((g) => managed.some((m) => m.sid === sid(g)));
  const job = () => { const { set, del } = split({ type, resources: usable.filter((g) => who.has(String(g.vmid))).map(sid).join(","), affinity, comment: comment.trim(), disable: enabled ? "" : "1", ...(byNode ? { nodes: Object.entries(where).map(([n, p]) => (Number(p) ? `${n}:${Number(p)}` : n)).join(","), strict: strict ? "1" : "0" } : {}) }, r); return save(c, "rule", String(r?.rule ?? fresh), !r, set, del); };
  return <FormDialog wide title={r ? "Edit HA rule" : "New HA rule"} ok={r ? "Save" : "Create"} onClose={onClose} job={job} done={done} disabled={byNode ? !who.size || !Object.keys(where).length : who.size < 2}>
    {!r && <Choose label="Kind of rule" value={type} options={[["node-affinity", "Guests and nodes"], ["resource-affinity", "Guests among themselves"]]} onValue={setType} />}
    <Choose label="Rule" value={affinity} options={byNode ? [["positive", "Run on the chosen nodes"], ["negative", "Stay off the chosen nodes"]] : [["positive", "Keep together on one node"], ["negative", "Keep on separate nodes"]]} onValue={setAffinity} />
    <h3>Guests</h3>{usable.length ? <GuestPicker label="Guests" guests={usable} value={who} onValue={setWho} /> : <p className="muted">Rules apply to guests managed by HA. Add those first.</p>}
    {byNode && <><h3>Nodes</h3><div className="picker" role="group" aria-label="Nodes">{nodes.map((n) => <span key={n}><Check on={n in where} onValue={(x) => setWhere(({ [n]: old, ...rest }) => (x ? { ...rest, [n]: old ?? "0" } : rest))}>{n}</Check>{n in where && affinity === "positive" && <input type="number" min={0} aria-label={`Priority of ${n}`} title="Priority: higher is preferred" value={where[n]} onChange={(e) => setWhere({ ...where, [n]: e.target.value })} />}</span>)}</div>
      <Check on={strict} onValue={setStrict}>Strict: rather stop the guests than break this rule</Check></>}
    <Text label="Comment" value={comment} onValue={setComment} /><Check on={enabled} onValue={setEnabled}>Enabled</Check></FormDialog>;
}
export function Ha({ c, run, rev }: Props) {
  const status = useApi<Any[]>(c, "/cluster/ha/status/current", 10000, rev), res = useApi<Any[]>(c, "/cluster/ha/resources", 10000, rev), rules = useApi<Any[]>(c, "/cluster/ha/rules", 30000, rev);
  const [guest, setGuest] = useState<Any | "new">(), [rule, setRule] = useState<Any | "new">(), { guests } = useHere(c), managed = Array.isArray(res.data) ? res.data : [];
  const names = (v: unknown) => String(v ?? "").split(",").map((x) => { const g = guests.find((g) => sid(g) === x); return g ? title(g) : x; }).join(", "), saved = () => run("save", item(c, "rule", "HA rule"), () => Promise.resolve(null));
  const del = (what: string, id: string, text: string) => <button className="danger" onClick={() => run(what === "rule" ? "delete HA rule" : "stop managing", item(c, id, names(id)), () => invoke("object_delete", { cluster: c, what, id }), text)}>{what === "rule" ? "Delete" : "Remove"}</button>;
  return <><Needs cluster={c} path="/" at="/" priv="Sys.Console" why="You can see the HA setup, but not change it." />
    <div className="inline"><h3>Guests</h3><span className="grow" /><button className="primary" onClick={() => setGuest("new")}>Add guest…</button></div>{res.error && <p className="error pad">{res.error}</p>}
    {res.data && <Table rows={res.data} id={(x) => String(x.sid)} empty="No guests are managed by HA." onOpen={setGuest} cols={[{ name: "Guest", value: (x) => String(x.sid), cell: (x) => <><b>{names(x.sid)}</b><small>{x.sid}</small></> }, s("Keep it", "state"), { name: "Now", value: (x) => status.data?.find((y) => y.sid === x.sid)?.status ?? "" }, s("Restarts", "max_restart"), s("Moves", "max_relocate"), s("Comment", "comment"), { name: "", value: () => 0, right: true, cell: (x) => <span className="rowact" onClick={(e) => e.stopPropagation()}><button onClick={() => setGuest(x)}>Edit…</button>{del("resource", String(x.sid), "HA no longer restarts this guest elsewhere. The guest itself keeps running.")}</span> }]} />}
    <div className="inline"><h3>Rules</h3><span className="grow" /><button disabled={!!rules.error} onClick={() => setRule("new")}>New rule…</button></div>{rules.error && <p className="muted pad">Not available: {rules.error}. Rules need Proxmox VE 9.</p>}
    {rules.data && <Table rows={rules.data} id={(x) => String(x.rule)} empty="No rules: HA may move guests to any node." onOpen={setRule} cols={[{ name: "Guests", value: (x) => names(x.resources) }, { name: "Rule", value: (x) => (x.type === "node-affinity" ? `${x.affinity === "negative" ? "stay off" : "run on"} ${x.nodes}${on(x.strict) ? ", strictly" : ""}` : x.affinity === "negative" ? "keep on separate nodes" : "keep together") }, { name: "Enabled", value: (x) => (on(x.disable) ? "no" : "yes"), cell: (x) => <Status s={on(x.disable) ? "no" : "yes"} /> }, s("Comment", "comment"), { name: "", value: () => 0, right: true, cell: (x) => <span className="rowact" onClick={(e) => e.stopPropagation()}><button onClick={() => setRule(x)}>Edit…</button>{del("rule", String(x.rule), "HA may then place these guests differently.")}</span> }]} />}
    <div className="inline"><h3>Status</h3></div>{status.error && <p className="error pad">{status.error}</p>}{status.data && <Table rows={status.data} id={(x) => String(x.id)} empty="High availability is not in use." cols={[s("Item", "id"), s("Type", "type"), s("Node", "node"), s("Status", "status")]} />}
    {guest && <HaGuest c={c} sid={guest === "new" ? undefined : String(guest.sid)} now={guest === "new" ? undefined : guest} run={run} onClose={() => setGuest(undefined)} />}{rule && <RuleForm c={c} rule={rule === "new" ? undefined : rule} managed={managed} onClose={() => setRule(undefined)} done={saved} />}</>;
}

// ---- Replication
function ReplicaForm({ c, job: j, vmid, jobs, onClose, done }: { c: string; job?: Any; vmid?: number; jobs: Any[]; onClose: () => void; done: () => void }) {
  const { guests, nodes } = useHere(c), [g, setG] = useState(String(j?.guest ?? vmid ?? "")), mine = jobs.filter((x) => String(x.guest) === g), at = guests.find((x) => String(x.vmid) === g)?.node;
  const targets = nodes.filter((n) => n !== at && !mine.some((x) => x.target === n)), [f, setF] = useState({ target: String(j?.target ?? ""), schedule: String(j?.schedule ?? "*/15"), rate: String(j?.rate ?? ""), comment: String(j?.comment ?? ""), enabled: !on(j?.disable) }), set = (x: Partial<typeof f>) => setF((p) => ({ ...p, ...x }));
  const target = j ? f.target : targets.includes(f.target) ? f.target : targets[0] ?? "";
  const job = () => { let n = 0; while (mine.some((x) => x.id === `${g}-${n}`)) n++; const { set: v, del } = split({ ...(j ? {} : { target }), schedule: f.schedule.trim(), rate: f.rate, comment: f.comment.trim(), disable: f.enabled ? "0" : "1" }, j); return save(c, "replication", j ? String(j.id) : `${g}-${n}`, !j, v, del); };
  return <FormDialog title={j ? `Edit replication ${j.id}` : "New replication"} ok={j ? "Save" : "Create"} onClose={onClose} job={job} done={done} disabled={!g || !target}>
    {!j && <div className="pair">{!vmid && <Choose label="Guest" value={g} options={guests.filter((x) => !x.template).map((x): [string, string] => [String(x.vmid), `${x.vmid} ${title(x)}`])} onValue={setG} />}<Choose label="Copy to" value={target} options={same(targets)} onValue={(t) => set({ target: t })} /></div>}
    <div className="pair"><Text label="Schedule" required value={f.schedule} onValue={(schedule) => set({ schedule })} /><Text label="Limit (MB/s)" type="number" min={1} placeholder="none" value={f.rate} onValue={(rate) => set({ rate })} /></div>
    <Text label="Comment" value={f.comment} onValue={(comment) => set({ comment })} /><Check on={f.enabled} onValue={(enabled) => set({ enabled })}>Enabled</Check><p className="muted">*/15 means every 15 minutes. Replication works for disks on ZFS storage that exists under the same name on both nodes.</p>
    {g && <Needs cluster={c} path={`/vms/${g}`} priv="VM.Replicate" why="Proxmox will refuse this." />}</FormDialog>;
}
export function Replication({ c, run, rev, vmid }: Props & { vmid?: number }) {
  const { data, error } = useApi<Any[]>(c, "/cluster/replication", 15000, rev), [state, setState] = useState<Record<string, Any>>({}), [edit, setEdit] = useState<Any | "new">(), { here, guests } = useHere(c);
  const nodes = here.filter((x) => x.type === "node" && running(x)).map((x) => x.node!).join();
  usePoll(async () => {
    const all = await Promise.allSettled(nodes.split(",").filter(Boolean).map((n) => get<Any[]>(c, `/nodes/${n}/replication`)));
    setState(Object.fromEntries(all.flatMap((x) => (x.status === "fulfilled" && Array.isArray(x.value) ? x.value : [])).map((x) => [String(x.id), x])));
  }, 10000, [c, nodes, rev]);
  const rows = (Array.isArray(data) ? data : []).filter((x) => !vmid || Number(x.guest) === vmid), st = (x: Any) => state[String(x.id)] ?? {}, g = (x: Any) => guests.find((y) => y.vmid === Number(x.guest)), it = (x: Any) => ({ ...item(c, String(x.id), String(x.id)), node: g(x)?.node });
  const refresh = () => run("save", item(c, "replication", "replication"), () => Promise.resolve(null));
  return <><div className="inline"><button className="primary" onClick={() => setEdit("new")}>New replication…</button></div>{error && <p className="error pad">{error}</p>}
    {data ? <Table rows={rows} id={(x) => String(x.id)} empty="Nothing is replicated." onOpen={setEdit} cols={[{ name: "Guest", value: (x) => Number(x.guest), cell: (x) => <><b>{g(x) ? title(g(x)!) : x.guest}</b> <span className="muted">{x.id}</span></> }, { name: "Copies to", value: (x) => `${g(x)?.node ?? "?"} → ${x.target}` }, { name: "Schedule", value: (x) => x.schedule ?? "*/15" }, { name: "Last copy", value: (x) => st(x).last_sync ?? 0, cell: (x) => when(Number(st(x).last_sync) || undefined) }, { name: "Next", value: (x) => st(x).next_sync ?? 0, cell: (x) => (on(x.disable) ? "–" : when(Number(st(x).next_sync) || undefined)) }, { name: "Took", value: (x) => st(x).duration ?? 0, cell: (x) => duration(Number(st(x).duration) || undefined) },
      { name: "State", value: (x) => String(st(x).error ?? ""), cell: (x) => (st(x).error ? <span className="error">{st(x).error}</span> : <Status s={on(x.disable) ? "inactive" : "OK"} />) }, { name: "", value: () => 0, right: true, cell: (x) => <span className="rowact" onClick={(e) => e.stopPropagation()}><button disabled={!g(x)?.node || on(x.disable)} onClick={() => run("replicate now", it(x), () => invoke("replication_run", { cluster: c, node: g(x)!.node, id: String(x.id) }))}>Run now</button><button onClick={() => setEdit(x)}>Edit…</button><button className="danger" onClick={() => run("delete replication", it(x), () => invoke("object_delete", { cluster: c, what: "replication", id: String(x.id) }), `The copy of this guest's disks on ${x.target} is deleted too. The guest itself is not touched.`)}>Delete</button></span> }]} /> : !error && <div className="empty">Loading…</div>}
    {edit && <ReplicaForm c={c} vmid={vmid} job={edit === "new" ? undefined : edit} jobs={Array.isArray(data) ? data : []} onClose={() => setEdit(undefined)} done={refresh} />}</>;
}
