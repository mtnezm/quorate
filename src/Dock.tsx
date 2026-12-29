import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { get, invoke, when, type Task } from "./api";
import { usePoll } from "./hooks";
import { Table, type Col } from "./Table";
import { Status, useSaved, type LogRef, type OpenLog, type Run } from "./ui";

const clamp = (h: number) => Math.round(Math.max(90, Math.min(innerHeight - 220, h)));

const NAMES: Record<string, string> = { vzdump: "Backup", qmstart: "Start", qmstop: "Stop", qmshutdown: "Shutdown", qmreboot: "Reboot", qmreset: "Reset", qmsuspend: "Hibernate", qmpause: "Pause", qmresume: "Resume", qmcreate: "Create", qmrestore: "Restore", qmclone: "Clone", qmigrate: "Migrate", qmdestroy: "Delete", qmtemplate: "Convert to template", qmmove: "Move disk", resize: "Resize disk", qmsnapshot: "Snapshot", qmdelsnapshot: "Delete snapshot", qmrollback: "Roll back", qmconfig: "Configure", vzstart: "Start", vzstop: "Stop", vzshutdown: "Shutdown", vzreboot: "Reboot", vzcreate: "Create", vzrestore: "Restore", vzclone: "Clone", vzmigrate: "Migrate", vzdestroy: "Delete", vztemplate: "Convert to template", vzsnapshot: "Snapshot", vzdelsnapshot: "Delete snapshot", vzrollback: "Roll back", move_volume: "Move volume", imgcopy: "Upload", imgdel: "Delete file", download: "Download", aptupdate: "Refresh packages", startall: "Start all guests", stopall: "Stop all guests", srvrestart: "Restart service", srvstart: "Start service", srvstop: "Stop service", srvreload: "Reload service", vncproxy: "Console", vncshell: "Shell", termproxy: "Console", spiceproxy: "Console", hastart: "HA start", hastop: "HA stop", hamigrate: "HA migrate" };
/** Like the web UI: what happened, and to what. Unknown types keep Proxmox's own name. */
export const taskName = (t: Task) => { const n = NAMES[t.type] ?? t.type, g = /^\d+$/.test(t.id ?? "") ? (t.type.startsWith("qm") ? "VM " : t.type.startsWith("vz") && t.type !== "vzdump" ? "CT " : "") : ""; return t.id ? `${g}${t.id} – ${n}` : n; };

function Log({ log, onClose, onDone, run }: { log: LogRef; onClose: () => void; onDone: () => void; run: Run }) {
  const [lines, setLines] = useState<string[]>([]), [status, setStatus] = useState<string>(), [error, setError] = useState("");
  const pre = useRef<HTMLPreElement>(null), done = useRef(false), stick = useRef(true);
  // Goes on while collapsed: the bar shows the result, and the views refresh when the task ends.
  usePoll(async () => {
    if (done.current) return;
    const base = `/nodes/${log.node}/tasks/${log.upid}`;
    try {
      // Status first, so the log read after it is complete once the task has ended.
      const s = await get<{ status: string; exitstatus?: string }>(log.cluster, `${base}/status`);
      const l = await get<{ n: number; t: string }[]>(log.cluster, `${base}/log?start=0&limit=5000`);
      setLines(l.map((x) => x.t)); setError("");
      if (s.status === "stopped") { done.current = true; setStatus(s.exitstatus ?? "stopped"); onDone(); }
    } catch (e) { setError(String(e)); }
  }, 1200, [log.upid]);
  // Follow new lines, unless the user scrolled up to read.
  useEffect(() => { if (stick.current) pre.current?.scrollTo(0, pre.current.scrollHeight); }, [lines]);
  return <section className="log" aria-label="Task log"><header><b title={log.title}>{log.title}</b><Status s={status} /><span className="grow" />
      {!status && <button className="danger" onClick={() => run("cancel task", { id: log.upid, type: "task", cluster: log.cluster, node: log.node, name: log.title }, () => invoke("task_stop", { cluster: log.cluster, node: log.node, upid: log.upid }), "Work done so far may be left incomplete.")}>Cancel task</button>}
      <button aria-label="Close log" onClick={onClose}>✕</button></header>
    {error && <p className="error">{error}</p>}<pre ref={pre} onScroll={(e) => { const p = e.currentTarget; stick.current = p.scrollHeight - p.scrollTop - p.clientHeight < 30; }}>{lines.join("\n")}</pre></section>;
}

/** The panel at the bottom: every recent task, with the log of the chosen one beside it. */
export function Dock({ log, tasks, names, open, setOpen, openLog, closeLog, onDone, run }: { log?: LogRef; tasks: Task[]; names: (id: string) => string; open: boolean; setOpen: (o: boolean) => void; openLog: OpenLog; closeLog: () => void; onDone: () => void; run: Run }) {
  const [height, setHeight] = useSaved("log-height", 200), box = useRef<HTMLElement>(null), now = () => box.current!.offsetHeight;
  const grab = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget, y = e.clientY, h = now();
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => setHeight(clamp(h + y - m.clientY));
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
  };
  const keys = (e: KeyboardEvent) => { const d = e.key === "ArrowUp" ? 40 : e.key === "ArrowDown" ? -40 : 0; if (d) { e.preventDefault(); setHeight(clamp(now() + d)); } };
  const busy = tasks.filter((t) => !t.endtime).length, latest = tasks.reduce<Task | undefined>((a, t) => (!a || t.starttime > a.starttime ? t : a), undefined), split = !!log;
  const cols = useMemo<Col<Task>[]>(() => [{ name: "Started", value: (t) => -t.starttime, cell: (t) => when(t.starttime) }, ...(split ? [] : [{ name: "Ended", value: (t: Task) => t.endtime ?? Infinity, cell: (t: Task) => (t.endtime ? when(t.endtime) : "–") }, { name: "Where", value: (t: Task) => `${names(t.cluster)} / ${t.node}` }, { name: "User", value: (t: Task) => t.user }]),
    { name: "Task", value: taskName }, { name: "Result", value: (t) => (t.endtime ? t.status ?? "" : ""), cell: (t) => <Status s={t.endtime ? t.status : undefined} /> }], [split, names]);
  return <section className="dock" aria-label="Tasks" ref={box} style={open ? { height } : undefined}>
    {open && <div className="grip" role="separator" aria-orientation="horizontal" aria-label="Resize tasks" aria-valuenow={height} tabIndex={0} onPointerDown={grab} onKeyDown={keys} />}
    <header className="bar2"><b>Tasks</b>{busy > 0 ? <span className="muted">{busy} running</span> : !open && latest && <><span className="muted">Last: {taskName(latest)}</span><Status s={latest.status} /></>}<span className="grow" /><button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide tasks" : "Show tasks"}</button></header>
    {/* A log stays loaded while the panel is closed, so views still refresh when its task ends. */}
    <div className="docked" hidden={!open}><div className="tasklist"><Table rows={tasks} cols={cols} id={(t) => `${t.cluster}/${t.upid}`} selected={log && `${log.cluster}/${log.upid}`} empty="No recent tasks." onOpen={(t) => openLog({ cluster: t.cluster, node: t.node, upid: t.upid, title: taskName(t) })} /></div>
      {log && <Log key={log.upid} log={log} onClose={closeLog} onDone={onDone} run={run} />}</div></section>;
}
