import { useMemo, type MouseEvent } from "react";
import { bytes, duration, frac, invoke, isGuest, key, running, title, when, type Cluster, type Resource } from "./api";
import { actions, power } from "./Guest";
import { useApi, type State } from "./hooks";
import { Table, type Col } from "./Table";
import { ApiTable, Bar, Charts, Needs, Status, type OpenLog, type Run } from "./ui";
import { Volumes, type Volume } from "./Volumes";

export const cpuText = (r: Resource) => `${((r.cpu ?? 0) * 100).toFixed(0)}% of ${r.maxcpu ?? "?"}`;
const pair = (a?: number, b?: number) => `${bytes(a)} / ${bytes(b)}`;

export function Overview({ clusters, states, open, openLog }: { clusters: Cluster[]; states: Record<string, State>; open: (k: string) => void; openLog: OpenLog }) {
  const problems = useMemo(() => clusters.flatMap((c) => {
    const s = states[c.id], out: { text: string; where: string; go: () => void }[] = [];
    if (!s) return out;
    if (s.error) out.push({ text: s.error, where: c.name, go: () => open(c.id) });
    const seen = new Set<string>();
    for (const r of s.resources) {
      if (r.type === "node" && r.status !== "online") out.push({ text: `Node ${r.node} is ${r.status}`, where: c.name, go: () => open(key(r)) });
      if (r.type === "storage" && frac(r.disk, r.maxdisk) > 0.85 && !(r.shared && seen.has(r.storage!))) { seen.add(r.storage!); out.push({ text: `Storage ${r.storage} is ${(frac(r.disk, r.maxdisk) * 100).toFixed(0)}% full`, where: `${c.name} / ${r.node}`, go: () => open(key(r)) }); }
    }
    const day = Date.now() / 1000 - 86400;
    for (const t of s.tasks) if (t.endtime && t.starttime > day && t.status && t.status !== "OK" && !t.status.startsWith("WARNINGS")) out.push({ text: `${t.type} ${t.id ?? ""} failed: ${t.status}`, where: `${c.name} / ${t.node}, ${when(t.starttime)}`, go: () => openLog({ cluster: c.id, node: t.node, upid: t.upid, title: `${t.type} ${t.id ?? ""}` }) });
    return out;
  }), [clusters, states, open, openLog]);
  const res = clusters.flatMap((c) => states[c.id]?.resources ?? []), guests = res.filter((r) => isGuest(r) && !r.template);
  const ready = clusters.every((c) => states[c.id]?.loaded);
  return <div className="pad overview">
    <p className="totals"><b>{guests.filter(running).length}</b> of {guests.length} guests running on <b>{res.filter((r) => r.type === "node" && running(r)).length}</b> nodes</p>
    <h3>Needs attention</h3>
    {problems.length ? <ul className="problems">{problems.map((p, i) => <li key={i}><button onClick={p.go}><span>{p.text}</span><small>{p.where}</small></button></li>)}</ul> : <p className="muted">{ready ? "Nothing right now." : "Loading…"}</p>}
    {clusters.map((c) => <section key={c.id}><h3>{c.name} <Quorum c={c} /></h3><div className="cards">{(states[c.id]?.resources ?? []).filter((r) => r.type === "node").sort((a, b) => a.node!.localeCompare(b.node!)).map((r) => <button className="card" key={r.id} onClick={() => open(key(r))}><b>{r.node}</b><Status s={r.status} /><Bar v={r.cpu ?? 0} text={`CPU ${cpuText(r)}`} /><Bar v={frac(r.mem, r.maxmem)} text={`RAM ${pair(r.mem, r.maxmem)}`} /></button>)}</div></section>)}
  </div>;
}
function Quorum({ c }: { c: Cluster }) {
  const { data } = useApi<{ type: string; quorate?: number; nodes?: number }[]>(c.id, "/cluster/status", 20000);
  const q = data?.find((x) => x.type === "cluster");
  return <small>{!data ? "" : !q ? "single node" : q.quorate ? `quorate, ${q.nodes} nodes` : <span className="error">no quorum</span>}</small>;
}

export function Guests({ rows, name, open, console: openConsole, run, onMenu }: { rows: Resource[]; name: (id: string) => string; open: (k: string) => void; console: (r: Resource) => void; run: Run; onMenu: (r: Resource, e: MouseEvent) => void }) {
  const cols = useMemo<Col<Resource>[]>(() => [{ name: "ID", value: (r) => r.vmid ?? 0 }, { name: "Name", value: title, cell: (r) => <><b>{title(r)}</b>{r.tags?.split(";").filter(Boolean).map((t) => <span className="tag" key={t}>{t}</span>)}</> }, { name: "Status", value: (r) => r.status ?? "", cell: (r) => <Status s={r.template ? "template" : r.status ?? "unknown"} /> }, { name: "Where", value: (r) => `${name(r.cluster)} / ${r.node}` },
    { name: "CPU", value: (r) => r.cpu ?? 0, cell: (r) => <Bar v={r.cpu ?? 0} text={cpuText(r)} /> }, { name: "Memory", value: (r) => frac(r.mem, r.maxmem), cell: (r) => <Bar v={frac(r.mem, r.maxmem)} text={pair(r.mem, r.maxmem)} /> }, { name: "Uptime", value: (r) => r.uptime ?? 0, cell: (r) => duration(r.uptime), right: true },
    { name: "", value: () => 0, right: true, cell: (r) => <span className="rowact" onClick={(e) => e.stopPropagation()}>{r.status === "running" && <button onClick={() => openConsole(r)}>Console</button>}{actions(r).slice(0, 1).map((a) => <button key={a} onClick={() => power(run, r, a)}>{a}</button>)}</span> }], [name, openConsole, run]);
  return <Table rows={rows} cols={cols} id={key} empty="No guests visible. If you expected some, check the token's permissions." onOpen={(r) => open(key(r))} onMenu={onMenu} />;
}

type Any = Record<string, string | number | undefined>;
const s = (name: string, k: string): Col<Any> => ({ name, value: (r) => r[k] ?? "" });
export const Jobs = ({ c }: { c: string }) => <ApiTable<Any> cluster={c} path="/cluster/backup" id={(r) => String(r.id)} empty="No backup jobs are scheduled." cols={[s("Schedule", "schedule"), { name: "Enabled", value: (r) => (r.enabled === 0 ? "no" : "yes"), cell: (r) => <Status s={r.enabled === 0 ? "no" : "yes"} /> }, { name: "Guests", value: (r) => (r.all ? `all${r.exclude ? ` except ${r.exclude}` : ""}` : r.vmid ?? r.pool ?? "") }, s("Storage", "storage"), s("Mode", "mode"), { name: "Next run", value: (r) => r["next-run"] ?? 0, cell: (r) => when(r["next-run"] as number) }, s("Comment", "comment")]} />;
export const Ha = ({ c }: { c: string }) => <ApiTable<Any> cluster={c} path="/cluster/ha/status/current" id={(r) => String(r.id)} empty="High availability is not in use." cols={[s("Item", "id"), s("Type", "type"), s("Node", "node"), s("Status", "status")]} />;

export function NodeSummary({ r }: { r: Resource }) {
  const { data: d, error } = useApi<{ pveversion?: string; "current-kernel"?: { release: string }; cpuinfo?: { model: string; sockets: number; cores: number }; loadavg?: string[]; swap?: { used: number; total: number }; rootfs?: { used: number; total: number } }>(r.cluster, `/nodes/${r.node}/status`);
  return <div className="pad">{running(r) && <Charts r={r} path={`/nodes/${r.node}`} />}{error && <p className="error">{error}</p>}
    <dl><dt>Uptime</dt><dd>{duration(r.uptime)}</dd><dt>Version</dt><dd>{d?.pveversion ?? "–"}</dd><dt>Kernel</dt><dd>{d?.["current-kernel"]?.release ?? "–"}</dd><dt>Processor</dt><dd>{d?.cpuinfo ? `${d.cpuinfo.model} (${d.cpuinfo.sockets} × ${d.cpuinfo.cores} cores)` : "–"}</dd><dt>Load</dt><dd>{d?.loadavg?.join(", ") ?? "–"}</dd><dt>Root disk</dt><dd>{pair(d?.rootfs?.used ?? r.disk, d?.rootfs?.total ?? r.maxdisk)}</dd><dt>Swap</dt><dd>{pair(d?.swap?.used, d?.swap?.total)}</dd></dl></div>;
}
export const Services = ({ r, run, rev }: { r: Resource; run: Run; rev: number }) => <ApiTable<Any> cluster={r.cluster} path={`/nodes/${r.node}/services`} rev={rev} id={(x) => String(x.service)} empty="No services." cols={[{ name: "Service", value: (x) => x.name ?? "", cell: (x) => <b>{x.name}</b> }, { name: "State", value: (x) => x.state ?? "", cell: (x) => <Status s={String(x.state)} /> }, s("Starts", "unit-state"), s("Description", "desc"),
  { name: "", value: () => 0, right: true, cell: (x) => <span className="rowact"><button onClick={() => run(`restart ${x.service}`, r, () => invoke("service_restart", { cluster: r.cluster, node: r.node, service: x.service }), String(x.service).startsWith("pve") ? "Quorate or other users may lose their connection to this node for a moment." : "The service is briefly unavailable.")}>Restart</button></span> }]} />;
export const Updates = ({ r }: { r: Resource }) => <ApiTable<Any> cluster={r.cluster} path={`/nodes/${r.node}/apt/update`} ms={300000} id={(x) => String(x.Package)} empty="No updates pending, as of the node's last package refresh." cols={[{ name: "Package", value: (x) => x.Package ?? "", cell: (x) => <b>{x.Package}</b> }, s("Installed", "OldVersion"), s("Available", "Version"), s("Origin", "Origin"), s("Summary", "Title")]} />;
export const Disks = ({ r }: { r: Resource }) => <ApiTable<Any> cluster={r.cluster} path={`/nodes/${r.node}/disks/list`} ms={300000} id={(x) => String(x.devpath)} empty="No disks." cols={[s("Device", "devpath"), s("Model", "model"), s("Type", "type"), { name: "Size", value: (x) => x.size ?? 0, cell: (x) => bytes(Number(x.size)), right: true }, s("Use", "used"), { name: "Health", value: (x) => x.health ?? "", cell: (x) => <Status s={String(x.health ?? "unknown")} /> }, { name: "Life left", value: (x) => x.wearout ?? "", cell: (x) => (typeof x.wearout === "number" ? `${x.wearout}%` : "–"), right: true }]} />;
export const Network = ({ r }: { r: Resource }) => <ApiTable<Any> cluster={r.cluster} path={`/nodes/${r.node}/network`} ms={60000} id={(x) => String(x.iface)} empty="No interfaces." cols={[{ name: "Interface", value: (x) => x.iface ?? "", cell: (x) => <b>{x.iface}</b> }, s("Type", "type"), { name: "Active", value: (x) => (x.active ? "yes" : "no"), cell: (x) => <Status s={x.active ? "yes" : "no"} /> }, { name: "Address", value: (x) => x.cidr ?? x.address ?? "" }, s("Gateway", "gateway"), { name: "Ports", value: (x) => x.bridge_ports ?? x.slaves ?? "" }, s("Comment", "comments")]} />;
export function Journal({ r }: { r: Resource }) {
  const { data, error } = useApi<string[]>(r.cluster, `/nodes/${r.node}/journal?lastentries=500`, 5000);
  return <><Needs cluster={r.cluster} path={`/nodes/${r.node}`} priv="Sys.Syslog" why="Proxmox won't show the system log." />{error && <p className="error pad">{error}</p>}<pre className="journal">{data?.filter((l) => !/^s=[0-9a-f]+;/.test(l)).reverse().join("\n")}</pre></>; // newest first; the API adds cursor lines
}

export function Storage({ r, run, rev }: { r: Resource; run: Run; rev: number }) {
  const { data, error } = useApi<Volume[]>(r.cluster, `/nodes/${r.node}/storage/${r.storage}/content`, 60000, rev);
  return <><div className="pad"><Bar v={frac(r.disk, r.maxdisk)} text={`${pair(r.disk, r.maxdisk)} used`} /><p className="muted">{r.plugintype}{r.shared ? ", shared between nodes" : ""}. Holds {r.content?.split(",").join(", ")}.</p></div>
    {r.content?.split(",").includes("backup") && <Needs cluster={r.cluster} path={`/storage/${r.storage}`} priv="Datastore.AllocateSpace" why="Proxmox leaves backups out of this list." />}
    {error && <p className="error pad">{error}</p>}{data ? <Volumes list={data} at={() => r} run={run} empty="Nothing to show here." /> : !error && <div className="empty">Loading…</div>}</>;
}
