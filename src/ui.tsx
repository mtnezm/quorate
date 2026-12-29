import { Component, createContext, useContext, type ReactNode } from "react";
import { bytes, duration, when, type Resource, type Task } from "./api";
import { useApi } from "./hooks";
import { Table, type Col } from "./Table";

export type Run = (label: string, r: Resource, job: () => Promise<unknown>, danger?: string) => void;
export interface LogRef { cluster: string; node: string; upid: string; title: string }
export type OpenLog = (l: LogRef) => void;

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
const ROLES: Record<string, { at: string; role: string }> = { "Sys.Console": { at: "/nodes", role: "PVESysAdmin" }, "Sys.Syslog": { at: "/nodes", role: "PVESysAdmin" }, "Datastore.AllocateSpace": { at: "/storage", role: "PVEDatastoreUser" }, "VM.Backup": { at: "/vms", role: "PVEVMAdmin" }, "SDN.Use": { at: "/sdn", role: "PVESDNUser" }, "VM.Console": { at: "/vms", role: "PVEVMAdmin" } };
export function Needs({ cluster, path, priv, why }: { cluster: string; path: string; priv: string; why: string }) {
  const { data } = useApi<Record<string, Record<string, number>>>(cluster, `/access/permissions?path=${path}`, 10000);
  const user = useContext(TokenIds)[cluster]?.split("!")[0] ?? "USER";
  // Older servers may not answer this; then say nothing rather than guess.
  if (!data || typeof data !== "object" || Object.values(data).some((p) => priv in p)) return null;
  const { at, role } = ROLES[priv];
  return <div className="notice needs" role="note"><p>{why} This token does not have <b>{priv}</b> on {path}. To grant it, run this on a Proxmox node:</p><code>pveum acl modify {at} --users {user} --roles {role}</code><small>If the token has "Privilege Separation" on, grant the role to the token too, with --tokens.</small></div>;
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

export interface Point { time: number; cpu?: number; mem?: number; memused?: number; maxmem?: number; memtotal?: number; netin?: number; netout?: number; diskread?: number; diskwrite?: number; iowait?: number }
const COLORS = ["var(--acc)", "var(--good)"];
export function Chart({ title, series, now, top }: { title: string; series: { name?: string; points: (number | undefined)[] }[]; now: string; top?: number }) {
  const max = top ?? Math.max(1, ...series.flatMap((s) => s.points.map((v) => v ?? 0))) * 1.1;
  return <figure><figcaption>{title}<b>{now}</b></figcaption>
    <svg viewBox="0 0 300 80" preserveAspectRatio="none" role="img" aria-label={`${title}, last hour, now ${now}`}>
      {series.map((s, k) => <polyline key={k} style={{ stroke: COLORS[k] }} points={s.points.flatMap((v, i) => (v == null ? [] : [`${(i / Math.max(1, s.points.length - 1)) * 300},${78 - Math.min(1, v / max) * 76}`])).join(" ")} />)}</svg>
    {series.length > 1 && <small>{series.map((s, k) => <span key={k}><i className="key" style={{ background: COLORS[k] }} />{s.name} </span>)}</small>}</figure>;
}
export function Charts({ r, path }: { r: Resource; path: string }) {
  const { data = [] } = useApi<Point[]>(r.cluster, `${path}/rrddata?timeframe=hour`, 30000);
  const last = data.at(-1), rate = (n?: number) => `${bytes(n)}/s`;
  return <div className="charts">
    <Chart title="CPU" top={1} series={[{ points: data.map((p) => p.cpu) }]} now={`${((r.cpu ?? 0) * 100).toFixed(1)}% of ${r.maxcpu}`} />
    <Chart title="Memory" top={1} series={[{ points: data.map((p) => { const u = p.mem ?? p.memused, m = p.maxmem ?? p.memtotal; return u != null && m ? u / m : undefined; }) }]} now={`${bytes(r.mem)} / ${bytes(r.maxmem)}`} />
    <Chart title="Network" series={[{ name: "in", points: data.map((p) => p.netin) }, { name: "out", points: data.map((p) => p.netout) }]} now={`${rate(last?.netin)} in, ${rate(last?.netout)} out`} />
    {r.type === "node" ? <Chart title="I/O wait" top={1} series={[{ points: data.map((p) => p.iowait) }]} now={`${((last?.iowait ?? 0) * 100).toFixed(1)}%`} />
      : <Chart title="Disk" series={[{ name: "read", points: data.map((p) => p.diskread) }, { name: "write", points: data.map((p) => p.diskwrite) }]} now={`${rate(last?.diskread)} read, ${rate(last?.diskwrite)} write`} />}
  </div>;
}
