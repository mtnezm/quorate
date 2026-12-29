import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { get, invoke, type Task } from "./api";
import { usePoll } from "./hooks";
import { Status, useSaved, type LogRef, type OpenLog, type Run } from "./ui";

const clamp = (h: number) => Math.round(Math.max(90, Math.min(innerHeight - 220, h)));

function Log({ log, open, toggle, onDone, run }: { log: LogRef; open: boolean; toggle: () => void; onDone: () => void; run: Run }) {
  const [lines, setLines] = useState<string[]>([]), [status, setStatus] = useState<string>(), [error, setError] = useState(""), [height, setHeight] = useSaved("log-height", 200);
  const box = useRef<HTMLElement>(null), pre = useRef<HTMLPreElement>(null), done = useRef(false), stick = useRef(true);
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
  useEffect(() => { if (stick.current) pre.current?.scrollTo(0, pre.current.scrollHeight); }, [lines, open]);
  const now = () => box.current!.offsetHeight;
  const grab = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget, y = e.clientY, h = now();
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => setHeight(clamp(h + y - m.clientY));
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
  };
  const keys = (e: KeyboardEvent) => { const d = e.key === "ArrowUp" ? 40 : e.key === "ArrowDown" ? -40 : 0; if (d) { e.preventDefault(); setHeight(clamp(now() + d)); } };
  return <section className="dock" aria-label="Task log" ref={box} style={open ? { height } : undefined}>
    {open && <div className="grip" role="separator" aria-orientation="horizontal" aria-label="Resize task log" aria-valuenow={height} tabIndex={0} onPointerDown={grab} onKeyDown={keys} />}
    <header><b>{log.title}</b><Status s={status} /><span className="grow" />
      {!status && <button className="danger" onClick={() => run("cancel task", { id: log.upid, type: "task", cluster: log.cluster, node: log.node, name: log.title }, () => invoke("task_stop", { cluster: log.cluster, node: log.node, upid: log.upid }), "Work done so far may be left incomplete.")}>Cancel task</button>}
      <button aria-expanded={open} onClick={toggle}>{open ? "Hide log" : "Show log"}</button></header>
    {open && <>{error && <p className="error">{error}</p>}<pre ref={pre} onScroll={(e) => { const p = e.currentTarget; stick.current = p.scrollHeight - p.scrollTop - p.clientHeight < 30; }}>{lines.join("\n")}</pre></>}</section>;
}

/** The bar at the bottom. Always there; without a chosen task it offers the most recent one. */
export function Dock({ log, latest, open, setOpen, openLog, onDone, run }: { log?: LogRef; latest?: Task; open: boolean; setOpen: (o: boolean) => void; openLog: OpenLog; onDone: () => void; run: Run }) {
  if (log) return <Log key={log.upid} log={log} open={open} toggle={() => setOpen(!open)} onDone={onDone} run={run} />;
  const name = latest && `${latest.type} ${latest.id ?? ""}`;
  return <section className="dock" aria-label="Task log"><header>{latest ? <><span className="muted">Last task</span><b>{name}</b><Status s={latest.endtime ? latest.status : undefined} /></> : <span className="muted">No recent tasks</span>}<span className="grow" />
    <button aria-expanded={false} disabled={!latest} onClick={() => openLog({ ...latest!, title: name! })}>Show log</button></header></section>;
}
