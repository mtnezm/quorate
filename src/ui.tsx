import { Component, createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { bytes, duration, when, type Resource, type Task } from "./api";
import { useApi } from "./hooks";
import { Table, type Col } from "./Table";

export type Run = (label: string, r: Resource, job: () => Promise<unknown>, danger?: string) => void;
export interface LogRef { cluster: string; node: string; upid: string; title: string }
export type OpenLog = (l: LogRef) => void;

/** A preference kept in this window's own storage. */
export function useSaved<T>(name: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => { try { const x = JSON.parse(localStorage.getItem(name) ?? "null"); return typeof x === typeof initial ? x : initial; } catch { return initial; } });
  return [v, useCallback((x: T) => { setV(x); try { localStorage.setItem(name, JSON.stringify(x)); } catch { /* only lasts until restart */ } }, [name])];
}

export const Bar = ({ v, text }: { v: number; text: string }) => <span className="bar" title={text}><i style={{ width: `${Math.min(100, v * 100)}%` }} className={v > 0.9 ? "hot" : ""} /><em>{text}</em></span>;
const GOOD = ["running", "online", "available", "OK", "active", "started", "PASSED", "yes"], NEUTRAL = ["stopped", "template", "running…", "inactive", "dead", "unknown", "UNKNOWN", "no", "paused"];
export const Status = ({ s }: { s?: string }) => { const t = s ?? "running…"; return <span className={`status ${GOOD.includes(t) ? "good" : NEUTRAL.includes(t) ? "" : "bad"}`}>{t}</span>; };

/** An unexpected API answer breaks one panel, not the app. Give it a `key` so navigating resets it. */
export class Guard extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? <div className="empty"><p className="error">This view could not be shown: {this.state.error.message}</p></div> : this.props.children; }
}

/** Shows the fix when the token lacks a privilege. Proxmox often just leaves things out instead of saying so. */
const role = (at: string, role: string) => ({ at, role }), OWN = (at: string, role: string, privs: string) => ({ at, role, privs });
const ROLES: Record<string, { at: string; role: string; privs?: string }> = {
  "Sys.Console": role("/nodes", "PVESysAdmin"), "Sys.Syslog": role("/nodes", "PVESysAdmin"), "Datastore.AllocateSpace": role("/storage", "PVEDatastoreUser"), "Datastore.AllocateTemplate": role("/storage", "PVEDatastoreAdmin"), "Datastore.Allocate": role("/storage", "PVEDatastoreAdmin"),
  "VM.Backup": role("/vms", "PVEVMAdmin"), "VM.Console": role("/vms", "PVEVMAdmin"), "VM.Allocate": role("/vms", "PVEVMAdmin"), "VM.Config.Network": role("/vms", "PVEVMAdmin"), "VM.Replicate": role("/vms", "PVEVMAdmin"), "SDN.Use": role("/sdn", "PVESDNUser"), "Mapping.Use": role("/mapping", "PVEMappingUser"),
  // No built-in role has these, short of Administrator.
  "Sys.AccessNetwork": OWN("/nodes", "QuorateDownload", "Sys.AccessNetwork"), "Sys.Modify": OWN("/", "QuorateJobs", "Sys.Modify"),
};
export function Needs({ cluster, path, priv, why, at: where }: { cluster: string; path: string; priv: string; why: string; at?: string }) {
  const { data } = useApi<Record<string, Record<string, number>>>(cluster, `/access/permissions?path=${path}`, 10000);
  const user = useContext(TokenIds)[cluster]?.split("!")[0] ?? "USER";
  // Older servers may not answer this; then say nothing rather than guess.
  if (!data || typeof data !== "object" || Object.values(data).some((p) => priv in p)) return null;
  const { role, privs, ...r } = ROLES[priv], at = where ?? r.at;
  return <div className="notice needs" role="note"><p>{why} This token does not have <b>{priv}</b> on {path}. To grant it, run this on a Proxmox node:</p>{privs && <code>pveum role add {role} --privs {privs}</code>}<code>pveum acl modify {at} --users {user} --roles {role}</code><small>If the token has "Privilege Separation" on, grant the role to the token too, with --tokens.{priv === "Sys.Modify" && at === "/" && " This one is powerful: it also allows changing settings of the whole cluster."}</small></div>;
}
export const TokenIds = createContext<Record<string, string>>({});

/** A table filled from one API path. */
export function ApiTable<T>({ cluster, path, cols, id, empty, ms, rev, onOpen, pick }: { cluster: string; path: string; cols: Col<T>[]; id: (r: T) => string; empty: string; ms?: number; rev?: number; onOpen?: (r: T) => void; pick?: (r: T) => boolean }) {
  const { data, error } = useApi<T[]>(cluster, path, ms, rev);
  return <>{error && <p className="error pad">{error}</p>}{data ? <Table rows={pick ? data.filter(pick) : data} cols={cols} id={id} empty={empty} onOpen={onOpen} /> : !error && <div className="empty">Loading…</div>}</>;
}

export const taskCols = (clusterName?: (id: string) => string): Col<Task>[] => [
  { name: "Started", value: (t) => -t.starttime, cell: (t) => when(t.starttime) }, { name: "Task", value: (t) => t.type, cell: (t) => <b>{t.type}</b> }, { name: "Target", value: (t) => t.id ?? "" }, { name: "Node", value: (t) => t.node },
  ...(clusterName ? [{ name: "Cluster", value: (t: Task) => clusterName(t.cluster) }] : []),
  { name: "User", value: (t) => t.user }, { name: "Result", value: (t) => t.status ?? "", cell: (t) => <Status s={t.endtime ? t.status : undefined} /> },
  { name: "Took", value: (t) => (t.endtime ?? 0) - t.starttime, cell: (t) => (t.endtime ? duration(t.endtime - t.starttime) : "–"), right: true },
];
export const Tasks = ({ r, rev, openLog }: { r: Resource; rev: number; openLog: OpenLog }) =>
  <ApiTable<Task> cluster={r.cluster} path={`/nodes/${r.node}/tasks?limit=100${r.vmid ? `&vmid=${r.vmid}` : ""}`} cols={taskCols()} id={(t) => t.upid} rev={rev} empty="No recent tasks." onOpen={(t) => openLog({ cluster: r.cluster, node: t.node, upid: t.upid, title: `${t.type} ${t.id ?? ""}` })} />;

type Point = Record<string, number | undefined>;
const COLORS = ["var(--acc)", "var(--good)"];
const pct = (v: number) => `${(v * 100).toFixed(1)}%`, rate = (v: number) => `${bytes(v)}/s`, plain = (v: number) => v.toFixed(2), of100 = (v: number) => `${v.toFixed(1)}%`;
type Series = [name: string, value: (p: Point) => number | undefined];
/** Draws nothing for figures this server doesn't report, such as pressure before Proxmox VE 9. */
export function Chart({ title, series, data, fmt, top, note, hint }: { title: string; series: Series[]; data: Point[]; fmt: (v: number) => string; top?: number; note?: string; hint?: string }) {
  const [at, setAt] = useState<number>();
  const lines = series.map(([name, f]) => ({ name, points: data.map((p) => { const v = f(p); return v == null || !isFinite(+v) ? undefined : +v; }) })).filter((l) => l.points.some((v) => v != null));
  if (!lines.length) return null;
  const max = top ?? Math.max(1, ...lines.flatMap((l) => l.points.map((v) => v ?? 0))) * 1.1, n = Math.max(1, data.length - 1), i = at === undefined ? undefined : Math.min(at, data.length - 1);
  const show = (p: (number | undefined)[]) => { const v = i === undefined ? p.findLast((x) => x != null) : p[i]; return v == null ? "–" : fmt(v); };
  return <figure title={hint}><figcaption>{title}<b>{i === undefined ? note : when(data[i].time)}</b></figcaption>
    <svg viewBox="0 0 300 80" preserveAspectRatio="none" role="img" aria-label={`${title}: ${lines.map((l) => `${l.name} ${show(l.points)}`).join(", ")}`} onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(n, Math.round(((e.clientX - b.left) / b.width) * n)))); }} onPointerLeave={() => setAt(undefined)}>
      {i !== undefined && <line className="cursor" x1={(i / n) * 300} x2={(i / n) * 300} y1={0} y2={80} />}
      {lines.map((l, k) => <polyline key={l.name} style={{ stroke: COLORS[k] }} points={l.points.flatMap((v, x) => (v == null ? [] : [`${(x / n) * 300},${78 - Math.min(1, v / max) * 76}`])).join(" ")} />)}</svg>
    <small>{lines.map((l, k) => <span key={l.name}><i className="key" style={{ background: COLORS[k] }} />{l.name} {show(l.points)}</span>)}</small></figure>;
}
const part = (a?: number, b?: number) => (a != null && b ? a / b : undefined);
const FRAMES = ["hour", "day", "week", "month", "year"];
export function Charts({ r, path }: { r: Resource; path: string }) {
  const [saved, setFrame] = useSaved("chart-frame", "hour"), frame = FRAMES.includes(saved) ? saved : "hour", node = r.type === "node";
  const { data: raw, error } = useApi<Point[]>(r.cluster, `${path}/rrddata?timeframe=${frame}`, frame === "hour" ? 30000 : 300000);
  const data = Array.isArray(raw) ? raw : [], c = { data };
  const wait = "Share of time that work was held up waiting for this. Some: at least one task waited. All: every task waited at once.";
  return <><div className="frames" role="group" aria-label="Time range">{FRAMES.map((f) => <button key={f} aria-pressed={f === frame} onClick={() => setFrame(f)}>{f}</button>)}</div>
    {error && <p className="error">{error}</p>}{!raw && !error && <p className="muted">Loading…</p>}{raw && !data.some((p) => p.cpu != null) && <p className="muted">Nothing was recorded in this period.</p>}<div className="charts">
    <Chart {...c} title="CPU" top={1} fmt={pct} note={`${r.maxcpu} CPUs`} series={[["used", (p) => p.cpu], ...(node ? [["I/O wait", (p) => p.iowait] as Series] : [])]} />
    {node && <Chart {...c} title="Load average" fmt={plain} note={`${r.maxcpu} CPUs`} series={[["load", (p) => p.loadavg]]} />}
    <Chart {...c} title="Memory" top={1} fmt={pct} note={`${bytes(r.mem)} / ${bytes(r.maxmem)}`} series={[["used", (p) => part(p.mem ?? p.memused, p.maxmem ?? p.memtotal)], ...(node ? [["ZFS cache", (p) => (p.arcsize ? part(p.arcsize, p.memtotal) : undefined)] as Series] : [])]} />
    <Chart {...c} title="Network" fmt={rate} series={[["in", (p) => p.netin], ["out", (p) => p.netout]]} />
    {node ? <Chart {...c} title="Root disk and swap" top={1} fmt={pct} series={[["root disk", (p) => part(p.rootused, p.roottotal)], ["swap", (p) => part(p.swapused, p.swaptotal)]]} />
      : <Chart {...c} title="Disk" fmt={rate} series={[["read", (p) => p.diskread], ["write", (p) => p.diskwrite]]} />}
    <Chart {...c} title="CPU pressure" hint={wait} fmt={of100} series={[["some", (p) => p.pressurecpusome]]} />
    <Chart {...c} title="I/O pressure" hint={wait} fmt={of100} series={[["some", (p) => p.pressureiosome], ["all", (p) => p.pressureiofull]]} />
    <Chart {...c} title="Memory pressure" hint={wait} fmt={of100} series={[["some", (p) => p.pressurememorysome], ["all", (p) => p.pressurememoryfull]]} />
  </div></>;
}
