import { useMemo, useRef, useState, type MouseEvent } from "react";
import { isGuest, key, title, type Cluster, type Resource } from "./api";
import type { State } from "./hooks";

interface Row { id: string; depth: number; label: string; hint?: string; dot: string; icon: string; kids: boolean }
const dot = (r: Resource) => (r.template ? "" : r.status === "running" || r.status === "online" || r.status === "available" ? "good" : r.type === "node" ? "bad" : "");

export function Tree({ clusters, states, sel, sessions, onOpen, onMenu, filter, setFilter, search }: { clusters: Cluster[]; states: Record<string, State>; sel: string; sessions: string[]; onOpen: (id: string) => void; onMenu: (id: string, e: MouseEvent) => void; filter: string; setFilter: (s: string) => void; search: React.RefObject<HTMLInputElement | null> }) {
  const [shut, setShut] = useState<Set<string>>(new Set()), list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean), out: Row[] = [];
    for (const c of clusters) {
      const s = states[c.id], res = s?.resources ?? [];
      const hit = (r: Resource) => { const h = [title(r), r.vmid, r.node, r.status, r.tags, r.pool, r.type, c.name].join(" ").toLowerCase(); return words.every((w) => h.includes(w)); };
      const row = (r: Resource, depth: number, kids = false): Row => ({ id: key(r), depth, label: title(r), hint: r.vmid ? String(r.vmid) : undefined, dot: dot(r), icon: r.type === "node" ? "▤" : r.type === "storage" ? "⛁" : r.type === "lxc" ? "◫" : "▢", kids });
      const by = (a: Resource, b: Resource) => title(a).localeCompare(title(b), undefined, { numeric: true });
      const body: Row[] = [];
      for (const n of res.filter((r) => r.type === "node").sort(by)) {
        const kids = [...res.filter((r) => isGuest(r) && r.node === n.node).sort(by), ...res.filter((r) => r.type === "storage" && !r.shared && r.node === n.node).sort(by)].filter(hit);
        if (words.length && !kids.length && !hit(n)) continue;
        body.push(row(n, 1, true));
        if (words.length || !shut.has(key(n))) body.push(...kids.map((r) => row(r, 2)));
      }
      const shared = new Map(res.filter((r) => r.type === "storage" && r.shared && hit(r)).sort(by).map((r) => [r.storage!, r]));
      body.push(...[...shared.values()].map((r) => row(r, 1)));
      if (words.length && !body.length) continue;
      out.push({ id: c.id, depth: 0, label: c.name, dot: s?.error ? "bad" : s?.loaded ? "good" : "", icon: "", kids: true });
      if (words.length || !shut.has(c.id)) out.push(...body);
    }
    return out;
  }, [clusters, states, filter, shut]);
  const toggle = (id: string, close: boolean) => setShut((s) => { const n = new Set(s); if (close) n.add(id); else n.delete(id); return n; });
  return <><input ref={search} type="search" placeholder="Find…  /" aria-label="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); list.current?.querySelector("button")?.focus(); } }} />
    <div className="tree" role="tree" aria-label="Clusters" ref={list} onKeyDown={(e) => {
      const all = [...list.current!.querySelectorAll<HTMLElement>("[role=treeitem]")], i = all.indexOf(e.target as HTMLElement), id = (e.target as HTMLElement).dataset.id;
      if (e.key === "ArrowDown") { e.preventDefault(); all[i + 1]?.focus(); } else if (e.key === "ArrowUp") { e.preventDefault(); (all[i - 1] ?? search.current)?.focus(); }
      else if (id && (e.key === "ArrowLeft" || e.key === "ArrowRight")) toggle(id, e.key === "ArrowLeft");
    }}>
      {!filter && <button role="treeitem" aria-selected={sel === ""} style={{ paddingLeft: 24 }} onClick={() => onOpen("")}>All clusters</button>}
      {rows.map((r) => <div className="node" key={r.id}>{r.kids && <span className="twist" aria-hidden="true" style={{ left: 4 + r.depth * 14 }} onClick={() => toggle(r.id, !shut.has(r.id))}>{shut.has(r.id) && !filter ? "▸" : "▾"}</span>}
        <button role="treeitem" data-id={r.id} aria-level={r.depth + 1} aria-selected={sel === r.id} aria-expanded={r.kids ? !shut.has(r.id) : undefined} style={{ paddingLeft: 24 + r.depth * 14 }} onClick={() => onOpen(r.id)} onContextMenu={(e) => onMenu(r.id, e)}>
          <span className={`dot ${r.dot}`} />{r.icon && <span className="icon" aria-hidden="true">{r.icon}</span>}<span className="label">{r.label}</span>{sessions.includes(r.id) && <span className="live" title="Console open">›_</span>}{r.hint && <small>{r.hint}</small>}</button></div>)}
      {filter && !rows.length && <p className="muted pad">Nothing matches.</p>}</div></>;
}
